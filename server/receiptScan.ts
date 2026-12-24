/**
 * The receipt-scan prompt and the cleanup applied to the vision model's
 * answer. Kept out of the route so the cleanup can be unit-tested and the
 * prompt can be run against real receipts outside the server.
 */

import { toTitleCase } from "../shared/itemName";
import type { ReceiptReread } from "../shared/findMismatch";

export const RECEIPT_SCAN_PROMPT = `Analyze this restaurant receipt image and extract ALL information in JSON format:
{
  "restaurantName": "name of restaurant",
  "items": [
    {"name": "item name", "quantity": 1, "price": 12.99}
  ],
  "subtotal": 0.00,
  "tax": 0.00,
  "tip": 0.00,
  "fees": 0.00,
  "feeLabel": null,
  "total": 0.00
}

CRITICAL REQUIREMENTS:
1. Extract EVERY SINGLE food/drink item - do not skip any items
2. Count items carefully and double-check you captured them all
3. Use exact item names from the receipt
4. Parse quantities if shown (e.g., "2x Burger" = quantity: 2)
5. All prices must be numbers, not strings
6. "price" is always the TOTAL price for that line as printed on the receipt (i.e. it already covers every unit in "quantity") — NOT a per-unit price. E.g. a line reading "2 Burger ... 24.00" must be {"name": "Burger", "quantity": 2, "price": 24.00}, not price: 12.00.

AUTO-GRATUITY / INCLUDED TIP DETECTION (very important):
- Look for line items labeled: "Gratuity", "Grat", "Auto Gratuity", "Auto-Grat", "Service Charge", "Svc Chg", "Service 22%", "Large Party Gratuity", "Party of 8+ Gratuity", "Mandatory Gratuity", "Included Tip", "Tip 20%", or any similar label, often printed with a percentage
- Do NOT treat a printed list of *suggested* tip amounts (e.g. "18%: $35.10  20%: $39.00  22%: $42.90" offered for the customer to choose) as a charged tip; only count a gratuity that is actually added into the total
- If found as a LINE ITEM: do NOT include it in the items array. Instead, put its amount in the "tip" field
- If found in the subtotal section or as a separate charge after subtotal: capture the amount in the "tip" field
- If the subtotal label says something like "Subtotal (incl. 18% gratuity)" or similar, try to back-calculate the gratuity amount and put it in "tip"
- If a separate tip/gratuity line AND a customer-added tip both appear, sum them into the "tip" field
- If no tip or gratuity appears anywhere on the receipt, set tip to 0
- "tip" is always the DOLLAR amount, never the percentage. E.g. "22% Auto-Gratuity (22.00%)   $42.90" → "tip": 42.90
- A gratuity line often comes AFTER the subtotal (e.g. "Subtotal 198.90 / 22% Auto-Gratuity 42.90 / Tax 20.09 / Total 261.89"). In that case the subtotal does not include it: report the subtotal exactly as printed

FEES ARE NOT TIPS AND NOT ITEMS:
- Fees and surcharges such as "District Improvement Fee (2.00%)", "Kitchen Appreciation Fee", "Health & Wellness Surcharge", "Living Wage Fee" or "Credit Card Fee" are NOT gratuity, even when they show a percentage. Never put their amount in "tip"
- Do NOT put these fees in the items array. Put their DOLLAR amount in "fees" (sum them if there are several) and their name exactly as printed in "feeLabel" (join several names with " + "). If there are none, set fees to 0 and feeLabel to null
- Report "subtotal" exactly as printed, whether or not it includes the fee
- Charges tied to one order, such as corkage or a cake-cutting or split-plate charge, ARE items

ITEMS LIST:
- Skip ONLY: order numbers, dates, phone numbers, addresses, headers/footers, tax lines, and any gratuity/tip/service charge lines (those go in "tip")
- Do NOT skip modifiers, add-ons, or substitutions that have a price
- If the same item name appears on multiple lines (e.g. "2x Lychee Martini" and "1x Lychee Martini"), COMBINE them into a single entry with the total quantity and the combined total price

MATH VERIFICATION:
- sum of item.price (each already a line total) should equal subtotal (before tax/tip)
- subtotal + fees + tax + tip should equal total (or subtotal + tax + tip when the printed subtotal already includes the fee)

Return ONLY the JSON object, no additional text.`;

