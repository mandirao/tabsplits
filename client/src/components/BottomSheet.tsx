import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** A small action (e.g. "Skip") shown beside the close button. */
  headerAction?: React.ReactNode;
  /** When this changes while open, the title and body slide in, so a swap to new content reads as moving on. */
  contentKey?: string | null;
  /** 0–1: a thin bar along the header's bottom edge, for sheets that walk through a list. */
  progress?: number;
}

export default function BottomSheet({ open, onClose, title, subtitle, children, footer, headerAction, contentKey, progress }: BottomSheetProps) {
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setIsVisible(true);
    } else {
      const timer = setTimeout(() => { setIsVisible(false); setLastKey(null); }, 300);
      return () => clearTimeout(timer);
    }
  }, [open]);

  // Slide only on a swap, not on the sheet's first open (it already slides up).
  const [lastKey, setLastKey] = useState<string | null>(null);
  const [swapCount, setSwapCount] = useState(0);
  if (contentKey != null && contentKey !== lastKey) {
    setLastKey(contentKey);
    if (open && lastKey != null) setSwapCount(c => c + 1);
  }
  const swapAnim = swapCount > 0
    ? "animate-in fade-in slide-in-from-right-6 duration-300 ease-out motion-reduce:animate-none"
    : "";

  if (!isVisible) return null;

  return (
    <>
      <div
        className={`fixed inset-0 bg-black/50 z-40 transition-opacity duration-300 ${
          open ? 'opacity-100' : 'opacity-0'
        }`}
        onClick={onClose}
        data-testid="overlay-bottom-sheet"
      />
      <div
        className={`fixed bottom-0 left-0 right-0 bg-card rounded-t-2xl z-50 max-h-[85vh] flex flex-col transition-transform duration-300 ${
          open ? 'translate-y-0' : 'translate-y-full'
        }`}
        data-testid="container-bottom-sheet"
      >
        <div className="relative p-4 border-b">
          {/* Top-aligned, and the buttons' negative margins centre them on the title's first line when it wraps. */}
          <div className="flex items-start justify-between gap-2">
            <h2 key={`t${swapCount}`} className={`text-lg font-semibold min-w-0 ${swapAnim}`} data-testid="text-bottom-sheet-title">{title}</h2>
            <div className="flex items-center flex-shrink-0 -my-1 -mr-2">
              {headerAction}
              <Button size="icon" variant="ghost" onClick={onClose} aria-label="Close" data-testid="button-close">
                <X className="h-5 w-5" />
              </Button>
            </div>
          </div>
          {subtitle && <div key={`s${swapCount}`} className={`mt-1.5 ${swapAnim}`} data-testid="container-bottom-sheet-subtitle">{subtitle}</div>}
          {progress != null && (
            <div className="absolute left-0 right-0 -bottom-px h-0.5 bg-border" data-testid="bar-bottom-sheet-progress">
              <div className="h-full bg-primary transition-[width] duration-500 ease-out" style={{ width: `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%` }} />
            </div>
          )}
        </div>
        <div key={`b${swapCount}`} className={`flex-1 overflow-y-auto p-4 ${swapAnim}`}>
          {children}
        </div>
        {footer && (
          <div className="p-4 border-t">
            {footer}
          </div>
        )}
      </div>
    </>
  );
}
