import { test } from "node:test";
import assert from "node:assert/strict";
import type { Response } from "express";
import { badRequestOr500 } from "./errorResponses";
import { registerSchema } from "../shared/schema";

function fakeResponse() {
  const sent: { status?: number; message?: string } = {};
  const res = {
    status(code: number) { sent.status = code; return res; },
    json(body: { message: string }) { sent.message = body.message; return res; },
  };
  return { res: res as unknown as Response, sent };
}

test("invalid input is answered with a 400 that explains the problem", () => {
  const { res, sent } = fakeResponse();
  const { error } = registerSchema.safeParse({ email: "a@example.com", password: "short", name: "A" });
  badRequestOr500(res, error);
  assert.equal(sent.status, 400);
  assert.match(sent.message!, /at least 8 characters/);
});

test("other errors are a generic 500 that doesn't leak the details", (t) => {
  t.mock.method(console, "error", () => {});
  const { res, sent } = fakeResponse();
  badRequestOr500(res, new Error("relation users does not exist"));
  assert.equal(sent.status, 500);
  assert.doesNotMatch(sent.message!, /relation/);
});
