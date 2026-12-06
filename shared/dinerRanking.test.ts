import { test } from "node:test";
import assert from "node:assert/strict";
import { rankDiners } from "./dinerRanking";

const now = new Date("2026-12-06T00:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const person = (id: string, name = id) => ({ id, name });

test("a frequent diner outranks a one-off guest from last week", () => {
  const ranked = rankDiners([person("guest"), person("regular")], [
    { personId: "guest", date: daysAgo(7) },
    ...[10, 24, 38, 52, 66].map(d => ({ personId: "regular", date: daysAgo(d) })),
  ], now);
  assert.deepEqual(ranked.map(p => p.id), ["regular", "guest"]);
  assert.equal(ranked[0].tabCount, 5);
});

test("someone from last week outranks someone from last year", () => {
  const ranked = rankDiners([person("old"), person("recent")], [
    { personId: "old", date: daysAgo(300) },
    { personId: "old", date: daysAgo(320) },
    { personId: "recent", date: daysAgo(7) },
  ], now);
  assert.deepEqual(ranked.map(p => p.id), ["recent", "old"]);
});

test("people never on a tab come last, alphabetically", () => {
  const ranked = rankDiners([person("z", "Zoe"), person("a", "Ann"), person("b", "Bo")], [
    { personId: "b", date: daysAgo(90) },
  ], now);
  assert.deepEqual(ranked.map(p => p.name), ["Bo", "Ann", "Zoe"]);
  assert.equal(ranked[1].lastTabAt, null);
  assert.equal(ranked[1].tabCount, 0);
});