const GRATUITY_PATTERN = /auto.?grat|gratuity|\bgrat\b|service.?charge|svc.?chg|large.?party|mandatory.?grat|suggested.?grat|included.?tip|auto.?tip/i;
/**
 * Bill-wide fees and surcharges ("District Improvement Fee (2.00%)", "Kitchen
 * Appreciation Fee", "Living Wage Surcharge"). These are split among diners like
 * tax, so they come out of the item list. Charges tied to a specific order
 * (corkage, cake cutting, split plate) stay items so they can be assigned, and
 * "service fee" is left alone because it's often a gratuity under another name.
 */
const FEE_PATTERN = /\bfee\b|surcharge/i;
const ITEM_FEE_PATTERN = /corkage|cake|cutting|split.?plate|plate.?shar|sharing|service|delivery/i;

export function isBillFeeName(name: string): boolean {
  return FEE_PATTERN.test(name) && !ITEM_FEE_PATTERN.test(name) && !GRATUITY_PATTERN.test(name);
}

const money = (n: number) => +n.toFixed(2);
const near = (a: number, b: number) => Math.abs(a - b) < 0.05;

/**
 * Cleans up the model's JSON: moves gratuity lines into tip and fee lines into
 * fees, keeps subtotal as the items-only amount, and merges duplicate items.
 * Afterwards subtotal + fees + tax + tip should equal total.
 */
export function normalizeScanResult(data: any): any {
  const sumPrices = (list: any[]) => list.reduce((sum: number, it: any) => sum + (Number(it.price) || 0), 0);
  const items: any[] = Array.isArray(data.items) ? data.items : [];

  const gratItems = items.filter(i => GRATUITY_PATTERN.test(String(i.name ?? "")));
  const feeItems = items.filter(i => !gratItems.includes(i) && isBillFeeName(String(i.name ?? "")));
  const cleanItems = items.filter(i => !gratItems.includes(i) && !feeItems.includes(i));
  const itemsSum = sumPrices(cleanItems);

  const modelFees = Number(data.fees) || 0;
  const feeTotal = money(modelFees + sumPrices(feeItems));
  const feeLabels = [
    ...(modelFees > 0 && data.feeLabel ? [String(data.feeLabel)] : []),
    ...feeItems.map(i => String(i.name).trim()),
  ];
  if (Array.isArray(data.items)) data.items = cleanItems;
  data.fees = feeTotal;
  data.feeLabel = feeTotal > 0 ? (feeLabels.join(" + ") || "Fee") : null;

  let subtotal = Number(data.subtotal ?? 0);
  const tax = Number(data.tax ?? 0);

  if (gratItems.length > 0) {
    const gratTotal = sumPrices(gratItems);
    // Only take the gratuity out of the subtotal if the subtotal included it.
    // Most receipts print the gratuity *after* the subtotal ("Subtotal
    // 198.90 / 22% Auto-Gratuity 42.90"); subtracting there left a $156
    // subtotal and a tab ~$43 short.
    if (near(subtotal, itemsSum + gratTotal) || near(subtotal, itemsSum + feeTotal + gratTotal)) {
      subtotal = Math.max(0, money(subtotal - gratTotal));
    }
    const currentTip = Number(data.tip ?? 0);
    if (currentTip < gratTotal - 0.01) data.tip = currentTip + gratTotal;
  }

  // A fee printed above the subtotal is counted in it; keep subtotal items-only.
  if (feeTotal > 0 && near(subtotal, itemsSum + feeTotal) && !near(subtotal, itemsSum)) {
    subtotal = Math.max(0, money(subtotal - feeTotal));
  }

  // The tip was folded into the subtotal ("Subtotal" already includes it).
  const tip = Number(data.tip ?? 0);
  const total = Number(data.total ?? 0);
  if (tip > 0 && near(subtotal + feeTotal + tax, total)) {
    subtotal = money(subtotal - tip);
  }
  data.subtotal = subtotal;

  if (gratItems.length > 0) {
    const recomputed = money(subtotal + feeTotal + tax + Number(data.tip));
    if (!near(recomputed, total)) data.total = recomputed;
  }

  // "2 HOUSE MARGARITA" with quantity 2: the count is already in quantity.
  // Only strip it when it matches, so "7 Layer Dip" (quantity 1) keeps its name.
  if (Array.isArray(data.items)) {
    for (const item of data.items) {
      const m = String(item.name ?? "").match(/^(\d+)\s*[x×]?\s+(.+)$/i);
      if (m && Number(m[1]) === Number(item.quantity) && Number(item.quantity) > 1) item.name = m[2];
    }
  }

  // Merge duplicate item names (same name, possibly split across multiple lines)
  if (Array.isArray(data.items) && data.items.length > 1) {
    const normalize = (s: string) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    const seen: Record<string, { name: string; quantity: number; totalPrice: number }> = {};
    for (const item of data.items) {
      const key = normalize(item.name);
      const qty = Math.max(1, Number(item.quantity) || 1);
      const linePrice = Number(item.price) || 0;
      if (seen[key]) {
        seen[key].quantity += qty;
        seen[key].totalPrice += linePrice;
      } else {
        seen[key] = { name: item.name, quantity: qty, totalPrice: linePrice };
      }
    }
    data.items = Object.values(seen).map(m => ({
      name: m.name,
      quantity: m.quantity,
      price: +m.totalPrice.toFixed(2),
    }));
  }

  // Printed receipts are often all caps; the app shows names in Title Case.
  if (typeof data.restaurantName === "string") data.restaurantName = toTitleCase(data.restaurantName);
  if (Array.isArray(data.items)) {
    for (const item of data.items) {
      if (typeof item.name === "string") item.name = toTitleCase(item.name);
    }
  }

  return data;
}

