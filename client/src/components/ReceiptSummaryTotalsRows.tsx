export default function ReceiptSummaryTotalsRows({
  subtotal,
  fees = 0,
  feeLabel,
  tax,
  tip,
  tipPercent,
  total,
  totalTestId,
  subtotalTestId,
  taxTestId,
  tipTestId,
}: {
  subtotal: number;
  /** Restaurant fees (split like tax); the row is hidden when there are none. */
  fees?: number;
  /** The fee's name as printed on the receipt, e.g. "District Improvement Fee". */
  feeLabel?: string | null;
  tax: number;
  tip: number;
  /** The bill's tip rate (whole percent), shown so guests can check it; null hides it. */
  tipPercent: number | null;
  total: number;
  totalTestId: string;
  subtotalTestId?: string;
  taxTestId?: string;
  tipTestId?: string;
}) {
  return (
    <>
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">Subtotal</span>
        <span data-testid={subtotalTestId}>${subtotal.toFixed(2)}</span>
      </div>
      {fees > 0 && (
        <div className="flex justify-between gap-3 text-sm">
          <span className="text-muted-foreground min-w-0">{feeLabel || "Fees"}</span>
          <span className="flex-shrink-0" data-testid="text-summary-fees">${fees.toFixed(2)}</span>
        </div>
      )}
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">Tax</span>
        <span data-testid={taxTestId}>${tax.toFixed(2)}</span>
      </div>
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">
          Tip{tipPercent !== null && <span data-testid={tipTestId ? `${tipTestId}-percent` : undefined}> ({tipPercent}%)</span>}
        </span>
        <span data-testid={tipTestId}>${tip.toFixed(2)}</span>
      </div>
      <div className="flex justify-between text-lg font-bold pt-2 border-t">
        <span>Total</span>
        <span data-testid={totalTestId}>${total.toFixed(2)}</span>
      </div>
    </>
  );
}
