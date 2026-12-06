/**
 * What the scan read off the receipt itself: the gratuity the restaurant
 * already charged and the printed grand total. The receipt row's tip/total
 * get overwritten once the organizer picks a tip, so these are kept
 * separately (per browser session) to check the finished tab against.
 */
export interface ScanFacts {
  receiptTip: number;
  printedTotal: number;
}

const key = (receiptId: string) => `scan_facts_${receiptId}`;

export function loadScanFacts(receiptId: string | null | undefined): ScanFacts | null {
  if (!receiptId) return null;
  try {
    const raw = sessionStorage.getItem(key(receiptId));
    return raw ? (JSON.parse(raw) as ScanFacts) : null;
  } catch {
    return null;
  }
}

export function saveScanFacts(receiptId: string, facts: ScanFacts): void {
  try {
    sessionStorage.setItem(key(receiptId), JSON.stringify(facts));
  } catch {
    /* storage full or disabled: the checks just won't have receipt facts */
  }
}
