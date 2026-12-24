import { test } from "node:test";
import assert from "node:assert/strict";
import { getAppBaseUrl, getSessionSecret, hashResetToken, redactPath } from "./requestSecurity";
import { createReceiptSchema, registerSchema, updateReceiptItemSchema } from "../shared/schema";

test("production refuses to start without SESSION_SECRET", () => {
  assert.throws(() => getSessionSecret({ NODE_ENV: "production" }), /SESSION_SECRET must be set/);
  assert.throws(() => getSessionSecret({ VERCEL: "1" }), /SESSION_SECRET must be set/);
});

test("configured secret is used; local dev gets a throwaway default", () => {
  assert.equal(getSessionSecret({ NODE_ENV: "production", SESSION_SECRET: "s3cret" }), "s3cret");
  assert.equal(getSessionSecret({ NODE_ENV: "development" }), "local-dev-only-session-secret");
});

test("share tokens are redacted from logged paths", () => {
  assert.equal(redactPath("/api/share/0b6c3c1e-1234-4abc-9def-001122334455"), "/api/share/:token");
  assert.equal(redactPath("/api/receipts/abc/items"), "/api/receipts/abc/items");
});

test("reset tokens are stored as a stable hash, never the raw token", () => {
  const token = "a".repeat(64);
  assert.equal(hashResetToken(token), hashResetToken(token));
  assert.notEqual(hashResetToken(token), token);
  assert.match(hashResetToken(token), /^[0-9a-f]{64}$/);
});

test("emailed links use the configured origin, never the request's Host header", () => {
  assert.equal(getAppBaseUrl({ APP_URL: "https://www.tabsplits.com/" }, "evil.example"), "https://www.tabsplits.com");
  assert.equal(
    getAppBaseUrl({ VERCEL: "1", VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "www.tabsplits.com" }, "evil.example"),
    "https://www.tabsplits.com",
  );
  assert.equal(
    getAppBaseUrl({ VERCEL: "1", VERCEL_ENV: "preview", VERCEL_BRANCH_URL: "tabsplits-git-x.vercel.app" }, "evil.example"),
    "https://tabsplits-git-x.vercel.app",
  );
  assert.throws(() => getAppBaseUrl({ NODE_ENV: "production" }, "evil.example"), /APP_URL must be set/);
  assert.equal(getAppBaseUrl({ NODE_ENV: "development" }, "localhost:5000"), "http://localhost:5000");
});

test("creating a receipt can't set its share token, payer, or wizard progress", () => {
  const parsed = createReceiptSchema.parse({
    subtotal: "1.00", tax: "0.00", tip: "0.00", total: "1.00",
    shareToken: "guessable", paidById: "someone-else", wizardStep: 8,
  });
  assert.equal("shareToken" in parsed, false);
  assert.equal("paidById" in parsed, false);
  assert.equal("wizardStep" in parsed, false);
});

test("oversized text and lists are rejected", () => {
  assert.equal(registerSchema.safeParse({ email: "a@b.co", password: "x".repeat(201), name: "A" }).success, false);
  assert.equal(updateReceiptItemSchema.safeParse({ name: "x".repeat(201) }).success, false);
  assert.equal(updateReceiptItemSchema.safeParse({ assignedTo: Array.from({ length: 101 }, (_, i) => `p${i}`) }).success, false);
  assert.equal(updateReceiptItemSchema.safeParse({ assignedQuantities: { p1: -1 } }).success, false);
  assert.equal(updateReceiptItemSchema.safeParse({ name: "Margarita", assignedTo: ["p1", "p2"], assignedQuantities: { p1: 2, p2: 1 } }).success, true);
});
