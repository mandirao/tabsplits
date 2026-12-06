import { useRef, useState, useEffect } from "react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { AlertTriangle, CheckCircle2, X } from "lucide-react";

interface TipCalculatorProps {
  subtotal: number;
  tipPercentage: number;
  tipAmount: number;
  onTipPercentageChange: (percentage: number) => void;
  onTipAmountChange: (amount: number) => void;
  onSave?: () => void;
  /**
   * Gratuity the restaurant already charged, as read from the receipt. When
   * set, entering less than this is flagged: the organizer would be paying
   * the difference out of pocket.
   */
  receiptTip?: number;
}

const QUICK_TIP_PERCENTAGES = [18, 20, 22, 25];

/** Outside this range a tip is almost always a typo (2 for 22, 220 for 22). */
const LOW_TIP_PERCENT = 10;
const HIGH_TIP_PERCENT = 35;

/**
 * Tips are whole percentages: restaurants charge 18/20/22%, and a decimal
 * like "21.6" (a 22% gratuity taken before a fee, divided by a subtotal that
 * includes it) reads as a mistake and invites a manual "fix". The dollar
 * amount stays exact; only the percentage shown is rounded.
 */
function formatPct(pct: number): string {
  return Math.round(pct).toString();
}

/** Whole-number percentages only. A pasted "21.5" becomes "21", never "215". */
function sanitizePercent(raw: string): string {
  return raw.split(/[.,]/)[0].replace(/\D/g, "").slice(0, 3);
}

/**
 * Dollars: digits and one decimal point. The inputs are type="text" with a
 * keypad rather than type="number": for a number input the browser reports a
 * half-typed value like "20." as "" (Safari included), which used to zero
 * the tip mid-edit.
 */
function sanitizeDecimal(raw: string): string {
  const cleaned = raw.replace(/[^\d.]/g, "");
  const firstDot = cleaned.indexOf(".");
  return firstDot === -1 ? cleaned : cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, "");
}

