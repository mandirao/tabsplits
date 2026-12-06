import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import BottomSheet from "@/components/BottomSheet";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { getInitials } from "@/lib/categories";
import { Check, Loader2, Phone, Plus, Search, UserPlus, Users, X } from "lucide-react";
import type { Person } from "@shared/schema";
import type { TabHistory } from "@shared/dinerRanking";

/** A saved diner as GET /api/people returns it: ranked, with their tab history. */
export type RankedPerson = Person & Partial<TabHistory>;

interface DinersStepProps {
  onTab: Array<Person & { color: string }>;
  /** Every saved diner, most likely first (the server ranks them). */
  allPeople: RankedPerson[];
  adding: boolean;
  onAddNew: (name: string, phone?: string) => Promise<unknown>;
  onAddExisting: (personId: string) => Promise<void>;
  onRemove: (personId: string) => Promise<void>;
  /** How many items this diner has assigned, to warn before removing them. */
  itemCountFor: (personId: string) => number;
}

/** Suggestions shrink as the tab fills up, so the two cards trade space. */
const suggestionCount = (onTabCount: number) => Math.min(12, Math.max(4, 13 - onTabCount));

export const contactsSupported = typeof navigator !== "undefined" && "contacts" in navigator && "ContactsManager" in window;

/** Opens the phone's contact picker; resolves to the picked people (empty if cancelled). */
export async function pickContacts(): Promise<Array<{ name: string; phone?: string }>> {
  try {
    const contacts: Array<{ name?: string[]; tel?: string[] }> =
      await (navigator as any).contacts.select(["name", "tel"], { multiple: true }) ?? [];
    return contacts.flatMap(c => {
      const name = c.name?.[0]?.trim();
      return name ? [{ name, phone: c.tel?.[0] || undefined }] : [];
    });
  } catch (e: any) {
    if (e?.name === "AbortError") return [];
    throw e;
  }
}

