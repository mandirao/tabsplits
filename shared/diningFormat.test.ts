import { test } from "node:test";
import assert from "node:assert/strict";
import { initialAssignees, planFormat, suggestFormat, type FormatItem } from "./diningFormat";

let n = 0;
const item = (category: string | null, price: number, extra: Partial<FormatItem> = {}): FormatItem =>
  ({ id: `i${++n}`, category, price, quantity: 1, ...extra });

test("a cocktail-heavy tab suggests Item by item", () => {
  const items = [item("drink", 16, { quantity: 6 }), item("drink", 48), item("appetizer", 14)];
  const s = suggestFormat(items, 4);
  assert.equal(s?.format, "mixed");
  assert.match(s!.reason, /Mostly drinks/);
});

test("drinks only suggests Item by item", () => {
  assert.equal(suggestFormat([item("drink", 12), item("drink", 9)], 2)?.format, "mixed");
});

test("one entrée per diner with a couple of shared apps suggests Coursed", () => {
  const items = [item("meal", 28, { quantity: 2 }), item("meal", 32), item("meal", 26), item("appetizer", 14), item("appetizer", 12), item("drink", 10, { quantity: 4 })];
  const s = suggestFormat(items, 4);
  assert.equal(s?.format, "courses");
  assert.equal(s?.reason, "4 entrées for 4 diners, plus 2 plates to share");
});

test("many shared plates and few entrées suggests Family style", () => {
  const items = [
    item("appetizer", 14), item("appetizer", 12), item("appetizer", 16), item("appetizer", 11),
    item("meal", 30), item("dessert", 10), item("drink", 12, { quantity: 6 }),
  ];
  assert.equal(suggestFormat(items, 6)?.format, "family");
});

test("far more entrées than diners suggests Family style", () => {
  const items = [item("meal", 25, { quantity: 7 }), item("drink", 10, { quantity: 3 })];
  assert.equal(suggestFormat(items, 3)?.format, "family");
});

test("no suggestion for a single diner or an unclear bill", () => {
  assert.equal(suggestFormat([item("meal", 20)], 1), null);
  // 2 entrées for 5 diners and one shared plate: no clear pattern
  assert.equal(suggestFormat([item("meal", 20, { quantity: 2 }), item("appetizer", 12), item("drink", 8)], 5), null);
});

test("planFormat: shared-flagged items start with everyone in every format, including Item by item", () => {
  const wine = item("drink", 60, { shared: true });
  const beer = item("drink", 8);
  const steak = item("meal", 40);
  const fries = item("appetizer", 9);
  const items = [wine, beer, steak, fries];

  assert.deepEqual(planFormat(items, "mixed").sharedIds, [wine.id]);
  assert.deepEqual(planFormat(items, "courses").sharedIds, [wine.id, fries.id]);
  assert.deepEqual(planFormat(items, "family").sharedIds, [wine.id, steak.id, fries.id]);

  const plan = planFormat(items, "courses");
  assert.deepEqual(plan.toAssign, { drink: 1, meal: 1 });
  assert.equal(plan.toAssignCount, 2);
});

test("initialAssignees: Family style starts food with everyone and drinks with no one", () => {
  const diners = ["a", "b", "c"];
  assert.deepEqual(initialAssignees(item("meal", 40), "family", diners), diners);
  assert.deepEqual(initialAssignees(item("appetizer", 12), "family", diners), diners);
  assert.deepEqual(initialAssignees(item("drink", 14), "family", diners), []);
  assert.deepEqual(initialAssignees(item("drink", 60, { shared: true }), "family", diners), diners);
});

test("initialAssignees: Coursed leaves entrées blank, and no format means no one", () => {
  assert.deepEqual(initialAssignees(item("meal", 40), "courses", ["a", "b"]), []);
  assert.deepEqual(initialAssignees(item("dessert", 11), "courses", ["a", "b"]), ["a", "b"]);
  assert.deepEqual(initialAssignees(item("meal", 40), null, ["a", "b"]), []);
});

test("initialAssignees: an existing assignment is never replaced by everyone", () => {
  assert.deepEqual(initialAssignees({ ...item("meal", 40), assignedTo: ["b"] }, "family", ["a", "b"]), ["b"]);
});
