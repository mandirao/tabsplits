import { test } from "node:test";
import assert from "node:assert/strict";
import { toTitleCase } from "./itemName";

test("all-caps receipt names become Title Case", () => {
  assert.equal(toTitleCase("RIPTIDE"), "Riptide");
  assert.equal(toTitleCase("SNACK PLATE"), "Snack Plate");
  assert.equal(toTitleCase("snack plate"), "Snack Plate");
  assert.equal(toTitleCase("Snack Plate"), "Snack Plate");
});

test("joining words stay lowercase, except first", () => {
  assert.equal(toTitleCase("FISH AND CHIPS"), "Fish and Chips");
  assert.equal(toTitleCase("BURGER W/ FRIES"), "Burger w/ Fries");
  assert.equal(toTitleCase("THE WORKS"), "The Works");
});

test("menu abbreviations, sizes and punctuation", () => {
  assert.equal(toTitleCase("HAZY IPA"), "Hazy IPA");
  assert.equal(toTitleCase("BBQ WINGS"), "BBQ Wings");
  assert.equal(toTitleCase("12OZ DRAFT"), "12oz Draft");
  assert.equal(toTitleCase("CHEF'S SPECIAL (SPICY)"), "Chef's Special (Spicy)");
  assert.equal(toTitleCase("BANH-MI"), "Banh-Mi");
  assert.equal(toTitleCase("  CAFÉ   AU LAIT "), "Café au Lait");
});

test("deliberate mixed case is kept", () => {
  assert.equal(toTitleCase("McRib"), "McRib");
  assert.equal(toTitleCase("Hazy IPA"), "Hazy IPA");
});
