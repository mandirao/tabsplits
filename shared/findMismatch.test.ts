import { test } from "node:test";
import assert from "node:assert/strict";
import { findMismatch, totalsHint, type ReceiptReread } from "./findMismatch";

const item = (id: string, name: string, price: number, quantity = 1) => ({ id, name, price: price.toFixed(2), quantity });
const line = (name: string, price: number, quantity = 1) => ({ name, price, quantity });
const read = (subtotal: number, items: ReceiptReread["items"], addOns: ReceiptReread["addOns"] = []): ReceiptReread => ({ subtotal, items, addOns });

test("points at the item whose price was misread", () => {
  const r = findMismatch([item("a", "Stew", 15), item("b", "Tacos", 22)], 40, read(40, [line("Stew", 18), line("Tacos", 22)]));
  assert.equal(r.explained, true);
  assert.deepEqual(r.findings, [{ kind: "price", itemId: "a", itemName: "Stew", have: 15, receipt: 18, quantity: 1, quantityDiffers: false }]);
});

test("a dropped add-on is tied to the dish it was printed under", () => {
  const r = findMismatch([item("a", "Stew", 18), item("b", "Short Rib Tacos", 22)], 43,
    read(43, [line("Stew", 18), line("Short Rib Tacos", 22), line("Add Guac", 3)], [{ name: "ADD GUAC", under: "SHORT RIB TACOS" }]));
  assert.equal(r.explained, true);
  assert.deepEqual(r.findings, [{ kind: "missing", name: "Add Guac", quantity: 1, price: 3, itemId: "b", itemName: "Short Rib Tacos" }]);
});

test("a misread subtotal is found when every item is right", () => {
  const r = findMismatch([item("a", "Stew", 18), item("b", "Tacos", 22)], 43, read(40, [line("Stew", 18), line("Tacos", 22)]));
  assert.deepEqual(r, { findings: [{ kind: "subtotal", have: 43, receipt: 40 }], explained: true });
});

test("an item that isn't on the receipt is found", () => {
  const r = findMismatch([item("a", "Stew", 18), item("b", "Soda", 3)], 18, read(18, [line("Stew", 18)]));
  assert.deepEqual(r.findings, [{ kind: "extra", itemId: "b", itemName: "Soda", have: 3 }]);
});

test("differences that don't explain the gap are left out when one does", () => {
  const r = findMismatch([item("a", "Stew", 15), item("b", "Tacos", 22)], 40, read(40, [line("Stew", 18), line("Tacos", 27)]));
  assert.equal(r.explained, true);
  assert.deepEqual(r.findings.map(f => f.kind === "price" && f.itemId), ["a"]);
});

test("two possible answers are both shown, and neither is claimed as the answer", () => {
  const r = findMismatch([item("a", "Stew", 15), item("b", "Tacos", 22)], 40, read(40, [line("Stew", 18), line("Tacos", 25)]));
  assert.equal(r.explained, false);
  assert.equal(r.findings.length, 2);
});

test("a second read that agrees with the tab finds nothing and doesn't claim to", () => {
  const r = findMismatch([item("a", "Stew", 18)], 21, read(21, [line("Stew", 18)]));
  assert.deepEqual(r, { findings: [], explained: false });
});

test("renamed, misspelled and reworded items still pair up", () => {
  const r = findMismatch([item("a", "Mezcal Margarta", 39, 3), item("b", "Fizzy water", 8, 2), item("c", "Stew", 15)], 65,
    read(65, [line("Mezcal Margarita", 39, 3), line("Topo Chico", 8, 2), line("Stew", 18)]));
  assert.deepEqual(r.findings.map(f => f.kind), ["price"]);
  assert.equal(r.explained, true);
});

test("totalsHint says which side the printed total agrees with", () => {
  assert.equal(totalsHint(40, 43, 4, 44), "items-right");
  assert.equal(totalsHint(40, 43, 4, 47), "subtotal-right");
  assert.equal(totalsHint(40, 43, 4, 50), null);
  assert.equal(totalsHint(40, 43, 4, undefined), null);
});