export function describeHistory(p: RankedPerson): string {
  if (!p.tabCount) return "Not on a tab yet";
  const last = p.lastTabAt ? new Date(p.lastTabAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : null;
  return `${p.tabCount} tab${p.tabCount === 1 ? "" : "s"}${last ? ` · last ${last}` : ""}`;
}

export default function DinersStep({ onTab, allPeople, adding, onAddNew, onAddExisting, onRemove, itemCountFor }: DinersStepProps) {
  const { toast } = useToast();
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [newOpen, setNewOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);

  const onTabIds = useMemo(() => new Set(onTab.map(p => p.id)), [onTab]);
  const available = allPeople.filter(p => !onTabIds.has(p.id));
  const suggestions = available.slice(0, suggestionCount(onTab.length));

  // Guards double taps while the add/remove request and refetch are in flight.
  const withBusy = async (id: string, fn: () => Promise<void>) => {
    if (busyIds.has(id)) return;
    setBusyIds(s => new Set(s).add(id));
    try { await fn(); } finally {
      setBusyIds(s => { const n = new Set(s); n.delete(id); return n; });
    }
  };
  const add = (id: string) => withBusy(id, () => onAddExisting(id));
  const doRemove = (id: string) => withBusy(id, () => onRemove(id));
  // Someone with items assigned gets a confirm first: removing them unassigns those items.
  const [confirmRemove, setConfirmRemove] = useState<{ id: string; name: string; count: number } | null>(null);
  const remove = (id: string) => {
    const count = itemCountFor(id);
    if (count === 0) return doRemove(id);
    const name = allPeople.find(p => p.id === id)?.name ?? onTab.find(p => p.id === id)?.name ?? "this diner";
    setConfirmRemove({ id, name, count });
  };

  // "New diner" sheet, opened with an optional name carried over from search.
  const [prefill, setPrefill] = useState("");
  const openNew = (name = "") => { setPrefill(name); setFindOpen(false); setNewOpen(true); };

  return (
    <div className="p-4 space-y-4">
      <Card>
        <CardContent className="p-4">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">
            On this tab{onTab.length > 0 && ` · ${onTab.length}`}
          </p>
          {onTab.length === 0 ? (
            <p className="text-sm text-muted-foreground">Add at least one diner to continue.</p>
          ) : (
            <div className="space-y-2">
              {onTab.map(person => (
                <div key={person.id} className="flex items-center justify-between">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="h-8 w-8 rounded-full flex items-center justify-center text-white text-xs font-semibold flex-shrink-0" style={{ backgroundColor: person.color }}>
                      {getInitials(person.name)}
                    </div>
                    <span className="font-medium text-sm truncate">{person.name}</span>
                  </div>
                  <Button size="icon" variant="ghost" onClick={() => remove(person.id)} disabled={busyIds.has(person.id)}
                    className="h-8 w-8 text-muted-foreground" aria-label={`Remove ${person.name}`} data-testid={`button-remove-person-${person.id}`}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 mt-4">
            <Button variant="outline" onClick={() => openNew()} data-testid="button-add-new-person">
              <UserPlus className="h-4 w-4 mr-2" /> New diner
            </Button>
            <Button variant="outline" onClick={() => setFindOpen(true)} disabled={allPeople.length === 0} data-testid="button-find-diner">
              <Users className="h-4 w-4 mr-2" /> All diners
            </Button>
          </div>
        </CardContent>
      </Card>

      {suggestions.length > 0 && (
        <Card>
          <CardContent className="p-4">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Your regulars</p>
            <p className="text-xs text-muted-foreground mb-3">Most often on your recent tabs</p>
            <div className="flex flex-wrap gap-2">
              {suggestions.map(person => (
                <button key={person.id} type="button" onClick={() => add(person.id)} disabled={busyIds.has(person.id)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-sm hover-elevate active-elevate-2 disabled:opacity-50"
                  data-testid={`button-add-regular-${person.id}`}>
                  <Plus className="h-3.5 w-3.5" />
                  {person.name}
                </button>
              ))}
            </div>
            {available.length > suggestions.length && (
              <Button variant="ghost" size="sm" className="mt-3 -ml-2 text-link" onClick={() => setFindOpen(true)} data-testid="button-see-all-diners">
                See all {allPeople.length} saved diners
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      <AlertDialog open={!!confirmRemove} onOpenChange={o => { if (!o) setConfirmRemove(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {confirmRemove?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              They have {confirmRemove?.count} item{confirmRemove?.count === 1 ? "" : "s"} assigned. Items they shared stay
              with the others; anything that was only theirs goes back to unassigned.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-remove-diner">Keep</AlertDialogCancel>
            <AlertDialogAction data-testid="button-confirm-remove-diner"
              onClick={() => { if (confirmRemove) doRemove(confirmRemove.id); setConfirmRemove(null); }}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <FindDinerSheet
        open={findOpen} onClose={() => setFindOpen(false)}
        allPeople={allPeople} onTabIds={onTabIds} busyIds={busyIds}
        onAdd={add} onRemove={remove} onNew={openNew}
      />
      <NewDinerSheet
        open={newOpen} onClose={() => setNewOpen(false)} prefill={prefill}
        adding={adding} onAddNew={onAddNew}
        available={available} onAddExisting={add}
        onError={() => toast({ title: "Could not open contacts", description: "Type their name instead.", variant: "destructive" })}
      />
    </div>
  );
}

// ─── All diners: searchable, every saved diner, tap to add or remove ──────────

function FindDinerSheet({ open, onClose, allPeople, onTabIds, busyIds, onAdd, onRemove, onNew }: {
  open: boolean; onClose: () => void;
  allPeople: RankedPerson[]; onTabIds: Set<string>; busyIds: Set<string>;
  onAdd: (id: string) => void; onRemove: (id: string) => void; onNew: (name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const matches = q ? allPeople.filter(p => p.name.toLowerCase().includes(q)) : allPeople;
  const close = () => { setQuery(""); onClose(); };

  return (
    <BottomSheet open={open} onClose={close} title="All diners"
      subtitle={
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input type="search" placeholder="Search saved diners…" value={query} onChange={e => setQuery(e.target.value)}
            className="pl-9" data-testid="input-find-diner" />
        </div>
      }
      footer={
        <Button className="w-full h-11" onClick={close} data-testid="button-find-diner-done">
          Done · {onTabIds.size} on this tab
        </Button>
      }>
      <div className="space-y-1">
        {matches.map(person => {
          const on = onTabIds.has(person.id);
          return (
            <button key={person.id} type="button" disabled={busyIds.has(person.id)}
              onClick={() => (on ? onRemove(person.id) : onAdd(person.id))}
              className="w-full flex items-center gap-3 p-2 rounded-md text-left hover-elevate active-elevate-2 disabled:opacity-50"
              data-testid={`button-find-diner-${person.id}`}>
              <div className={`h-9 w-9 rounded-full flex items-center justify-center text-xs font-semibold flex-shrink-0 ${on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                {on ? <Check className="h-4 w-4" /> : getInitials(person.name)}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{person.name}</p>
                <p className="text-xs text-muted-foreground">{describeHistory(person)}</p>
              </div>
              <span className="text-xs text-muted-foreground flex-shrink-0">{on ? "On tab" : "Add"}</span>
            </button>
          );
        })}
        {q && (
          <button type="button" onClick={() => { const name = query.trim(); setQuery(""); onNew(name); }}
            className="w-full flex items-center gap-3 p-2 rounded-md text-left hover-elevate active-elevate-2"
            data-testid="button-find-diner-new">
            <div className="h-9 w-9 rounded-full flex items-center justify-center border border-dashed flex-shrink-0">
              <UserPlus className="h-4 w-4 text-muted-foreground" />
            </div>
            <p className="text-sm">
              {matches.length === 0 ? "No saved diner by that name. " : ""}Add <strong>{query.trim()}</strong> as a new diner
            </p>
          </button>
        )}
      </div>
    </BottomSheet>
  );
}

// ─── New diner: type a name (or pick a contact), add, repeat ──────────────────

function NewDinerSheet({ open, onClose, prefill, adding, onAddNew, available, onAddExisting, onError }: {
  open: boolean; onClose: () => void; prefill: string;
  adding: boolean; onAddNew: (name: string, phone?: string) => Promise<unknown>;
  available: RankedPerson[]; onAddExisting: (id: string) => void;
  onError: () => void;
}) {
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [phone, setPhone] = useState("");
  const [added, setAdded] = useState<string[]>([]);
  const firstRef = useRef<HTMLInputElement>(null);

  // Reset each time the sheet opens, splitting a searched name into first/last.
  useEffect(() => {
    if (!open) return;
    const [f = "", ...rest] = prefill.trim().split(/\s+/);
    setFirst(f); setLast(rest.join(" ")); setPhone(""); setAdded([]);
  }, [open, prefill]);

  const name = [first.trim(), last.trim()].filter(Boolean).join(" ");
  // Someone already saved with this first name: add them instead of a duplicate.
  const lookalikes = first.trim().length >= 2
    ? available.filter(p => p.name.toLowerCase().startsWith(first.trim().toLowerCase())).slice(0, 3)
    : [];

  const save = async (): Promise<boolean> => {
    if (!name || adding) return false;
    try {
      await onAddNew(name, phone.trim() || undefined);
      setAdded(a => [...a, name]);
      setFirst(""); setLast(""); setPhone("");
      firstRef.current?.focus();
      return true;
    } catch { return false; } // the caller already showed a toast
  };

  // "Done" with a name still typed adds it first, so nobody is silently dropped.
  const done = async () => {
    if (name && !(await save())) return;
    onClose();
  };

  const pickContact = async () => {
    let contacts: Awaited<ReturnType<typeof pickContacts>>;
    try { contacts = await pickContacts(); } catch { onError(); return; }
    for (const c of contacts) {
      try { await onAddNew(c.name, c.phone); } catch { return; } // the caller already showed a toast
      setAdded(a => [...a, c.name]);
    }
  };

  return (
    <BottomSheet open={open} onClose={onClose} title="New diner"
      footer={
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1 h-11" onClick={done} disabled={adding} data-testid="button-new-diner-done">
            {name ? "Add & done" : "Done"}
          </Button>
          <Button type="submit" form="new-diner-form" className="flex-1 h-11" disabled={!name || adding} data-testid="button-save-new-person">
            {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="h-4 w-4 mr-1.5" /> Add diner</>}
          </Button>
        </div>
      }>
      <form id="new-diner-form" className="space-y-2" onSubmit={e => { e.preventDefault(); save(); }}>
        {added.length > 0 && (
          <p className="text-sm text-muted-foreground pb-1" data-testid="text-new-diners-added">
            <Check className="h-4 w-4 inline mr-1 text-primary" />
            Added {added.join(", ")}
          </p>
        )}
        <div className="flex gap-2">
          <Input ref={firstRef} className="flex-1" placeholder="First name *" value={first} onChange={e => setFirst(e.target.value)}
            autoFocus autoCapitalize="words" enterKeyHint="next" data-testid="input-new-person-first" />
          <Input className="flex-1" placeholder="Last" value={last} onChange={e => setLast(e.target.value)}
            autoCapitalize="words" data-testid="input-new-person-last" />
        </div>
        <Input placeholder="Phone (optional)" type="tel" value={phone} onChange={e => setPhone(e.target.value)} data-testid="input-new-person-phone" />

        {lookalikes.length > 0 && (
          <div className="rounded-md bg-muted/60 p-3 space-y-2" data-testid="container-new-diner-lookalikes">
            <p className="text-xs text-muted-foreground">Already saved? Tap to add them instead:</p>
            <div className="flex flex-wrap gap-2">
              {lookalikes.map(p => (
                <button key={p.id} type="button" onClick={() => { onAddExisting(p.id); setAdded(a => [...a, p.name]); setFirst(""); setLast(""); }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border bg-background text-sm hover-elevate active-elevate-2"
                  data-testid={`button-new-diner-existing-${p.id}`}>
                  <Plus className="h-3.5 w-3.5" /> {p.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {contactsSupported && (
          <Button type="button" variant="ghost" className="w-full text-link" onClick={pickContact} disabled={adding} data-testid="button-open-contacts">
            <Phone className="h-4 w-4 mr-2" /> Pick from contacts instead
          </Button>
        )}
      </form>
    </BottomSheet>
  );
}
