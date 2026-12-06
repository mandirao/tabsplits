import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeScanResult } from "./receiptScan";

// Modeled on the real receipt behind the "2.0% tip" report.
// Subtotal 198.90 includes a 2% district fee; the 22% auto-gratuity
// ($42.90, on the $195 of drinks and food) is printed after the subtotal.
const barTab = () => [
  { name: "HOUSE MARGARITA", quantity: 2, price: 34 },
  { name: "Snack Plate", quantity: 1, price: 18 },
  { name: "NEGRONI", quantity: 1, price: 27 },
  { name: "DAIQUIRI", quantity: 1, price: 20 },
  { name: "Local Lager", quantity: 2, price: 14 },
  { name: "Spritz", quantity: 2, price: 42 },
  { name: "OLD FASHIONED", quantity: 1, price: 18 },
  { name: "ZOMBIE", quantity: 1, price: 22 },
  { name: "District Improvement Fee", quantity: 1, price: 3.9 },
];

test("a correct read passes through unchanged", () => {
  const out = normalizeScanResult({ subtotal: 198.9, tax: 20.09, tip: 42.9, total: 261.89, items: barTab() });
  assert.equal(out.subtotal, 198.9);
  assert.equal(out.tip, 42.9);
  assert.equal(out.total, 261.89);
  assert.equal(out.items.length, 9);
});

test("gratuity listed as an item after the subtotal moves to tip without shrinking the subtotal", () => {
  const out = normalizeScanResult({
    subtotal: 198.9, tax: 20.09, tip: 0, total: 261.89,
    items: [...barTab(), { name: "22% Auto-Gratuity (22.00%)", quantity: 1, price: 42.9 }],
  });
  assert.equal(out.subtotal, 198.9);
  assert.equal(out.tip, 42.9);
  assert.equal(out.total, 261.89);
  assert.ok(!out.items.some((i: any) => /grat/i.test(i.name)));
});

test("gratuity counted inside the subtotal is taken back out of it", () => {
  const out = normalizeScanResult({
    subtotal: 241.8, tax: 20.09, tip: 0, total: 261.89,
    items: [...barTab(), { name: "Auto Gratuity", quantity: 1, price: 42.9 }],
  });
  assert.equal(out.subtotal, 198.9);
  assert.equal(out.tip, 42.9);
  assert.equal(out.total, 261.89);
});

test("a percentage fee is not mistaken for gratuity", () => {
  const out = normalizeScanResult({ subtotal: 198.9, tax: 20.09, tip: 42.9, total: 261.89, items: barTab() });
  assert.ok(out.items.some((i: any) => i.name === "District Improvement Fee"));
  assert.equal(out.tip, 42.9);
});

test("a leading count matching the quantity is stripped from the name", () => {
  const items = barTab().map(i => i.quantity > 1 ? { ...i, name: `${i.quantity} ${i.name}` } : i);
  const out = normalizeScanResult({ subtotal: 198.9, tax: 20.09, tip: 42.9, total: 261.89, items });
  assert.deepEqual(
    out.items.filter((i: any) => i.quantity > 1).map((i: any) => i.name),
    ["HOUSE MARGARITA", "Local Lager", "Spritz"],
  );
});

test("a number that's part of the dish name is kept", () => {
  const out = normalizeScanResult({ subtotal: 12, tax: 0, tip: 0, total: 12, items: [{ name: "7 Layer Dip", quantity: 1, price: 12 }] });
  assert.equal(out.items[0].name, "7 Layer Dip");
});