export default function TipCalculator({
  subtotal,
  tipPercentage,
  tipAmount,
  onTipPercentageChange,
  onTipAmountChange,
  onSave,
  receiptTip = 0,
}: TipCalculatorProps) {
  const [customMode, setCustomMode] = useState(
    () => !QUICK_TIP_PERCENTAGES.includes(Math.round(tipPercentage))
  );

  const [pctStr, setPctStr] = useState(() => (tipPercentage > 0 ? formatPct(tipPercentage) : ""));
  const [amtStr, setAmtStr] = useState(() => (tipAmount > 0 ? tipAmount.toFixed(2) : ""));

  // Which field the user is actively editing — locks the other field to read-only
  const [activeField, setActiveField] = useState<"pct" | "amt" | null>(null);

  const pctInputRef = useRef<HTMLInputElement>(null);
  const amtInputRef = useRef<HTMLInputElement>(null);

  // Follow tip changes made from outside (e.g. the receipt loading), but never
  // while the user is typing: rewriting a field under their cursor is what
  // turned a typed "22" into "2.0" → "2.02".
  useEffect(() => {
    if (activeField !== null) return;
    setPctStr(tipPercentage > 0 ? formatPct(tipPercentage) : "");
    setAmtStr(tipAmount > 0 ? tipAmount.toFixed(2) : "");
  }, [tipPercentage, tipAmount, activeField]);

  const isPresetActive = (pct: number) =>
    !customMode && Math.round(tipPercentage) === pct;

  const receiptTipPct = subtotal > 0 ? (receiptTip / subtotal) * 100 : 0;

  const applyTip = (pct: number, amt: number) => {
    onTipPercentageChange(pct);
    onTipAmountChange(amt);
  };

  const handlePreset = (pct: number) => {
    // The preset matching the receipt's gratuity means "what the restaurant
    // charged", to the cent, not pct × a subtotal that may include fees.
    if (receiptTip > 0 && Math.round(receiptTipPct) === pct) {
      handleUseReceiptTip();
      return;
    }
    setCustomMode(false);
    setActiveField(null);
    const amt = Math.round(subtotal * pct) / 100;
    setPctStr(formatPct(pct));
    setAmtStr(amt.toFixed(2));
    applyTip(pct, amt);
  };

  function handleUseReceiptTip() {
    const pct = receiptTipPct;
    setCustomMode(!QUICK_TIP_PERCENTAGES.includes(Math.round(pct)));
    setActiveField(null);
    setPctStr(formatPct(pct));
    setAmtStr(receiptTip.toFixed(2));
    applyTip(pct, receiptTip);
  }

  const handleCustomClick = () => {
    setCustomMode(true);
    setActiveField("pct");
    setTimeout(() => {
      pctInputRef.current?.focus();
      pctInputRef.current?.select();
    }, 50);
  };

  const handlePctChange = (raw: string) => {
    const clean = sanitizePercent(raw);
    setPctStr(clean);
    const pct = parseFloat(clean);
    if (!isNaN(pct)) {
      const amt = Math.round(subtotal * pct) / 100;
      setAmtStr(amt.toFixed(2));
      applyTip(pct, amt);
    } else {
      setAmtStr("");
      applyTip(0, 0);
    }
  };

  const handleAmtChange = (raw: string) => {
    const clean = sanitizeDecimal(raw);
    setAmtStr(clean);
    const amt = parseFloat(clean);
    if (!isNaN(amt)) {
      const pct = subtotal > 0 ? (amt / subtotal) * 100 : 0;
      setPctStr(formatPct(pct));
      applyTip(pct, amt);
    } else {
      setPctStr("");
      applyTip(0, 0);
    }
  };

  const clearPct = () => {
    setPctStr("");
    setAmtStr("");
    applyTip(0, 0);
    pctInputRef.current?.focus();
  };

  const clearAmt = () => {
    setAmtStr("");
    setPctStr("");
    applyTip(0, 0);
    amtInputRef.current?.focus();
  };

  const hasReceiptTip = receiptTip > 0;
  const belowReceipt = hasReceiptTip && tipAmount < receiptTip - 0.005;
  const matchesReceipt = hasReceiptTip && Math.abs(tipAmount - receiptTip) < 0.005;
  const suspiciouslyLow = !hasReceiptTip && subtotal > 0 && tipPercentage < LOW_TIP_PERCENT;
  const suspiciouslyHigh = subtotal > 0 && tipPercentage > HIGH_TIP_PERCENT;

  return (
    <Card data-testid="card-tip-calculator">
      <CardHeader className="pb-3">
        <h3 className="font-semibold text-base">Tip</h3>
      </CardHeader>
      <CardContent className="space-y-4">
        {hasReceiptTip && (
          belowReceipt ? (
            <div className="flex items-start gap-3 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800" data-testid="warning-tip-below-receipt">
              <AlertTriangle className="h-4 w-4 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0 space-y-2">
                <p className="text-sm text-red-800 dark:text-red-200">
                  <strong>The receipt already charged a ${receiptTip.toFixed(2)} ({formatPct(receiptTipPct)}%) tip.</strong>{" "}
                  You're asking diners for ${tipAmount.toFixed(2)}, so you'd cover the other ${(receiptTip - tipAmount).toFixed(2)}.
                </p>
                <Button size="sm" variant="outline" className="bg-background" onClick={handleUseReceiptTip} data-testid="button-use-receipt-tip">
                  Use the receipt's ${receiptTip.toFixed(2)}
                </Button>
              </div>
            </div>
          ) : matchesReceipt ? (
            <div className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400" data-testid="note-tip-matches-receipt">
              <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
              Matches the {formatPct(receiptTipPct)}% tip on the receipt
            </div>
          ) : null
        )}

        <div className="flex gap-2">
          {QUICK_TIP_PERCENTAGES.map((pct) => (
            <Button
              key={pct}
              size="sm"
              variant={isPresetActive(pct) ? "default" : "outline"}
              className="flex-1"
              onClick={() => handlePreset(pct)}
              data-testid={`button-tip-${pct}`}
            >
              {pct}%
            </Button>
          ))}
          <Button
            size="sm"
            variant={customMode ? "default" : "outline"}
            className="flex-1"
            onClick={handleCustomClick}
            data-testid="button-tip-custom"
          >
            Custom
          </Button>
        </div>

        {customMode && (
          <div className="grid grid-cols-2 gap-3">
            {/* Percentage field */}
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Percentage</label>
              <div className="relative">
                <Input
                  ref={pctInputRef}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  value={pctStr}
                  placeholder="0"
                  readOnly={activeField === "amt"}
                  onFocus={() => setActiveField("pct")}
                  onBlur={() => setActiveField(null)}
                  onChange={(e) => handlePctChange(e.target.value)}
                  className={`pr-12 text-base transition-colors ${activeField === "amt" ? "bg-muted/50 text-muted-foreground cursor-pointer" : ""}`}
                  data-testid="input-tip-percentage"
                />
                <div className="absolute right-0 top-0 h-full flex items-center gap-0.5 pr-2 pointer-events-none">
                  {pctStr !== "" && activeField === "pct" && (
                    <button
                      type="button"
                      onMouseDown={(e) => { e.preventDefault(); clearPct(); }}
                      className="p-0.5 rounded text-muted-foreground hover:text-foreground pointer-events-auto"
                      data-testid="button-clear-pct"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                  <span className="text-sm text-muted-foreground">%</span>
                </div>
              </div>
            </div>

            {/* Amount field */}
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Amount</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground pointer-events-none">$</span>
                <Input
                  ref={amtInputRef}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={amtStr}
                  placeholder="0.00"
                  readOnly={activeField === "pct"}
                  onFocus={() => setActiveField("amt")}
                  onBlur={() => setActiveField(null)}
                  onChange={(e) => handleAmtChange(e.target.value)}
                  className={`pl-6 pr-8 text-base transition-colors ${activeField === "pct" ? "bg-muted/50 text-muted-foreground cursor-pointer" : ""}`}
                  data-testid="input-tip-amount"
                />
                {amtStr !== "" && activeField === "amt" && (
                  <button
                    type="button"
                    onMouseDown={(e) => { e.preventDefault(); clearAmt(); }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-muted-foreground hover:text-foreground"
                    data-testid="button-clear-amt"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Always spell out what will be charged, in large type, so a typo is visible. */}
        <div className="flex items-baseline justify-between" data-testid="text-tip-summary">
          <span className="text-sm text-muted-foreground">
            <span className="text-lg font-semibold text-foreground tabular-nums">{formatPct(tipPercentage)}%</span> of ${subtotal.toFixed(2)}
          </span>
          <span className="text-lg font-semibold tabular-nums">${tipAmount.toFixed(2)}</span>
        </div>

        {suspiciouslyHigh && (
          <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800" data-testid="warning-tip-high">
            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-amber-800 dark:text-amber-200">
              A {formatPct(tipPercentage)}% tip is unusually high. Double-check it's not a typo.
            </p>
          </div>
        )}

        {suspiciouslyLow && (
          <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800" data-testid="warning-tip-low">
            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-amber-800 dark:text-amber-200">
              {tipPercentage === 0
                ? "No tip is set. Double-check the receipt for a gratuity line before continuing."
                : `A ${formatPct(tipPercentage)}% tip is unusually low. Double-check it's not a typo.`}
            </p>
          </div>
        )}

        {onSave && (
          <Button className="w-full" onClick={onSave} data-testid="button-save-tip">
            Save Changes
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
