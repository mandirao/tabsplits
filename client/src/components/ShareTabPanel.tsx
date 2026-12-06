import { useEffect, useState } from "react";
import QRCodeLib from "qrcode";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { getInitials } from "@/lib/categories";
import { Check, Copy, Loader2, MessageSquare, Plus, QrCode, Share2, X } from "lucide-react";
import type { Person } from "@shared/schema";
import { groupMessage, personalMessage, personalShareUrl, smsHref, type SharePayer } from "@shared/shareLinks";

const isIOS = () =>
  typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/**
 * Sharing a tab, used by the wizard's last step and the receipt page's Share
 * sheet so the two can't drift apart. Leads with one message for the whole
 * table (a new group text, or the share sheet for an existing chat), then a
 * personal text per diner with their amount and their own link.
 */
export default function ShareTabPanel({
  receiptId, shareToken, generating, error, onRetry, restaurantName, people, totals, payer, selfPersonId, topSlot,
}: {
  receiptId: string;
  shareToken: string | null;
  generating: boolean;
  error?: string | null;
  onRetry: () => void;
  restaurantName: string | null | undefined;
  people: Array<Person & { color: string }>;
  /** Each diner's total, from getPersonTotals. */
  totals: Map<string, { total: number }>;
  payer: (SharePayer & { id: string }) | null;
  /** The signed-in organizer: never texted, and left out of "everyone". */
  selfPersonId: string | null;
  /** Shown above the share options (the wizard puts "Paid by" here). */
  topSlot?: React.ReactNode;
}) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [phoneFor, setPhoneFor] = useState<string | null>(null);
  const [phoneInput, setPhoneInput] = useState("");
  const [savingPhone, setSavingPhone] = useState(false);

  const shareUrl = shareToken ? `${window.location.origin}/share/${shareToken}` : "";
  useEffect(() => {
    if (!shareUrl) return;
    QRCodeLib.toDataURL(shareUrl, { width: 192 }).then(setQrDataUrl).catch(() => setQrDataUrl(""));
  }, [shareUrl]);

  const amountFor = (id: string) => totals.get(id)?.total ?? 0;
  // Who owes: everyone but the payer, with something to pay.
  const owing = people.filter(p => p.id !== payer?.id && amountFor(p.id) > 0);
  // Who gets texted: everyone at the table but you.
  const others = people.filter(p => p.id !== selfPersonId);
  const withPhone = others.filter(p => p.phone);
  const withoutPhone = others.filter(p => !p.phone);
  // Personal texts go to those who owe, never to you.
  const personalRecipients = owing.filter(p => p.id !== selfPersonId);

  const tableMessage = () => groupMessage({
    restaurantName,
    shares: owing.map(p => ({ name: firstName(p.name), amount: amountFor(p.id) })),
    payer,
    url: shareUrl,
  });

  const textEveryone = () => {
    window.location.href = smsHref(withPhone.map(p => p.phone!), tableMessage(), isIOS());
  };

  const shareElsewhere = async () => {
    const text = tableMessage();
    if (navigator.share) {
      try { await navigator.share({ text }); } catch { /* cancelled */ }
      return;
    }
    await navigator.clipboard.writeText(text);
    toast({ title: "Message copied", description: "Paste it into your group chat." });
  };

  const textPerson = (person: { id: string; name: string }, phone: string) => {
    const msg = personalMessage({
      name: person.name, restaurantName, amount: amountFor(person.id), payer,
      url: personalShareUrl(shareUrl, person.id),
    });
    window.location.href = smsHref([phone], msg, isIOS());
  };

  const savePhoneAndText = async (person: { id: string; name: string }) => {
    const phone = phoneInput.trim();
    if (!phone) return;
    setSavingPhone(true);
    try {
      await apiRequest(`/api/people/${person.id}`, "PATCH", { phone });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "people"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/people"] }),
      ]);
      setPhoneFor(null);
      setPhoneInput("");
      textPerson(person, phone);
    } catch (err: any) {
      toast({ title: "Couldn't save the phone number", description: err?.message, variant: "destructive" });
    } finally {
      setSavingPhone(false);
    }
  };

  const copyLink = async () => {
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (generating) {
    return (
      <div className="flex flex-col items-center justify-center py-12 gap-3">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        <p className="text-sm text-muted-foreground">Getting your share link…</p>
      </div>
    );
  }
  if (!shareToken) {
    return (
      <div className="flex flex-col items-center justify-center py-12 gap-3">
        <p className="text-sm text-muted-foreground text-center" data-testid="text-share-error">{error || "Could not make a share link."}</p>
        <Button variant="outline" onClick={onRetry}>Try again</Button>
      </div>
    );
  }

  const names = (list: Array<{ name: string }>) => {
    const n = list.map(p => firstName(p.name));
    return n.length <= 2 ? n.join(" and ") : `${n.slice(0, 2).join(", ")} and ${n.length - 2} more`;
  };

  return (
    <div className="space-y-4" data-testid="panel-share-tab">
      {topSlot}

      {/* The whole table at once */}
      <Card>
        <CardContent className="p-4 space-y-2">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Send to the table</p>
          <Button className="w-full h-11" onClick={textEveryone} disabled={withPhone.length === 0} data-testid="button-text-everyone">
            <MessageSquare className="h-4 w-4 mr-2" /> Text everyone
          </Button>
          <p className="text-xs text-muted-foreground" data-testid="text-group-recipients">
            {withPhone.length === 0
              ? "Add phone numbers below to start a group text."
              : `Starts a group text with ${names(withPhone)}, listing what each person owes.`}
            {withPhone.length > 0 && withoutPhone.length > 0 && ` No number yet for ${names(withoutPhone)}.`}
          </p>
          <Button variant="outline" className="w-full" onClick={shareElsewhere} data-testid="button-share-elsewhere">
            <Share2 className="h-4 w-4 mr-2" /> Share to a chat or app…
          </Button>
        </CardContent>
      </Card>

      {/* One person at a time: their amount and their own link */}
      {personalRecipients.length > 0 && (
        <Card>
          <CardContent className="p-4 space-y-2">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Or text each person their share</p>
            {personalRecipients.map(person => {
              const adding = phoneFor === person.id;
              const avatar = (
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-6 h-6 rounded-full text-white text-xs font-semibold flex items-center justify-center flex-shrink-0"
                    style={{ backgroundColor: person.color }}>
                    {getInitials(person.name)}
                  </div>
                  <span className="truncate">{person.name}</span>
                  <span className="text-muted-foreground tabular-nums flex-shrink-0">${amountFor(person.id).toFixed(2)}</span>
                </div>
              );
              if (person.phone) {
                return (
                  <Button key={person.id} variant="outline" className="w-full justify-between gap-2"
                    onClick={() => textPerson(person, person.phone!)} data-testid={`button-text-person-${person.id}`}>
                    {avatar}
                    <MessageSquare className="h-4 w-4 flex-shrink-0" />
                  </Button>
                );
              }
              return (
                <div key={person.id}
                  className={`rounded-md border transition-colors ${adding ? "border-primary bg-primary/5" : "[border-color:var(--button-outline)] shadow-xs"}`}>
                  <button type="button" onClick={() => { setPhoneFor(adding ? null : person.id); setPhoneInput(""); }}
                    className="w-full min-h-9 px-4 py-2 flex items-center justify-between gap-2 text-sm font-medium rounded-md hover-elevate"
                    aria-expanded={adding} data-testid={`button-add-phone-${person.id}`}>
                    {avatar}
                    {adding
                      ? <X className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                      : <span className="flex items-center gap-1 text-xs text-link flex-shrink-0"><Plus className="h-3.5 w-3.5" />Add phone</span>}
                  </button>
                  <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${adding ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
                    <div className="overflow-hidden">
                      {adding && (
                        <form className="px-3 pb-3 pt-1 flex gap-2" onSubmit={e => { e.preventDefault(); savePhoneAndText(person); }}>
                          <Input type="tel" inputMode="tel" autoComplete="off" autoFocus className="bg-background"
                            placeholder={`${firstName(person.name)}'s phone`} value={phoneInput}
                            onChange={e => setPhoneInput(e.target.value)} data-testid={`input-phone-${person.id}`} />
                          <Button type="submit" disabled={!phoneInput.trim() || savingPhone} className="flex-shrink-0"
                            data-testid={`button-save-phone-${person.id}`}>
                            {savingPhone ? <Loader2 className="h-4 w-4 animate-spin" /> : <>Save &amp; text</>}
                          </Button>
                        </form>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* In person: a QR code to scan, or the plain link */}
      <div className="grid grid-cols-2 gap-2">
        <Button variant="outline" onClick={() => setShowQr(s => !s)} aria-expanded={showQr} data-testid="button-toggle-qr">
          <QrCode className="h-4 w-4 mr-2" /> {showQr ? "Hide QR code" : "QR code"}
        </Button>
        <Button variant="outline" onClick={copyLink} data-testid="button-copy-link">
          {copied ? <><Check className="h-4 w-4 mr-2 text-green-500" />Copied!</> : <><Copy className="h-4 w-4 mr-2" />Copy link</>}
        </Button>
      </div>
      {showQr && qrDataUrl && (
        <div className="flex flex-col items-center gap-2">
          <div className="p-3 bg-white rounded-xl">
            <img src={qrDataUrl} alt="QR code for this tab" className="w-48 h-48" data-testid="img-share-qr" />
          </div>
          <p className="text-xs text-muted-foreground text-center">Diners scan this to see their share</p>
        </div>
      )}
    </div>
  );
}