/**
 * The second read, used when a tab's items don't add up to its subtotal. It
 * copies the receipt line by line and isn't told what the first scan found or
 * how far off it was: a model that knows the gap tends to invent a line to fill it.
 */
export const RECEIPT_REREAD_PROMPT = `Copy this restaurant receipt line by line, from top to bottom, as JSON:
{
  "lines": [
    {"name": "SHORT RIB TACOS", "quantity": 1, "price": 22.00, "under": null},
    {"name": "ADD GUAC", "quantity": 1, "price": 3.00, "under": "SHORT RIB TACOS"}
  ],
  "subtotal": 0.00,
  "tax": 0.00,
  "tip": 0.00,
  "fees": 0.00,
  "feeLabel": null,
  "total": 0.00
}

RULES:
- One entry for every printed line that has its own price between the header and the subtotal. Go slowly; do not skip small, indented or faint lines
- Priced add-ons, modifiers, upcharges and substitutions get their OWN entry, with "under" set to the name of the dish they are printed below. Never add their price to the dish. "under" is null for everything else
- Leave out lines with no price of their own
- Read each digit as printed. Do NOT change any number to make the math work, and do NOT combine repeated lines
- "price" is the amount printed for the whole line, already covering "quantity"
- Discounts and comps are entries with a negative price
- "subtotal", "tax" and "total" exactly as printed, or 0 if not printed
- "tip": the dollar amount of a gratuity or service charge the restaurant actually added, otherwise 0. Ignore lists of suggested tips. Do not put it in lines
- "fees": the dollar amount of bill-wide fees or surcharges, with their printed name in "feeLabel". Do not put them in lines

Return ONLY the JSON object, no additional text.`;

/** Cleans up the second read the same way as the first, so the two can be compared. */
export function normalizeReread(data: any): ReceiptReread {
  const lines: any[] = Array.isArray(data?.lines) ? data.lines : [];
  const addOns = lines
    .filter(l => typeof l?.under === "string" && l.under.trim())
    .map(l => ({ name: String(l.name ?? ""), under: String(l.under) }));
  const { lines: _lines, ...rest } = data ?? {};
  const out = normalizeScanResult({
    ...rest,
    items: lines.map(l => ({ name: String(l?.name ?? "").trim(), quantity: l?.quantity, price: Number(l?.price) || 0 })),
  });
  return {
    items: out.items.map((i: any) => ({ name: i.name, quantity: Math.max(1, Number(i.quantity) || 1), price: money(Number(i.price) || 0) })),
    subtotal: Number(out.subtotal) || 0,
    addOns,
  };
}
