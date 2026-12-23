import { test } from "node:test";
import assert from "node:assert/strict";
import { addDinersToItem, bulkStart, itemsSharedByAll, walkOrder, walkPosition } from "./assignFlow";

const item = (id: string, category: string | null, assignedTo: string[] = [], assignedQuantities: Record<string, number> = {}) =>
  ({ id, category, price: "10.00", quantity: 1, assignedTo, assignedQuantities });

test("walkOrder: food, then drinks, then uncategorized, dropping nothing", () => {
  const items = [item("x", null), item("beer", "drink"), item("cake", "dessert"), item("dip", "appetizer"), item("odd", "mystery")];
  assert.deepEqual(walkOrder(items).map(i => i.id), ["dip", "cake", "beer", "x", "odd"]);
});

test("walkPosition counts within the item's own group", () => {
  const items = [item("beer", "drink"), item("cake", "dessert"), item("dip", "appetizer")];
  assert.deepEqual(walkPosition(items, "cake"), { group: "food", index: 2, total: 2 });
  assert.deepEqual(walkPosition(items, "beer"), { group: "drinks", index: 1, total: 1 });
  assert.equal(walkPosition(items, "gone"), null);
});

test("bulkStart keeps an assignment the items agree on, with its shares", () => {
  const items = [item("a", "drink", ["p", "q"], { p: 2, q: 1 }), item("b", "drink", ["q", "p"], { q: 1, p: 2 })];
  assert.deepEqual(bulkStart(items, "family", ["p", "q", "r"]), { people: ["p", "q"], quantities: { p: 2, q: 1 }, mixed: false });
});

test("bulkStart flags items assigned to different people", () => {
  assert.deepEqual(bulkStart([item("a", "drink", ["p"]), item("b", "drink", ["q"])], "family", ["p", "q"]),
    { people: [], quantities: {}, mixed: true });
});

test("bulkStart uses the format for unassigned items", () => {
  assert.deepEqual(bulkStart([item("a", "meal"), item("b", "meal")], "family", ["p", "q"]).people, ["p", "q"]);
  assert.deepEqual(bulkStart([item("a", "drink"), item("b", "drink")], "family", ["p", "q"]).people, []);
});

test("itemsSharedByAll finds only what the whole table split", () => {
  const items = [item("all", "meal", ["p", "q"]), item("one", "meal", ["p"]), item("none", "meal")];
  assert.deepEqual(itemsSharedByAll(items, ["p", "q"]).map(i => i.id), ["all"]);
  assert.deepEqual(itemsSharedByAll(items, ["p"]), []);
});

test("addDinersToItem keeps equal splits equal and gives one share otherwise", () => {
  assert.deepEqual(addDinersToItem(item("a", "meal", ["p", "q"]), ["r"]), { assignedTo: ["p", "q", "r"], assignedQuantities: {} });
  assert.deepEqual(addDinersToItem(item("a", "meal", ["p", "q"], { p: 2, q: 1 }), ["r"]),
    { assignedTo: ["p", "q", "r"], assignedQuantities: { p: 2, q: 1, r: 1 } });
});
