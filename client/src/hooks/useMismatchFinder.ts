import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { SCAN_JPEG_QUALITY, scanImageScale } from "@/lib/imageUtils";
import { findMismatch, type MismatchFinding, type ReceiptReread } from "@shared/findMismatch";
import { getItemLineTotal, reconcileItems } from "@shared/splitMath";
import type { Receipt, ReceiptItem } from "@shared/schema";

/** The receipt photo as base64 JPEG: the stored one when there is one, since this session's copy is smaller. */
async function loadPhoto(receiptId: string, imageUrl: string | null | undefined): Promise<string> {
  const sources = [imageUrl, sessionStorage.getItem(`scanned_image_${receiptId}`)].filter((s): s is string => !!s);
  for (const src of sources) {
    try {
      const blob = await (await fetch(src)).blob();
      const bitmap = await createImageBitmap(blob);
      const scale = scanImageScale(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", SCAN_JPEG_QUALITY).split(",")[1];
    } catch { /* try the next copy */ }
  }
  throw new Error("The receipt photo couldn't be opened.");
}

/**
 * When items don't add up to the subtotal, reads the photo a second time and
 * works out which line is behind it. The read is kept for the session and
 * shared by every screen showing the receipt; findings are recomputed as items
 * change, so a fixed one disappears.
 */
export function useMismatchFinder(receiptId: string | null, receipt: Receipt | undefined, items: ReceiptItem[]) {
  const { toast } = useToast();
  const [applying, setApplying] = useState(false);
  const key = ["receipt-reread", receiptId];

  const { data: reread } = useQuery<ReceiptReread>({ queryKey: key, enabled: false, staleTime: Infinity, gcTime: Infinity });
  const check = useMutation({
    mutationKey: key,
    mutationFn: async (): Promise<ReceiptReread> =>
      apiRequest("/api/reread-receipt", "POST", { image: await loadPhoto(receiptId!, receipt?.imageUrl) }),
    onSuccess: (data) => queryClient.setQueryData(key, data),
  });

  const mismatched = !!receipt && items.length > 0 && !reconcileItems(items, receipt.subtotal).matches;
  const hasPhoto = !!receiptId && (!!receipt?.imageUrl || !!sessionStorage.getItem(`scanned_image_${receiptId}`));
  const result = useMemo(
    () => (mismatched && reread && receipt ? findMismatch(items, receipt.subtotal, reread) : null),
    [mismatched, reread, receipt, items],
  );

  /** Changes the tab to what the receipt says. */
  const apply = async (f: MismatchFinding) => {
    if (!receipt || !receiptId) return;
    setApplying(true);
    try {
      if (f.kind === "price") {
        await apiRequest(`/api/items/${f.itemId}`, "PATCH", { price: f.receipt.toFixed(2), quantity: f.quantity });
      } else if (f.kind === "missing" && f.itemId) {
        // An add-on is part of its dish: whoever had the dish pays for it.
        const dish = items.find(i => i.id === f.itemId);
        if (dish) await apiRequest(`/api/items/${dish.id}`, "PATCH", { price: Math.max(0, getItemLineTotal(dish) + f.price).toFixed(2) });
      } else if (f.kind === "missing") {
        await apiRequest(`/api/receipts/${receiptId}/items`, "POST", { name: f.name, quantity: f.quantity, price: f.price.toFixed(2) });
      } else if (f.kind === "subtotal") {
        const rest = [receipt.fees, receipt.tax, receipt.tip].reduce((s, v) => s + (parseFloat(v ?? "0") || 0), 0);
        await apiRequest(`/api/receipts/${receiptId}`, "PATCH", { subtotal: f.receipt.toFixed(2), total: (f.receipt + rest).toFixed(2) });
      }
    } catch {
      toast({ title: "Couldn't make that fix", variant: "destructive" });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId] });
      setApplying(false);
    }
  };

  return {
    mismatched,
    canCheck: mismatched && hasPhoto,
    check: () => { if (receiptId && !check.isPending) check.mutate(); },
    checking: check.isPending,
    failed: check.isError,
    checked: !!reread,
    result,
    apply,
    applying,
    findingsFor: (itemId: string) => (result?.findings ?? []).filter(f => "itemId" in f && f.itemId === itemId),
    /** Findings that don't belong to an item already on the tab. */
    otherFindings: (result?.findings ?? []).filter(f => !("itemId" in f && f.itemId)),
  };
}
