/**
 * Links and message text for sharing a tab: Venmo, SMS (one person or a new
 * group text), and the words that go in them. Pure so they can be tested.
 */

const money = (n: number) => `$${n.toFixed(2)}`;
const first = (name: string) => name.trim().split(/\s+/)[0] || name;

/**
 * Venmo's web link: opens the Venmo app when it's installed (it's a universal
 * link) and venmo.com otherwise, unlike venmo://, which does nothing on a
 * laptop or a phone without the app.
 */
export function venmoPayUrl(username: string, amount?: number, note?: string): string {
  const user = encodeURIComponent(username.replace(/^@/, "").trim());
  const params = new URLSearchParams({ txn: "pay" });
  if (amount != null && amount > 0) params.set("amount", amount.toFixed(2));
  if (note) params.set("note", note);
  return `https://venmo.com/${user}?${params.toString()}`;
}

export function venmoProfileUrl(username: string): string {
  return `https://venmo.com/u/${encodeURIComponent(username.replace(/^@/, "").trim())}`;
}

/** A diner's own link: opens straight to their total, skipping "Who are you?". */
export function personalShareUrl(shareUrl: string, personId: string): string {
  return `${shareUrl}${shareUrl.includes("?") ? "&" : "?"}p=${encodeURIComponent(personId)}`;
}

/**
 * Opens Messages with the body filled in. Several numbers start a new group
 * text (iOS needs its own "open?addresses=" form for that).
 */
export function smsHref(numbers: string[], body: string, isIOS: boolean): string {
  const clean = numbers.map(n => n.replace(/[^\d+]/g, "")).filter(Boolean);
  const text = encodeURIComponent(body);
  if (clean.length > 1 && isIOS) return `sms://open?addresses=${clean.join(",")}&body=${text}`;
  return `sms:${clean.join(",")}${isIOS ? "&" : "?"}body=${text}`;
}

export interface SharePayer { name: string; venmo?: string | null }

/** One message for everyone: each person's share, who to pay back, and the link. */
export function groupMessage(opts: {
  restaurantName: string | null | undefined;
  shares: Array<{ name: string; amount: number }>;
  payer: SharePayer | null;
  url: string;
}): string {
  const place = opts.restaurantName?.trim() || "dinner";
  const lines = opts.shares.map(s => `${s.name} ${money(s.amount)}`);
  const parts = [`${place}: here's what everyone owes`, ...lines];
  if (opts.payer) {
    parts.push("", opts.payer.venmo
      ? `${first(opts.payer.name)} paid. Venmo: @${opts.payer.venmo.replace(/^@/, "")}`
      : `${first(opts.payer.name)} paid.`);
  }
  parts.push(`Tap your name for your items: ${opts.url}`);
  return parts.join("\n");
}

/** One person's message: their amount, a one-tap way to pay, and their own link. */
export function personalMessage(opts: {
  name: string;
  restaurantName: string | null | undefined;
  amount: number;
  payer: SharePayer | null;
  url: string;
}): string {
  const place = opts.restaurantName?.trim() || "dinner";
  const parts = [`Hi ${first(opts.name)}! Your share for ${place} is ${money(opts.amount)}.`];
  if (opts.payer?.venmo) {
    parts.push(`Pay ${first(opts.payer.name)} on Venmo: ${venmoPayUrl(opts.payer.venmo, opts.amount, place)}`);
  } else if (opts.payer) {
    parts.push(`${first(opts.payer.name)} paid, so pay them back when you can.`);
  }
  parts.push(`Your items: ${opts.url}`);
  return parts.join("\n");
}
