/**
 * Finds which line is behind a totals mismatch. The totals alone only say how
 * far off a tab is, so this compares the tab with a second, independent read of
 * the receipt photo and keeps the differences that account for the gap.
 */

import { getItemLineTotal, reconcileItems } from "./splitMath";

/** A second read of the receipt, cleaned up the same way as the first scan. */
export interface ReceiptReread {
  items: { name: string; quantity: number; price: number }[];
  subtotal: number;
  /** Priced add-ons ("Add Guac 3.00") and the dish each was printed under. */
  addOns: { name: string; under: string }[];
}

export type MismatchFinding =
  | { kind: "price"; itemId: string; itemName: string; have: number; receipt: number; quantity: number; quantityDiffers: boolean }
  /** On the receipt but not on the tab. `itemId` is the dish it was printed under, if that's on the tab. */
  | { kind: "missing"; name: string; quantity: number; price: number; itemId?: string; itemName?: string }
  | { kind: "extra"; itemId: string; itemName: string; have: number }
  | { kind: "subtotal"; have: number; receipt: number };

export interface MismatchResult {
  findings: MismatchFinding[];
  /** True when fixing these findings closes the gap to the cent. */
  explained: boolean;
}

interface TabItem {
  id: string;
  name: string;
  quantity?: number | null;
  price: string | number;
}

const cents = (n: number) => Math.round(n * 100);
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
const sameName = (a: string, b: string) => words(a).join(" ") === words(b).join(" ");

/** 0–1: how much two names overlap, by letter pairs, so "Marg" and "Margarita" or a misread letter still match. */
function similarity(a: string, b: string): number {
  const pairs = (s: string) => {
    const t = words(s).join(" ");
    return Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2));
  };
  const pa = pairs(a), pb = pairs(b);
  if (pa.length === 0 || pb.length === 0) return 0;
  const rest = [...pb];
  let shared = 0;
  for (const p of pa) {
    const at = rest.indexOf(p);
    if (at !== -1) { shared++; rest.splice(at, 1); }
  }
  return (2 * shared) / (pa.length + pb.length);
}

/** How much fixing a finding moves (items total − subtotal), in cents. */
function effect(f: MismatchFinding): number {
  switch (f.kind) {
    case "price": return cents(f.receipt) - cents(f.have);
    case "missing": return cents(f.price);
    case "extra": return -cents(f.have);
    case "subtotal": return cents(f.have) - cents(f.receipt);
  }
}

/** The smallest sets of findings (up to 3) whose fixes add up to exactly `target`. */
function smallestSets(findings: MismatchFinding[], target: number): MismatchFinding[][] {
  for (let size = 1; size <= Math.min(3, findings.length); size++) {
    const found: MismatchFinding[][] = [];
    const pick = (from: number, chosen: MismatchFinding[], sum: number) => {
      if (chosen.length === size) { if (sum === target) found.push(chosen); return; }
      for (let i = from; i < findings.length; i++) pick(i + 1, [...chosen, findings[i]], sum + effect(findings[i]));
    };
    pick(0, [], 0);
    if (found.length > 0) return found;
  }
  return [];
}

export function findMismatch(items: TabItem[], subtotal: string | number, reread: ReceiptReread): MismatchResult {
  const recon = reconcileItems(items, subtotal);
  if (recon.matches) return { findings: [], explained: true };

  // Pair each tab item with a receipt line: same name first, then the closest
  // name, then (for names read very differently) the same amount.
  const left = new Set(items.map(i => i.id));
  const lines = reread.items.map((line, index) => ({ ...line, index }));
  const open = new Set(lines.map(l => l.index));
  const pairs: { item: TabItem; line: (typeof lines)[number] }[] = [];
  const pairUp = (score: (item: TabItem, line: (typeof lines)[number]) => number) => {
    const candidates = items.filter(i => left.has(i.id))
      .flatMap(item => lines.filter(l => open.has(l.index)).map(line => ({ item, line, score: score(item, line) })))
      .filter(c => c.score > 0)
      .sort((a, b) => b.score - a.score);
    for (const c of candidates) {
      if (!left.has(c.item.id) || !open.has(c.line.index)) continue;
      left.delete(c.item.id);
      open.delete(c.line.index);
      pairs.push(c);
    }
  };
  const samePrice = (item: TabItem, line: { price: number }) => cents(getItemLineTotal(item)) === cents(line.price);
  pairUp((i, l) => (sameName(i.name, l.name) ? (samePrice(i, l) ? 2 : 1) : 0));
  pairUp((i, l) => {
    const s = similarity(i.name, l.name);
    return s >= 0.6 ? s + (samePrice(i, l) ? 1 : 0) : 0;
  });
  pairUp((i, l) => (samePrice(i, l) ? 1 : 0));

  const findings: MismatchFinding[] = [];
  if (reread.subtotal > 0 && cents(reread.subtotal) !== cents(recon.subtotal)) {
    findings.push({ kind: "subtotal", have: recon.subtotal, receipt: reread.subtotal });
  }
  for (const { item, line } of pairs) {
    if (samePrice(item, line)) continue;
    findings.push({
      kind: "price", itemId: item.id, itemName: item.name, have: getItemLineTotal(item), receipt: line.price,
      quantity: line.quantity, quantityDiffers: line.quantity !== (item.quantity ?? 1),
    });
  }
  for (const line of lines.filter(l => open.has(l.index) && cents(l.price) !== 0)) {
    const under = reread.addOns.find(a => sameName(a.name, line.name))?.under;
    const parent = under
      ? items.find(i => sameName(i.name, under)) ?? items.find(i => similarity(i.name, under) >= 0.6)
      : undefined;
    findings.push({ kind: "missing", name: line.name, quantity: line.quantity, price: line.price, itemId: parent?.id, itemName: parent?.name });
  }
  for (const item of items.filter(i => left.has(i.id))) {
    findings.push({ kind: "extra", itemId: item.id, itemName: item.name, have: getItemLineTotal(item) });
  }

  const sets = smallestSets(findings, -cents(recon.difference));
  // One clear answer: show only that. Several, or none that add up: show every difference as something to check.
  if (sets.length === 1) return { findings: sets[0], explained: true };
  return { findings: sets.length > 1 ? [...new Set(sets.flat())] : findings, explained: false };
}

export type TotalsHint = "items-right" | "subtotal-right" | null;

/**
 * Which side of a mismatch the printed total agrees with. `extras` is the fees,
 * tax and tip already on the receipt.
 */
export function totalsHint(itemsTotal: number, subtotal: number, extras: number, printedTotal: number | undefined): TotalsHint {
  if (!printedTotal || printedTotal <= 0 || subtotal <= 0) return null;
  if (cents(itemsTotal) === cents(subtotal)) return null;
  if (cents(itemsTotal + extras) === cents(printedTotal)) return "items-right";
  if (cents(subtotal + extras) === cents(printedTotal)) return "subtotal-right";
  return null;
}
