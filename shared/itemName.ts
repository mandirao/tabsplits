/**
 * Receipt printers shout ("RIPTIDE", "SNACK PLATE"); the app shows item names
 * in Title Case so the receipt's casing doesn't fight the app's hierarchy.
 *
 * Applied to scanned names only: a name someone types is kept as typed.
 */

// Menu abbreviations that read wrong in Title Case ("Ipa", "Bbq").
const KEEP_UPPER = new Set([
  "IPA", "DIPA", "NEIPA", "APA", "ESB", "BBQ", "BLT", "PBJ", "PB&J", "NY", "NYC", "LA", "SF",
  "OJ", "GF", "DF", "VG", "XL", "XXL", "TV", "USA", "BOGO", "NA", "CBD", "ABV", "IPL",
]);

// Joining words stay lowercase unless they start the name.
const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "au", "by", "de", "for", "in", "n", "of", "on", "or", "the", "to", "w", "w/", "with"]);

const hasLower = (s: string) => /\p{Ll}/u.test(s);
const hasUpper = (s: string) => /\p{Lu}/u.test(s);

/** Upper-cases the first letter (skipping leading punctuation like "(") and lower-cases the rest. */
function capitalize(word: string): string {
  const lower = word.toLocaleLowerCase();
  const i = lower.search(/\p{L}/u);
  return i === -1 ? lower : lower.slice(0, i) + lower[i].toLocaleUpperCase() + lower.slice(i + 1);
}

function caseWord(word: string, isFirst: boolean): string {
  const bare = word.replace(/^[^\p{L}\d]+|[^\p{L}\d&]+$/gu, "");
  if (!bare) return word;
  // Already deliberately mixed ("McRib", "iced Latte" aside): leave it alone.
  if (hasUpper(bare.slice(1)) && hasLower(bare)) return word;
  if (KEEP_UPPER.has(bare.toUpperCase()) && !hasLower(bare)) return word.toUpperCase();
  // Sizes and counts: "12OZ" → "12oz", "2PC" → "2pc".
  if (/^\d/.test(bare)) return word.toLocaleLowerCase();
  if (!isFirst && SMALL_WORDS.has(bare.toLowerCase())) return word.toLocaleLowerCase();
  // Hyphenated words get each part capitalized: "BAN-MI" → "Ban-Mi".
  return word.split("-").map(capitalize).join("-");
}

export function toTitleCase(name: string): string {
  const words = name.trim().replace(/\s+/g, " ").split(" ");
  return words.map((w, i) => caseWord(w, i === 0)).join(" ");
}
