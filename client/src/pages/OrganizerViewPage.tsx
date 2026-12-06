import { useState } from "react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { Receipt, ReceiptItem, Person, Payment } from "@shared/schema";
import { getPersonTotals, getTipPercent } from "@shared/splitMath";
import { useLocation } from "wouter";
import { getDisplayNames } from "@/lib/personDisplay";
import { firstNameOnly, getPeopleWithColors } from "@/lib/receiptSummary";
import ReceiptSummaryItemRow from "@/components/ReceiptSummaryItemRow";
import ReceiptSummaryTabRow from "@/components/ReceiptSummaryTabRow";
import ReceiptSummaryTotalsRows from "@/components/ReceiptSummaryTotalsRows";
import ReceiptPhotoDialog from "@/components/ReceiptPhotoDialog";
import { CheckCircle2, Circle, Eye, Loader2, Pencil } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { venmoProfileUrl } from "@shared/shareLinks";
import { useToast } from "@/hooks/use-toast";
import logoUrl from "@assets/icon-1024_1775014486817.png";
import VenmoPayButton from "@/components/VenmoPayButton";

export default function OrganizerViewPage({ params }: { params: { id: string } }) {
  const receiptId = params?.id || window.location.pathname.split('/')[2];
  const [, setLocation] = useLocation();
  const [selectedTab, setSelectedTab] = useState<string>("all");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [openingPreview, setOpeningPreview] = useState(false);
  const [savingPaidBack, setSavingPaidBack] = useState<Set<string>>(new Set());

  const { data: receipt, isLoading: receiptLoading } = useQuery<Receipt>({
    queryKey: ["/api/receipts", receiptId],
  });

  const { data: items = [] } = useQuery<ReceiptItem[]>({
    queryKey: ["/api/receipts", receiptId, "items"],
  });

  const { data: people = [] } = useQuery<Array<Person & { paidBackAt?: string | null }>>({
    queryKey: ["/api/receipts", receiptId, "people"],
  });

  const { data: payments = [] } = useQuery<Payment[]>({
    queryKey: ["/api/receipts", receiptId, "payments"],
  });

  const { peopleWithColors, getPersonById, getColorForPerson, getInitialsForPerson } = getPeopleWithColors(people);

  if (receiptLoading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <p className="text-muted-foreground">Loading receipt...</p>
      </div>
    );
  }

  if (!receipt) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-4">
        <p className="text-lg font-semibold">Receipt not found</p>
        <Button onClick={() => setLocation("/")} data-testid="button-go-home">Go Home</Button>
      </div>
    );
  }

  const subtotal = parseFloat(receipt.subtotal) || 0;
  const tax = parseFloat(receipt.tax) || 0;
  const tip = parseFloat(receipt.tip) || 0;
  const fees = parseFloat(receipt.fees ?? "0") || 0;
  const feeLabel = receipt.feeLabel ?? null;
  const total = subtotal + fees + tax + tip;
  const tipPercent = getTipPercent(tip, subtotal);

  const personTotals = getPersonTotals(items, { subtotal, tax, tip, fees });

  // Opens the real diner page (the share link) with a preview banner. Makes the
  // share link if there isn't one yet; it isn't sent to anyone until you share it.
  const openDinerPreview = async () => {
    setOpeningPreview(true);
    try {
      const token = receipt.shareToken
        ?? (await apiRequest(`/api/receipts/${receiptId}/generate-share-token`, "POST", {})).shareToken;
      setLocation(`/share/${token}?preview=${encodeURIComponent(receiptId)}`);
    } catch (err: any) {
      toast({ title: "Couldn't open the diner preview", description: err?.message, variant: "destructive" });
      setOpeningPreview(false);
    }
  };

  // Settling up: tick off who has paid the payer back.
  const setPaidBack = async (personId: string, paidBack: boolean) => {
    if (savingPaidBack.has(personId)) return;
    setSavingPaidBack(s => new Set(s).add(personId));
    try {
      await apiRequest(`/api/receipts/${receiptId}/people/${personId}/paid-back`, "PUT", { paidBack });
      await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "people"] });
    } catch (err: any) {
      toast({ title: "Couldn't update", description: err?.message, variant: "destructive" });
    } finally {
      setSavingPaidBack(s => { const n = new Set(s); n.delete(personId); return n; });
    }
  };

  const payer = receipt.paidById ? people.find(p => p.id === receipt.paidById) : null;
  const payerVenmo = payer?.venmoUsername || null;

  const isAllTab = selectedTab === "all";
  const filteredItems = isAllTab
    ? items
    : items.filter(item => (item.assignedTo as string[] || []).includes(selectedTab));

  const myTotals = !isAllTab ? personTotals.get(selectedTab) : null;
  const selectedPerson = !isAllTab ? getPersonById(selectedTab) : null;

  const peopleInTabs = peopleWithColors.filter(p => personTotals.has(p.id));
  const displayNames = getDisplayNames(peopleInTabs);

  // Who owes the payer, and who has settled up.
  const payerIsYou = !!payer && !!user && payer.name.trim().toLowerCase() === user.name.trim().toLowerCase();
  const payerWho = payerIsYou ? "you" : payer ? firstNameOnly(payer.name) : "";
  const owing = payer ? peopleInTabs.filter(p => p.id !== payer.id && (personTotals.get(p.id)?.total ?? 0) > 0) : [];
  const isPaidBack = (id: string) => !!people.find(p => p.id === id)?.paidBackAt;
  const paidBackCount = owing.filter(p => isPaidBack(p.id)).length;

  return (
    <div className="min-h-screen bg-background flex flex-col">
      {/* Header */}
      <header className="p-4 border-b bg-card sticky top-0 z-50">
        {/* Same header diners see: name gets the width; a spacer balances the theme toggle */}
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

      <ReceiptSummaryTabRow
        people={peopleInTabs}
        displayNames={displayNames}
        selectedTab={selectedTab}
        onSelectTab={setSelectedTab}
      />

      <main className="p-4 pb-24 space-y-3">

        {/* All tab: settling up comes first, since it's why you come back to a tab */}
        {isAllTab && owing.length > 0 && (
          <Card data-testid="card-paid-back">
            <CardContent className="p-4 space-y-1">
              <div className="flex items-baseline justify-between gap-2 mb-1">
                <h2 className="font-semibold text-base">Who's paid {payerWho} back</h2>
                <span className="text-xs text-muted-foreground tabular-nums" data-testid="text-paid-back-count">
                  {paidBackCount === owing.length ? "All settled" : `${paidBackCount} of ${owing.length}`}
                </span>
              </div>
              {owing.map(p => {
                const done = isPaidBack(p.id);
                return (
                  <button key={p.id} type="button" onClick={() => setPaidBack(p.id, !done)} disabled={savingPaidBack.has(p.id)}
                    className="w-full flex items-center gap-3 py-2 -mx-2 px-2 rounded-md text-left hover-elevate active-elevate-2 disabled:opacity-60"
                    aria-pressed={done} data-testid={`button-paid-back-${p.id}`}>
                    {done
                      ? <CheckCircle2 className="h-5 w-5 text-primary flex-shrink-0" />
                      : <Circle className="h-5 w-5 text-muted-foreground flex-shrink-0" />}
                    <span className={`flex-1 min-w-0 truncate text-sm font-medium ${done ? "text-muted-foreground" : ""}`}>
                      {displayNames.get(p.id) ?? p.name}
                    </span>
                    <span className={`text-sm tabular-nums ${done ? "text-muted-foreground" : ""}`}>
                      {done ? "Paid" : `$${(personTotals.get(p.id)?.total ?? 0).toFixed(2)}`}
                    </span>
                  </button>
                );
              })}
            </CardContent>
          </Card>
        )}

        {/* Items card — totals appended at bottom for person tabs */}
        <Card>
          <CardHeader className="px-4 pb-2 flex-row items-center justify-between space-y-0 gap-2">
            <h2 className="font-semibold text-base">
              {isAllTab ? "Items" : `${firstNameOnly(selectedPerson?.name ?? "")}'s Items`}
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
                    getInitialsForPerson={getInitialsForPerson}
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

                {/* Admin: settle this person up (diners see a Venmo button here instead) */}
                {owing.some(p => p.id === selectedTab) && (
                  isPaidBack(selectedTab) ? (
                    <div className="flex items-center justify-between gap-2 pt-1" data-testid={`status-paid-back-${selectedTab}`}>
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        <CheckCircle2 className="h-4 w-4 text-primary" /> Paid {payerWho} back
                      </span>
                      <Button variant="ghost" size="sm" className="text-link" disabled={savingPaidBack.has(selectedTab)}
                        onClick={() => setPaidBack(selectedTab, false)} data-testid={`button-undo-paid-back-${selectedTab}`}>
                        Undo
                      </Button>
                    </div>
                  ) : (
                    <Button variant="outline" className="w-full mt-1" disabled={savingPaidBack.has(selectedTab)}
                      onClick={() => setPaidBack(selectedTab, true)} data-testid={`button-mark-paid-back-${selectedTab}`}>
                      <CheckCircle2 className="h-4 w-4 mr-2" /> Mark as paid back
                    </Button>
                  )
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
              {payments.map(payment => {
                const payerPerson = getPersonById(payment.personId);
                if (!payerPerson) return null;
                const fullPerson = people.find(p => p.id === payment.personId);
                return (
                  <div
                    key={payment.id}
                    className="flex items-center gap-2 pt-2 border-t"
                    data-testid={`payment-info-${payment.id}`}
                  >
                    <div
                      className="w-7 h-7 rounded-full text-white text-xs font-semibold flex items-center justify-center shrink-0"
                      style={{ backgroundColor: getColorForPerson(payment.personId) }}
                    >
                      {getInitialsForPerson(payment.personId)}
                    </div>
                    <span className="text-sm font-medium" data-testid={`text-payer-name-${payment.id}`}>
                      {firstNameOnly(payerPerson.name)} paid
                    </span>
                    {fullPerson?.venmoUsername && (
                      <button
                        className="text-sm text-muted-foreground hover:text-primary transition-colors"
                        onClick={() => {
                          window.location.href = venmoProfileUrl(fullPerson.venmoUsername || "");
                        }}
                        data-testid={`button-venmo-${payment.id}`}
                      >
                        @{fullPerson.venmoUsername}
                      </button>
                    )}
                    <span className="ml-auto text-sm font-semibold" data-testid={`text-payment-amount-${payment.id}`}>
                      ${parseFloat(payment.amount).toFixed(2)}
                    </span>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}
      </main>

      {/* Admin only: back to editing, as the page's main action */}
      <div className="fixed bottom-0 left-0 right-0 p-4 bg-background border-t flex gap-2">
        <Button variant="outline" className="h-12" onClick={openDinerPreview} disabled={openingPreview} data-testid="button-preview-diner-view">
          {openingPreview ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Eye className="h-4 w-4 mr-2" /> Diner view</>}
        </Button>
        <Button className="flex-1 h-12" onClick={() => setLocation(`/receipt/${receiptId}`)} data-testid="button-back">
          <Pencil className="h-4 w-4 mr-2" /> Edit tab
        </Button>
      </div>
    </div>
  );
}
