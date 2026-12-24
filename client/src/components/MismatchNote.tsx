import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MismatchFinding } from "@shared/findMismatch";

const usd = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toFixed(2)}`;

/** What's different about one line, in plain words, and the button that fixes it (null when there's no one-tap fix). */
function describe(f: MismatchFinding, showName: boolean): { text: string; fix: string | null } {
  switch (f.kind) {
    case "price":
      return {
        text: `${showName ? `${f.itemName}: receipt` : "Receipt"} looks like ${f.quantityDiffers ? `${f.quantity} for ` : ""}${usd(f.receipt)}, not ${usd(f.have)}`,
        fix: f.receipt >= 0 ? `Use ${usd(f.receipt)}` : null,
      };
    case "missing":
      if (f.itemId) {
        return {
          text: `Receipt also shows "${f.name}" for ${usd(f.price)} under ${showName ? f.itemName : "this"}`,
          fix: f.price < 0 ? `Take off ${usd(-f.price)}` : `Add ${usd(f.price)}`,
        };
      }
      return f.price < 0
        ? { text: `Receipt shows "${f.name}" for ${usd(f.price)}. Lower the price of what it applied to`, fix: null }
        : { text: `"${f.name}" for ${usd(f.price)} is on the receipt but not in your items`, fix: "Add it" };
    case "extra":
      return { text: `Couldn't find ${showName ? f.itemName : "this"} (${usd(f.have)}) on the receipt. Edit or delete it if it's wrong`, fix: null };
    case "subtotal":
      return { text: `Receipt subtotal looks like ${usd(f.receipt)}, not ${usd(f.have)}`, fix: `Use ${usd(f.receipt)}` };
  }
}

/** Shown right beside the line that's off. `showName` is for lists away from the item itself. */
export default function MismatchNote({ finding, onApply, disabled, showName = false }: {
  finding: MismatchFinding;
  onApply: (f: MismatchFinding) => void;
  disabled?: boolean;
  showName?: boolean;
}) {
  const { text, fix } = describe(finding, showName);
  return (
    <div className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-700 dark:bg-amber-950/40" data-testid={`note-mismatch-${finding.kind}`}>
      <AlertTriangle className="h-4 w-4 flex-shrink-0 text-amber-600" />
      <p className="flex-1 min-w-0 text-sm text-amber-900 dark:text-amber-100">{text}</p>
      {fix && (
        <Button size="sm" className="h-8 flex-shrink-0" disabled={disabled} onClick={() => onApply(finding)} data-testid={`button-fix-${finding.kind}`}>
          {fix}
        </Button>
      )}
    </div>
  );
}
