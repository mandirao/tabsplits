import { test } from "node:test";
import assert from "node:assert/strict";
import { groupMessage, personalMessage, personalShareUrl, smsHref, venmoPayUrl, venmoProfileUrl } from "./shareLinks";

test("Venmo links are web links that carry the amount", () => {
  assert.equal(venmoPayUrl("@mandi", 42.183, "Riptide"), "https://venmo.com/mandi?txn=pay&amount=42.18&note=Riptide");
  assert.equal(venmoPayUrl("mandi"), "https://venmo.com/mandi?txn=pay");
  assert.equal(venmoProfileUrl("@mandi"), "https://venmo.com/u/mandi");
});

test("a personal link adds the person to the share link", () => {
  assert.equal(personalShareUrl("https://x.test/share/abc", "p1"), "https://x.test/share/abc?p=p1");
  assert.equal(personalShareUrl("https://x.test/share/abc?a=1", "p1"), "https://x.test/share/abc?a=1&p=p1");
});

test("SMS: one number, or a new group text", () => {
  assert.equal(smsHref(["(555) 123-4567"], "hi there", false), "sms:5551234567?body=hi%20there");
  assert.equal(smsHref(["+15551234567", "555 000 1111"], "hi", false), "sms:+15551234567,5550001111?body=hi");
  assert.equal(smsHref(["+15551234567", "5550001111"], "hi", true), "sms://open?addresses=+15551234567,5550001111&body=hi");
  assert.equal(smsHref(["5551234567"], "hi", true), "sms:5551234567&body=hi");
});

test("group message lists each share, then the tab link with Venmo", () => {
  const msg = groupMessage({
    restaurantName: "Riptide", url: "https://x.test/s",
    shares: [{ name: "Sam", amount: 42.18 }, { name: "Jo", amount: 38 }],
    payer: { name: "Mandi O", venmo: "mandi" },
  });
  assert.equal(msg, "Riptide: here's what everyone owes\nSam $42.18\nJo $38.00\n\nView the itemized tab and Venmo Mandi: https://x.test/s");
  const noVenmo = groupMessage({ restaurantName: null, url: "u", shares: [{ name: "Sam", amount: 5 }], payer: { name: "Mandi" } });
  assert.equal(noVenmo, "Our tab: here's what everyone owes\nSam $5.00\n\nView the itemized tab: u");
});

test("personal message: the bill, their total, their link", () => {
  assert.equal(
    personalMessage({ restaurantName: "Riptide", amount: 42.18, url: "https://x.test/s?p=1" }),
    "Check out our bill at Riptide! You owe $42.18. https://x.test/s?p=1",
  );
  assert.equal(personalMessage({ restaurantName: "", amount: 5, url: "u" }), "Check out our bill at the restaurant! You owe $5.00. u");
});
