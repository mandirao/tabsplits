/**
 * The receipt-scan prompt and the cleanup applied to the vision model's
 * answer. Kept out of the route so the cleanup can be unit-tested and the
 * prompt can be run against real receipts outside the server.
 */

export const RECEIPT_SCAN_PROMPT = `Analyze this restaurant receipt image and extract ALL information in JSON format:
{
  "restaurantName": "name of restaurant",
  "items": [
    {"name": "item name", "quantity": 1, "price": 12.99}
  ],
  "subtotal": 0.00,
  "tax": 0.00,
  "tip": 0.00,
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

FEES ARE NOT TIPS:
- Fees and surcharges such as "District Improvement Fee (2.00%)", "Kitchen Appreciation Fee", "Health & Wellness Surcharge", "Living Wage Fee" or "Credit Card Fee" are NOT gratuity, even when they show a percentage. Never put their amount in "tip". If they are listed above the subtotal, keep them in the items array as their own line

ITEMS LIST:
- Skip ONLY: order numbers, dates, phone numbers, addresses, headers/footers, tax lines, and any gratuity/tip/service charge lines (those go in "tip")
- Do NOT skip modifiers, add-ons, or substitutions that have a price
- If the same item name appears on multiple lines (e.g. "2x Lychee Martini" and "1x Lychee Martini"), COMBINE them into a single entry with the total quantity and the combined total price

MATH VERIFICATION:
- sum of item.price (each already a line total) should equal subtotal (before tax/tip)
- subtotal + tax + tip should equal total

Return ONLY the JSON object, no additional text.`;

/** Cleans up the model's JSON: moves gratuity lines into tip, merges duplicate items. */
export function normalizeScanResult(data: any): any {
  const GRATUITY_PATTERN = /auto.?grat|gratuity|\bgrat\b|service.?charge|svc.?chg|large.?party|mandatory.?grat|suggested.?grat|included.?tip|auto.?tip/i;
  if (Array.isArray(data.items)) {
    const gratItems: any[] = [];
    const cleanItems: any[] = [];
    for (const item of data.items) {
      if (GRATUITY_PATTERN.test(String(item.name ?? ""))) {
        gratItems.push(item);
      } else {
        cleanItems.push(item);
      }
    }
    if (gratItems.length > 0) {
      const sumPrices = (list: any[]) => list.reduce((sum: number, it: any) => sum + (Number(it.price) || 0), 0);
      const gratTotal = sumPrices(gratItems);
      data.items = cleanItems;
      // Only take the gratuity out of the subtotal if the subtotal included it.
      // Most receipts print the gratuity *after* the subtotal ("Subtotal
      // 198.90 / 22% Auto-Gratuity 42.90"); subtracting there left a $156
      // subtotal and a tab ~$43 short.
      const subtotal = Number(data.subtotal ?? 0);
      const includedGrat = Math.abs(subtotal - sumPrices(data.items) - gratTotal) < 0.05;
      if (includedGrat) data.subtotal = Math.max(0, +(subtotal - gratTotal).toFixed(2));
      const currentTip = Number(data.tip ?? 0);
      if (currentTip < gratTotal - 0.01) data.tip = currentTip + gratTotal;
      const recomputed = +(Number(data.subtotal) + Number(data.tax ?? 0) + Number(data.tip)).toFixed(2);
      if (Math.abs(recomputed - Number(data.total ?? 0)) >= 0.05) data.total = recomputed;
    }
  }

  {
    const s = Number(data.subtotal ?? 0);
    const x = Number(data.tax ?? 0);
    const t = Number(data.tip ?? 0);
    const tot = Number(data.total ?? 0);
    if (t > 0 && Math.abs((s + x) - tot) < 0.05) {
      data.subtotal = +(s - t).toFixed(2);
    }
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

  return data;
}
