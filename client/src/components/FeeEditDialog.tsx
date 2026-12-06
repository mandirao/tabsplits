import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** Edit a receipt's restaurant fee, or move it back to the item list. */
export default function FeeEditDialog({ open, onOpenChange, label, amount, pending, onSave, onMoveToItems }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The stored fee name, or null when there isn't one. */
  label: string | null;
  amount: number;
  pending: boolean;
  onSave: (label: string, amount: number) => Promise<boolean>;
  onMoveToItems: () => Promise<boolean>;
}) {
  const [labelValue, setLabelValue] = useState("");
  const [amountValue, setAmountValue] = useState("");

  useEffect(() => {
    if (!open) return;
    setLabelValue(label ?? "");
    setAmountValue(amount > 0 ? amount.toFixed(2) : "");
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (await onSave(labelValue, parseFloat(amountValue) || 0)) onOpenChange(false);
  };
  const moveToItems = async () => {
    if (await onMoveToItems()) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Edit fee</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Fees like a district improvement or kitchen fee are split like tax: everyone pays in proportion to what they ordered.
          </p>
          <div className="space-y-2">
            <Label htmlFor="fee-label">Name on receipt</Label>
            <Input id="fee-label" value={labelValue} onChange={e => setLabelValue(e.target.value)} placeholder="e.g., District Improvement Fee" data-testid="input-fee-label" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="fee-amount">Amount</Label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
              <Input id="fee-amount" type="text" inputMode="decimal" value={amountValue} onChange={e => setAmountValue(e.target.value)} placeholder="0.00" className="pl-6" data-testid="input-fee-amount" />
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" className="flex-1" onClick={moveToItems} disabled={pending || amount <= 0} data-testid="button-fee-to-items">
              Move to items
            </Button>
            <Button className="flex-1" onClick={save} disabled={pending} data-testid="button-save-fee">
              Save
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
