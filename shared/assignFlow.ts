/**
 * Rules for the wizard's Assign step: the order items come up in, what a
 * several-items-at-once sheet starts with, and which items a diner added late
 * may have missed.
 */

import { initialAssignees, type DiningFormat, type FormatItem } from "./diningFormat";

export interface AssignableItem extends FormatItem {
  assignedTo?: unknown;
  assignedQuantities?: unknown;
}

export type WalkGroup = "food" | "drinks" | "other";

const FOOD_ORDER = ["appetizer", "meal", "dessert", "other"];

const assignees = (item: AssignableItem) => (item.assignedTo as string[] | null | undefined) ?? [];
const weights = (item: AssignableItem) => (item.assignedQuantities as Record<string, number> | null | undefined) ?? {};

/** Food, then drinks, then anything uncategorized. */
export function walkGroup(item: { category?: string | null }): WalkGroup {
  if (item.category === "drink") return "drinks";
  return item.category && FOOD_ORDER.includes(item.category) ? "food" : "other";
}

/** Every item in the order the Assign step goes through them. */
export function walkOrder<T extends { category?: string | null }>(items: T[]): T[] {
  return [
    ...FOOD_ORDER.flatMap(cat => items.filter(i => i.category === cat)),
    ...items.filter(i => walkGroup(i) === "drinks"),
    ...items.filter(i => walkGroup(i) === "other"),
  ];
}

/** Where an item sits within its own group, e.g. the 4th of 12 dishes. */
export function walkPosition<T extends { id: string; category?: string | null }>(items: T[], id: string) {
  const current = items.find(i => i.id === id);
  if (!current) return null;
  const group = walkGroup(current);
  const inGroup = walkOrder(items).filter(i => walkGroup(i) === group);
  return { group, index: inGroup.findIndex(i => i.id === id) + 1, total: inGroup.length };
}

/**
 * What a sheet for several items starts with. When they all agree, that's the
 * selection; when they differ, it starts blank and `mixed` says that saving
 * will replace what's there.
 */
export function bulkStart(items: AssignableItem[], format: DiningFormat | null, dinerIds: string[]) {
  const key = (i: AssignableItem) => JSON.stringify([
    [...initialAssignees(i, format, dinerIds)].sort(),
    Object.entries(weights(i)).sort(([a], [b]) => a.localeCompare(b)),
  ]);
  const mixed = new Set(items.map(key)).size > 1;
  if (mixed || items.length === 0) {
    return { people: [] as string[], quantities: {} as Record<string, number>, mixed };
  }
  return { people: initialAssignees(items[0], format, dinerIds), quantities: { ...weights(items[0]) }, mixed };
}

/** Items split among every one of these diners (at least two, or it isn't sharing). */
export function itemsSharedByAll<T extends AssignableItem>(items: T[], dinerIds: string[]): T[] {
  if (dinerIds.length < 2) return [];
  return items.filter(i => dinerIds.every(id => assignees(i).includes(id)));
}

/** Adds diners to an item; when it's split by share, each joins with one share. */
export function addDinersToItem(item: AssignableItem, dinerIds: string[]) {
  const assignedTo = [...new Set([...assignees(item), ...dinerIds])];
  const assignedQuantities = { ...weights(item) };
  if (Object.keys(assignedQuantities).length > 0) {
    for (const id of dinerIds) assignedQuantities[id] ??= 1;
  }
  return { assignedTo, assignedQuantities };
}
