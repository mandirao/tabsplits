import { useState } from "react";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { getItemLineTotal, reconcileItems } from "@shared/splitMath";
import type { Receipt, ReceiptItem } from "@shared/schema";

/**
 * Bill-wide restaurant fees ("District Improvement Fee", "Kitchen Appreciation
 * Fee"): stored on the receipt, not as items, and split among diners like tax.
 * Shared by the wizard's Items step and the admin receipt page.
 *
 * Moving an amount between an item and the fee keeps the totals check in the
 * same state: if items matched the subtotal before, the subtotal moves with
 * the amount so they still match after.
 */
export function useReceiptFees(
  receiptId: string | null,
  receipt: Receipt | undefined,
  items: ReceiptItem[],
  { quiet = false }: { quiet?: boolean } = {}, // quiet: no success toasts (errors still show)
) {
  const { toast } = useToast();
  const [pending, setPending] = useState(false);

  const sub = parseFloat(receipt?.subtotal ?? "0") || 0;
  const tax = parseFloat(receipt?.tax ?? "0") || 0;
  const tip = parseFloat(receipt?.tip ?? "0") || 0;
  const fees = parseFloat(receipt?.fees ?? "0") || 0;
  const feeLabel = receipt?.feeLabel || "Fee";
  const itemsMatch = reconcileItems(items, sub).matches;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "items"] });
    queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId] });
  };

  /** Saves fee and subtotal values and keeps the stored total in step with them. */
  const patchFees = (next: { fees: number; feeLabel: string | null; subtotal: number }) =>
    apiRequest(`/api/receipts/${receiptId}`, "PATCH", {
      fees: next.fees.toFixed(2),
      feeLabel: next.fees > 0 ? next.feeLabel : null,
      subtotal: next.subtotal.toFixed(2),
      total: (next.subtotal + next.fees + tax + tip).toFixed(2),
    });

  const run = async (work: () => Promise<void>, failure: string) => {
    if (!receiptId) return false;
    setPending(true);
    try {
      await work();
      invalidate();
      return true;
    } catch {
      toast({ title: failure, variant: "destructive" });
      return false;
    } finally {
      setPending(false);
    }
  };

  /** Turns an item that's really a bill-wide fee into (part of) the receipt's fee. */
  const convertItemToFee = (item: ReceiptItem) => run(async () => {
    const amount = getItemLineTotal(item);
    const before = { fees, feeLabel: receipt?.feeLabel ?? null, subtotal: sub };
    const nextLabel = before.feeLabel && fees > 0 ? `${before.feeLabel} + ${item.name}` : item.name;
    await patchFees({ fees: fees + amount, feeLabel: nextLabel, subtotal: itemsMatch ? Math.max(0, sub - amount) : sub });
    try {
      await apiRequest(`/api/items/${item.id}`, "DELETE");
    } catch (err) {
      await patchFees(before).catch(() => {});
      throw err;
    }
    if (!quiet) toast({ title: "Moved to fees", description: `${item.name} will be split like tax.` });
  }, "Couldn't move that to fees");

  /** Edits the fee's name and amount; an amount of 0 removes it. */
  const saveFee = (label: string, amount: number) =>
    run(() => patchFees({ fees: Math.max(0, amount), feeLabel: label.trim() || "Fee", subtotal: sub }).then(() => {}), "Failed to save fee");

  /** Undo for a fee that's really something someone ordered: back to an assignable item. */
  const moveFeeToItems = () => run(async () => {
    await apiRequest(`/api/receipts/${receiptId}/items`, "POST", { name: feeLabel, quantity: 1, price: fees.toFixed(2) });
    await patchFees({ fees: 0, feeLabel: null, subtotal: itemsMatch ? sub + fees : sub });
  }, "Couldn't move the fee to items");

  return { fees, feeLabel, pending, convertItemToFee, saveFee, moveFeeToItems };
}
