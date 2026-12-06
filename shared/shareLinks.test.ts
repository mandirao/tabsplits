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

test("group message lists each share, who to pay, and the link", () => {
  const msg = groupMessage({
    restaurantName: "Riptide", url: "https://x.test/s",
    shares: [{ name: "Sam", amount: 42.18 }, { name: "Jo", amount: 38 }],
    payer: { name: "Mandi O", venmo: "mandi" },
  });
  assert.equal(msg, "Riptide: here's what everyone owes\nSam $42.18\nJo $38.00\n\nMandi paid. Venmo: @mandi\nTap your name for your items: https://x.test/s");
});

test("personal message has the amount and a Venmo link with it", () => {
  const msg = personalMessage({ name: "Sam Lee", restaurantName: "Riptide", amount: 42.18, payer: { name: "Mandi", venmo: "mandi" }, url: "https://x.test/s?p=1" });
  assert.match(msg, /^Hi Sam! Your share for Riptide is \$42\.18\./);
  assert.match(msg, /Pay Mandi on Venmo: https:\/\/venmo\.com\/mandi\?txn=pay&amount=42\.18&note=Riptide/);
  assert.match(msg, /Your items: https:\/\/x\.test\/s\?p=1$/);
  const noVenmo = personalMessage({ name: "Sam", restaurantName: null, amount: 5, payer: { name: "Mandi" }, url: "u" });
  assert.equal(noVenmo, "Hi Sam! Your share for dinner is $5.00.\nMandi paid, so pay them back when you can.\nYour items: u");
});
