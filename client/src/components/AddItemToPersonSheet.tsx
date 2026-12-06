import BottomSheet from "@/components/BottomSheet";
import { Button } from "@/components/ui/button";
import { CAT_LABELS, getInitials } from "@/lib/categories";
import { firstNameOnly } from "@/lib/receiptSummary";
import { getItemLineTotal } from "@shared/splitMath";
import type { ReceiptItem } from "@shared/schema";
import { Check, Plus } from "lucide-react";

type PersonWithColor = { id: string; name: string; color: string };

/**
 * The whole receipt, opened from a diner's review card ("+ Add an item to Sam").
 * Each item shows who has it; the caller decides what a tap does (one-tap
 * assign for unassigned items, the usual assign sheet for the rest).
 */
export default function AddItemToPersonSheet({ open, onClose, person, items, people, onPick }: {
  open: boolean;
  onClose: () => void;
  person: PersonWithColor | null;
  items: ReceiptItem[];
  people: PersonWithColor[];
  onPick: (item: ReceiptItem) => void;
}) {
  const first = person ? firstNameOnly(person.name) : "";
  const groups = [...Object.keys(CAT_LABELS), null].map(cat => ({
    label: cat ? CAT_LABELS[cat] : "Other items",
    items: items.filter(i => (cat ? i.category === cat : !i.category || !(i.category in CAT_LABELS))),
  })).filter(g => g.items.length > 0);

  return (
    <BottomSheet open={open} onClose={onClose}
      title={<>Add an item to <span style={{ color: person?.color }}>{first}</span></>}
      subtitle={<p className="text-xs text-muted-foreground">Tap an item to give it to {first}, share it, or move it from someone else.</p>}
      footer={<Button className="w-full h-11" variant="outline" onClick={onClose} data-testid="button-add-item-done">Done</Button>}>
      <div className="space-y-4">
        {groups.map(group => (
          <div key={group.label}>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">{group.label}</p>
            <div className="divide-y rounded-md border">
              {group.items.map(item => {
                const assignedTo = (item.assignedTo as string[]) ?? [];
                const theirs = !!person && assignedTo.includes(person.id);
                return (
                  <button key={item.id} type="button" onClick={() => onPick(item)}
                    className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover-elevate active-elevate-2"
                    data-testid={`button-add-item-${item.id}`}>
                    {(item.quantity ?? 1) > 1 && (
                      <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-md bg-muted tabular-nums flex-shrink-0">{item.quantity}×</span>
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{item.name}</p>
                      <p className="text-xs text-muted-foreground tabular-nums">${getItemLineTotal(item).toFixed(2)}</p>
                    </div>
                    {assignedTo.length === 0 ? (
                      <span className="text-xs font-medium text-amber-700 dark:text-amber-300 flex-shrink-0">Unassigned</span>
                    ) : (
                      <div className="flex -space-x-1.5 flex-shrink-0">
                        {assignedTo.slice(0, 4).map(pid => {
                          const p = people.find(pp => pp.id === pid);
                          if (!p) return null;
                          return (
                            <div key={pid} className="w-7 h-7 rounded-full text-white text-[11px] font-semibold flex items-center justify-center ring-2 ring-background"
                              style={{ backgroundColor: p.color }}>
                              {getInitials(p.name)}
                            </div>
                          );
                        })}
                        {assignedTo.length > 4 && (
                          <div className="w-7 h-7 rounded-full ring-2 ring-background bg-muted flex items-center justify-center text-[11px] font-semibold">
                            +{assignedTo.length - 4}
                          </div>
                        )}
                      </div>
                    )}
                    <div className={`w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 ${theirs ? "text-white" : "border text-muted-foreground"}`}
                      style={theirs ? { backgroundColor: person!.color } : undefined}>
                      {theirs ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </BottomSheet>
  );
}
