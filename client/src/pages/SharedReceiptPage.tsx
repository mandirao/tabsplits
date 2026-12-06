import { useState } from "react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { ReceiptItem } from "@shared/schema";
import { getPersonTotals, getTipPercent } from "@shared/splitMath";
import { ChevronRight, ArrowRight, AlertTriangle, ArrowLeft, Eye } from "lucide-react";
import { useLocation } from "wouter";
import { venmoProfileUrl } from "@shared/shareLinks";
import logoUrl from "@assets/icon-1024_1775014486817.png";
import { getDisplayNames } from "@/lib/personDisplay";
import { firstNameOnly, getPeopleWithColors } from "@/lib/receiptSummary";
import { getInitials } from "@/lib/categories";
import ReceiptSummaryItemRow from "@/components/ReceiptSummaryItemRow";
import ReceiptSummaryTabRow from "@/components/ReceiptSummaryTabRow";
import ReceiptSummaryTotalsRows from "@/components/ReceiptSummaryTotalsRows";
import ReceiptPhotoDialog from "@/components/ReceiptPhotoDialog";
import VenmoPayButton from "@/components/VenmoPayButton";

interface RedactedPerson {
  id: string;
  name: string;
}

interface RedactedReceipt {
  id: string;
  restaurantName: string;
  date: string;
  subtotal: string;
  tax: string;
  tip: string;
  total: string;
  fees?: string;
  feeLabel?: string | null;
  imageUrl: string | null;
  paidById: string | null;
  paidByName: string | null;
  paidByVenmo: string | null;
}

interface SharedReceiptPayload {
  receipt: RedactedReceipt;
  items: ReceiptItem[];
  people: RedactedPerson[];
  status?: { itemsMatchSubtotal: boolean; allItemsAssigned: boolean };
}

/**
 * The organizer can open their own share link with ?preview=<receiptId> to see
 * exactly what diners see; a banner marks it as a preview and links back.
 */
export default function SharedReceiptPage({ params }: { params: { token: string } }) {
  const previewOf = new URLSearchParams(window.location.search).get("preview");
  if (!previewOf) return <SharedReceiptView params={params} />;
  return (
    <>
      <DinerPreviewBanner receiptId={previewOf} />
      <SharedReceiptView params={params} />
    </>
  );
}

function DinerPreviewBanner({ receiptId }: { receiptId: string }) {
  const [, setLocation] = useLocation();
  return (
    <div className="flex items-center gap-2 px-4 py-2 text-xs bg-primary/15 border-b" data-testid="banner-diner-preview">
      <Eye className="h-3.5 w-3.5 flex-shrink-0" />
      <span className="flex-1 min-w-0">Preview: this is what your diners see</span>
      <button type="button" onClick={() => setLocation(`/receipt/${encodeURIComponent(receiptId)}/summary`)}
        className="flex items-center gap-1 font-medium text-link flex-shrink-0" data-testid="button-exit-diner-preview">
        <ArrowLeft className="h-3 w-3" /> Back
      </button>
    </div>
  );
}

