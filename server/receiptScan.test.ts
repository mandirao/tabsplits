import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeReread, normalizeScanResult } from "./receiptScan";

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

test("a correct read keeps its totals, with the fee moved out of the subtotal into fees", () => {
  const out = normalizeScanResult({ subtotal: 198.9, tax: 20.09, tip: 42.9, total: 261.89, items: barTab() });
  assert.equal(out.subtotal, 195);
  assert.equal(out.fees, 3.9);
  assert.equal(out.feeLabel, "District Improvement Fee");
  assert.equal(out.tip, 42.9);
  assert.equal(out.total, 261.89);
  assert.equal(out.items.length, 8);
});

test("gratuity listed as an item after the subtotal moves to tip without shrinking the subtotal", () => {
  const out = normalizeScanResult({
    subtotal: 198.9, tax: 20.09, tip: 0, total: 261.89,
    items: [...barTab(), { name: "22% Auto-Gratuity (22.00%)", quantity: 1, price: 42.9 }],
  });
  assert.equal(out.subtotal, 195);
  assert.equal(out.fees, 3.9);
  assert.equal(out.tip, 42.9);
  assert.equal(out.total, 261.89);
  assert.ok(!out.items.some((i: any) => /grat/i.test(i.name)));
});

test("gratuity counted inside the subtotal is taken back out of it", () => {
  const out = normalizeScanResult({
    subtotal: 241.8, tax: 20.09, tip: 0, total: 261.89,
    items: [...barTab(), { name: "Auto Gratuity", quantity: 1, price: 42.9 }],
  });
  assert.equal(out.subtotal, 195);
  assert.equal(out.fees, 3.9);
  assert.equal(out.tip, 42.9);
  assert.equal(out.total, 261.89);
});

test("a percentage fee is not mistaken for gratuity", () => {
  const out = normalizeScanResult({ subtotal: 198.9, tax: 20.09, tip: 42.9, total: 261.89, items: barTab() });
  assert.ok(!out.items.some((i: any) => /fee/i.test(i.name)));
  assert.equal(out.fees, 3.9);
  assert.equal(out.tip, 42.9);
});

test("a fee printed after the subtotal leaves the subtotal alone", () => {
  const items = barTab().filter(i => !/fee/i.test(i.name));
  const out = normalizeScanResult({
    subtotal: 195, tax: 20.09, tip: 42.9, total: 261.89,
    items: [...items, { name: "Dairy Block Improvement Fee", quantity: 1, price: 3.9 }],
  });
  assert.equal(out.subtotal, 195);
  assert.equal(out.fees, 3.9);
  assert.equal(out.feeLabel, "Dairy Block Improvement Fee");
  assert.equal(out.total, 261.89);
});

test("fees the model already reported are kept, and taken out of a subtotal that includes them", () => {
  const items = barTab().filter(i => !/fee/i.test(i.name));
  const out = normalizeScanResult({
    subtotal: 198.9, tax: 20.09, tip: 0, total: 218.99, fees: 3.9, feeLabel: "Kitchen Appreciation Fee", items,
  });
  assert.equal(out.subtotal, 195);
  assert.equal(out.fees, 3.9);
  assert.equal(out.feeLabel, "Kitchen Appreciation Fee");
});

test("several fees are summed and their names joined", () => {
  const out = normalizeScanResult({
    subtotal: 100, tax: 8, tip: 0, total: 111,
    items: [
      { name: "Burger", quantity: 1, price: 100 },
      { name: "Living Wage Surcharge", quantity: 1, price: 2 },
      { name: "Credit Card Fee", quantity: 1, price: 1 },
    ],
  });
  assert.equal(out.fees, 3);
  assert.equal(out.feeLabel, "Living Wage Surcharge + Credit Card Fee");
  assert.equal(out.subtotal, 100);
});

test("order-specific charges like corkage stay items", () => {
  const out = normalizeScanResult({
    subtotal: 45, tax: 0, tip: 0, total: 45,
    items: [{ name: "Pasta", quantity: 1, price: 25 }, { name: "Corkage Fee", quantity: 1, price: 20 }],
  });
  assert.equal(out.items.length, 2);
  assert.equal(out.fees, 0);
  assert.equal(out.feeLabel, null);
});

test("a leading count matching the quantity is stripped from the name", () => {
  const items = barTab().map(i => i.quantity > 1 ? { ...i, name: `${i.quantity} ${i.name}` } : i);
  const out = normalizeScanResult({ subtotal: 198.9, tax: 20.09, tip: 42.9, total: 261.89, items });
  assert.deepEqual(
    out.items.filter((i: any) => i.quantity > 1).map((i: any) => i.name),
    ["House Margarita", "Local Lager", "Spritz"],
  );
});

test("a number that's part of the dish name is kept", () => {
  const out = normalizeScanResult({ subtotal: 12, tax: 0, tip: 0, total: 12, items: [{ name: "7 Layer Dip", quantity: 1, price: 12 }] });
  assert.equal(out.items[0].name, "7 Layer Dip");
});

test("all-caps item and restaurant names come back in Title Case", () => {
  const out = normalizeScanResult({ restaurantName: "RIPTIDE TAPROOM", subtotal: 30, tax: 0, tip: 0, total: 30, items: [
    { name: "RIPTIDE", quantity: 1, price: 14 },
    { name: "Snack Plate", quantity: 1, price: 16 },
  ] });
  assert.deepEqual(out.items.map((i: any) => i.name), ["Riptide", "Snack Plate"]);
  assert.equal(out.restaurantName, "Riptide Taproom");
});

test("the second read keeps priced add-ons as their own lines, with the dish they're under", () => {
  const out = normalizeReread({
    lines: [
      { name: "SHORT RIB TACOS", quantity: 1, price: 22, under: null },
      { name: "ADD GUAC", quantity: 1, price: 3, under: "SHORT RIB TACOS" },
    ],
    subtotal: 25, tax: 2, tip: 0, fees: 0, feeLabel: null, total: 27,
  });
  assert.deepEqual(out, {
    items: [{ name: "Short Rib Tacos", quantity: 1, price: 22 }, { name: "Add Guac", quantity: 1, price: 3 }],
    subtotal: 25,
    addOns: [{ name: "ADD GUAC", under: "SHORT RIB TACOS" }],
  });
});

test("an empty or malformed second read doesn't throw", () => {
  assert.deepEqual(normalizeReread({}), { items: [], subtotal: 0, addOns: [] });
});
