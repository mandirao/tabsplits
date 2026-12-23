/**
 * Dining formats decide which items start with everyone selected on the Assign
 * step. The organizer still sees and confirms every item; nothing is assigned
 * without them. `startsWithEveryone` is the single source of that rule: the
 * Format step's preview and the Assign step both use it, so what the preview
 * promises is what happens.
 */

import { getItemLineTotal } from "./splitMath";

export type DiningFormat = "family" | "courses" | "mixed";

export interface FormatItem {
  id: string;
  price: string | number;
  quantity?: number | null;
  category?: string | null;
  /** The AI (or the organizer) marked it as for the whole table: a bottle, pitcher, platter. */
  shared?: boolean | null;
}

export interface FormatPlan {
  /** Items that start with everyone selected. */
  sharedIds: string[];
  /** Items that start with no one selected, counted by category ("__none__" = uncategorized). */
  toAssign: Record<string, number>;
  toAssignCount: number;
}

/** Whether this item starts with everyone selected in a format. */
export function startsWithEveryone(item: FormatItem, format: DiningFormat): boolean {
  if (item.shared) return true;
  if (format === "family") return item.category !== "drink";
  if (format === "courses") return item.category === "appetizer" || item.category === "dessert" || item.category === "other";
  return false;
}

export function planFormat(items: FormatItem[], format: DiningFormat): FormatPlan {
  const sharedIds: string[] = [];
  const toAssign: Record<string, number> = {};
  let toAssignCount = 0;
  for (const item of items) {
    if (startsWithEveryone(item, format)) {
      sharedIds.push(item.id);
    } else {
      const key = item.category ?? "__none__";
      toAssign[key] = (toAssign[key] ?? 0) + 1;
      toAssignCount++;
    }
  }
  return { sharedIds, toAssign, toAssignCount };
}

/**
 * Who is selected when an item's assign sheet opens: whoever it's already
 * assigned to, otherwise everyone or no one, depending on the format.
 */
export function initialAssignees(
  item: FormatItem & { assignedTo?: unknown },
  format: DiningFormat | null,
  dinerIds: string[],
): string[] {
  const assigned = (item.assignedTo as string[] | null | undefined) ?? [];
  if (assigned.length > 0) return assigned;
  return format && startsWithEveryone(item, format) ? dinerIds : [];
}

export interface FormatSuggestion {
  format: DiningFormat;
  /** One short line saying why, in the bill's own numbers. */
  reason: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Guesses the format from what was ordered and how many people ate. Returns
 * null when nothing clearly fits, so the organizer chooses without a nudge.
 *
 * - Mostly drinks (or no food): Item by item, since drinks are personal.
 * - About one entrée per diner: Coursed.
 * - Many shared plates with few entrées, or far more entrées than diners: Family style.
 */
export function suggestFormat(items: FormatItem[], dinerCount: number): FormatSuggestion | null {
  if (items.length === 0 || dinerCount < 2) return null;

  const qty = (i: FormatItem) => Math.max(1, i.quantity ?? 1);
  const isDrink = (i: FormatItem) => i.category === "drink";
  const isEntree = (i: FormatItem) => i.category === "meal" && !i.shared;
  const isSharedPlate = (i: FormatItem) =>
    !isDrink(i) && (i.shared || i.category === "appetizer" || i.category === "dessert");

  const total = items.reduce((s, i) => s + getItemLineTotal(i), 0);
  const drinkSpend = items.filter(isDrink).reduce((s, i) => s + getItemLineTotal(i), 0);
  const foodCount = items.filter(i => !isDrink(i)).reduce((s, i) => s + qty(i), 0);
  const drinkCount = items.filter(isDrink).reduce((s, i) => s + qty(i), 0);
  const entrees = items.filter(isEntree).reduce((s, i) => s + qty(i), 0);
  const sharedPlates = items.filter(isSharedPlate).reduce((s, i) => s + qty(i), 0);

  if (foodCount === 0 || (total > 0 && drinkSpend / total > 0.6)) {
    return {
      format: "mixed",
      reason: foodCount === 0
        ? `All drinks: ${plural(drinkCount, "drink", "drinks")}, no food`
        : `Mostly drinks: ${plural(drinkCount, "drink", "drinks")} make up ${Math.round((drinkSpend / total) * 100)}% of the bill`,
    };
  }

  const diners = plural(dinerCount, "diner", "diners");
  const tolerance = Math.max(1, Math.round(dinerCount * 0.2));

  if (entrees > 0 && Math.abs(entrees - dinerCount) <= tolerance) {
    const extra = sharedPlates > 0 ? `, plus ${plural(sharedPlates, "plate", "plates")} to share` : "";
    return { format: "courses", reason: `${plural(entrees, "entrée", "entrées")} for ${diners}${extra}` };
  }

  if (entrees > dinerCount + tolerance) {
    return { format: "family", reason: `${plural(entrees, "entrée", "entrées")} for ${diners}: looks like the table shared` };
  }

  if (sharedPlates >= 2 && entrees < dinerCount * 0.7) {
    return {
      format: "family",
      reason: `${plural(sharedPlates, "plate", "plates")} to share and ${plural(entrees, "entrée", "entrées")} for ${diners}`,
    };
  }

  return null;
}