function SharedReceiptView({ params }: { params: { token: string } }) {
  const shareToken = params?.token || window.location.pathname.split('/').pop();

  const [isVerified, setIsVerified] = useState(false);
  const [verifiedPersonId, setVerifiedPersonId] = useState<string | null>(null);
  const [selectedTab, setSelectedTab] = useState<string>("all");

  // Always fetch — name selection is just a UX gate, not a security gate
  const { data, isLoading, error } = useQuery<SharedReceiptPayload>({
    queryKey: [`/api/share/${shareToken}`],
  });

  const receipt = data?.receipt;
  const items = data?.items || [];
  const allPeople = data?.people || [];

  const { peopleWithColors, getPersonById, getColorForPerson } = getPeopleWithColors(allPeople);
  const displayNames = getDisplayNames(peopleWithColors);

  // A personal link (?p=<personId>, from "text each person") opens straight to
  // that person's total. Unknown ids fall back to the name picker.
  const linkedPersonId = new URLSearchParams(window.location.search).get("p");
  const [linkApplied, setLinkApplied] = useState(false);
  if (!linkApplied && linkedPersonId && allPeople.some(p => p.id === linkedPersonId)) {
    setLinkApplied(true);
    setVerifiedPersonId(linkedPersonId);
    setSelectedTab(linkedPersonId);
    setIsVerified(true);
  }

  // ── Name picker ──────────────────────────────────────────────────────────────
  if (!isVerified) {
    const loading = isLoading || !data;
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <div className="w-full max-w-sm space-y-6">
          <div className="text-center space-y-3">
            <div className="flex items-center justify-center gap-1.5">
              <img src={logoUrl} alt="Tab Splits" className="h-5 w-5 rounded-md" />
              <span className="text-sm font-semibold tracking-wide text-primary">Tab Splits</span>
            </div>
            <div className="space-y-0.5">
              <h1 className="text-2xl font-bold">
                {receipt?.restaurantName || (loading ? "Loading…" : "Shared Tab")}
              </h1>
              <p className="text-sm text-muted-foreground">Who are you?</p>
            </div>
          </div>

          {loading ? (
            <div className="space-y-2">
              {[1, 2, 3].map(i => (
                <div key={i} className="h-14 rounded-lg bg-muted animate-pulse" />
              ))}
            </div>
          ) : error ? (
            <p className="text-center text-sm text-destructive">
              This link may be invalid or expired.
            </p>
          ) : (
            <>
              <div className="space-y-2">
                {peopleWithColors.map(person => (
                  <button
                    key={person.id}
                    className="w-full flex items-center justify-between p-4 rounded-lg border hover-elevate active-elevate-2 text-left"
                    onClick={() => {
                      setVerifiedPersonId(person.id);
                      setSelectedTab(person.id);
                      setIsVerified(true);
                    }}
                    data-testid={`button-select-self-${person.id}`}
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className="w-9 h-9 rounded-full flex items-center justify-center text-white text-sm font-semibold shrink-0"
                        style={{ backgroundColor: person.color }}
                      >
                        {getInitials(person.name)}
                      </div>
                      <span className="font-medium">{person.name}</span>
                    </div>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </button>
                ))}
              </div>

              <button
                className="w-full text-sm text-muted-foreground hover:text-foreground transition-colors py-2"
                onClick={() => {
                  setVerifiedPersonId(null);
                  setSelectedTab("all");
                  setIsVerified(true);
                }}
                data-testid="button-browse-all"
              >
                Just browsing →
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  // ── Loading / error (post-verification) ─────────────────────────────────────
  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <p className="text-muted-foreground">Loading receipt…</p>
      </div>
    );
  }

  if (error || !receipt) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-4">
        <p className="text-lg font-semibold">Receipt not found</p>
        <p className="text-sm text-muted-foreground">
          This share link may have expired or is invalid.
        </p>
      </div>
    );
  }

  // ── Calculations ─────────────────────────────────────────────────────────────
  const subtotal = parseFloat(receipt.subtotal) || 0;
  const tax = parseFloat(receipt.tax) || 0;
  const tip = parseFloat(receipt.tip) || 0;
  const fees = parseFloat(receipt.fees ?? "0") || 0;
  const feeLabel = receipt.feeLabel ?? null;
  const total = subtotal + fees + tax + tip;
  const tipPercent = getTipPercent(tip, subtotal);

  const personTotals = getPersonTotals(items, { subtotal, tax, tip, fees });

  // ── Tab filtering ─────────────────────────────────────────────────────────────
  const isAllTab = selectedTab === "all";
  const filteredItems = isAllTab
    ? items
    : items.filter(item => (item.assignedTo as string[] || []).includes(selectedTab));

  const myTotals = !isAllTab ? personTotals.get(selectedTab) : null;

  // Only show tabs for people who have at least one item assigned
  const peopleInTabs = peopleWithColors.filter(p => personTotals.has(p.id));

  // Payer from receipt data
  const payer = receipt.paidById ? getPersonById(receipt.paidById) : null;

  // ── Main view ─────────────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="p-4 border-b bg-card sticky top-0 z-50">
        <div className="flex items-center justify-between gap-2">
          <div className="w-9 shrink-0" />
          <div className="text-center flex-1 min-w-0">
            <h1 className="text-xl font-bold leading-tight line-clamp-2 break-words">{receipt.restaurantName || "Receipt"}</h1>
            <div className="flex items-center justify-center gap-1 mt-0.5">
              <img src={logoUrl} alt="Tab Splits" className="h-4 w-4 rounded-md" />
              <span className="text-xs font-semibold tracking-wide text-primary">Tab Splits</span>
            </div>
          </div>
          <div className="shrink-0">
            <ThemeToggle />
          </div>
        </div>
      </header>

      {data?.status && (!data.status.itemsMatchSubtotal || !data.status.allItemsAssigned) && (
        <div
          className="mx-4 mt-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
          data-testid="banner-bill-in-progress"
        >
          <AlertTriangle className="h-4 w-4 flex-shrink-0" />
          <span>
            {!data.status.itemsMatchSubtotal
              ? "The items on this tab don't add up exactly to the receipt subtotal, so individual amounts may not add up to the bill total."
              : "Some items haven't been assigned yet, so amounts may change."}
          </span>
        </div>
      )}

      <ReceiptSummaryTabRow
        people={peopleInTabs}
        displayNames={displayNames}
        selectedTab={selectedTab}
        onSelectTab={setSelectedTab}
      />

      <main className="p-4 pb-24 space-y-3">

        {/* Items card — totals appended at bottom for person tabs */}
        <Card>
          <CardHeader className="px-4 pb-2 flex-row items-center justify-between space-y-0 gap-2">
            <h2 className="font-semibold text-base">
              {isAllTab ? "Items" : `${firstNameOnly(getPersonById(selectedTab)?.name ?? "")}'s Items`}
            </h2>
            <ReceiptPhotoDialog imageUrl={receipt.imageUrl} />
          </CardHeader>
          <CardContent className="p-0">
            <div className="px-4">
              {filteredItems.length === 0 ? (
                <p className="text-sm text-muted-foreground py-3">No items assigned.</p>
              ) : (
                filteredItems.map(item => (
                  <ReceiptSummaryItemRow
                    key={item.id}
                    item={item}
                    isAllTab={isAllTab}
                    selectedTab={selectedTab}
                    getColorForPerson={getColorForPerson}
                    getInitialsForPerson={(id) => getInitials(getPersonById(id)?.name || "")}
                  />
                ))
              )}
            </div>

            {/* Person-tab totals — connected at the bottom of the items card */}
            {!isAllTab && myTotals && (
              <div className="border-t mx-0 px-4 pt-3 pb-4 space-y-2 mt-1">
                <ReceiptSummaryTotalsRows
                  subtotal={myTotals.subtotal}
                  fees={myTotals.fees}
                  feeLabel={feeLabel}
                  tax={myTotals.tax}
                  tip={myTotals.tip}
                  tipPercent={tipPercent}
                  total={myTotals.total}
                  totalTestId={`text-person-total-${selectedTab}`}
                />

                {receipt.paidByVenmo &&
                 verifiedPersonId === selectedTab &&
                 receipt.paidById !== selectedTab && (
                  <VenmoPayButton
                    venmoUsername={receipt.paidByVenmo}
                    amount={myTotals.total}
                    restaurantName={receipt.restaurantName ?? ""}
                    testId={`button-pay-venmo-${selectedTab}`}
                  />
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* All tab: Receipt total + who paid — one unified card */}
        {isAllTab && (
          <Card>
            <CardContent className="p-4 space-y-2">
              <ReceiptSummaryTotalsRows
                subtotal={subtotal}
                fees={fees}
                feeLabel={feeLabel}
                tax={tax}
                tip={tip}
                tipPercent={tipPercent}
                total={total}
                totalTestId="text-receipt-total"
                subtotalTestId="text-receipt-subtotal"
                taxTestId="text-receipt-tax"
                tipTestId="text-receipt-tip"
              />

              {/* Who paid — slim inline row */}
              {payer && (
                <div className="flex items-center gap-2 pt-2 border-t">
                  <div
                    className="w-7 h-7 rounded-full text-white text-xs font-semibold flex items-center justify-center shrink-0"
                    style={{ backgroundColor: getColorForPerson(payer.id) }}
                  >
                    {getInitials(payer.name)}
                  </div>
                  <span className="text-sm font-medium">{firstNameOnly(payer.name)} paid</span>
                  {receipt.paidByVenmo && (
                    <button
                      className="text-sm text-muted-foreground hover:text-primary transition-colors"
                      onClick={() => {
                        window.location.href = venmoProfileUrl(receipt.paidByVenmo || "");
                      }}
                      data-testid="button-venmo-payer"
                    >
                      @{receipt.paidByVenmo}
                    </button>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </main>

      {/* Signup CTA footer */}
      <div className="border-t bg-card px-6 py-8 text-center space-y-3">
        <div className="flex items-center justify-center gap-1.5 mb-1">
          <img src={logoUrl} alt="Tab Splits" className="h-5 w-5 rounded-md" />
          <span className="text-sm font-semibold tracking-wide text-primary">Tab Splits</span>
        </div>
        <p className="text-sm font-medium text-foreground">Split your own tabs for free</p>
        <p className="text-xs text-muted-foreground">
          Scan receipts, assign items, and settle up — all in seconds.
        </p>
        <a href="/login" className="block" data-testid="link-signup-cta">
          <Button variant="outline" className="w-full gap-2">
            Get started
            <ArrowRight className="h-4 w-4" />
          </Button>
        </a>
      </div>
    </div>
  );
}
