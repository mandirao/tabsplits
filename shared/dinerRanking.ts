/**
 * Orders saved diners by how likely they are to be on the next tab: each past
 * tab counts for 1, halving every 30 days, so someone who came to five dinners
 * this autumn outranks a one-off guest from last week, and both outrank people
 * who have never been on a tab. Ties fall back to the latest tab, then name.
 */
export const TAB_HALF_LIFE_DAYS = 30;

export interface TabHistory {
  tabCount: number;
  lastTabAt: string | null;
  score: number;
}

export function scoreTabs(tabDates: Date[], now: Date): TabHistory {
  let score = 0;
  let last: Date | null = null;
  for (const d of tabDates) {
    const ageDays = Math.max(0, (now.getTime() - d.getTime()) / 86_400_000);
    score += Math.pow(0.5, ageDays / TAB_HALF_LIFE_DAYS);
    if (!last || d > last) last = d;
  }
  return { tabCount: tabDates.length, lastTabAt: last ? last.toISOString() : null, score };
}

export function rankDiners<P extends { id: string; name: string }>(
  people: P[],
  tabs: Array<{ personId: string; date: Date }>,
  now: Date = new Date(),
): Array<P & TabHistory> {
  const datesByPerson = new Map<string, Date[]>();
  for (const t of tabs) {
    const list = datesByPerson.get(t.personId);
    if (list) list.push(t.date); else datesByPerson.set(t.personId, [t.date]);
  }
  return people
    .map(p => ({ ...p, ...scoreTabs(datesByPerson.get(p.id) ?? [], now) }))
    .sort((a, b) =>
      b.score - a.score
      || (b.lastTabAt ?? "").localeCompare(a.lastTabAt ?? "")
      || a.name.localeCompare(b.name));
}
