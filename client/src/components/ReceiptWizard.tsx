import { useState, useRef, useEffect, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import BottomSheet from "@/components/BottomSheet";
import PersonChip from "@/components/PersonChip";
import ShareTabPanel from "@/components/ShareTabPanel";
import DinersStep, { contactsSupported, pickContacts, type RankedPerson } from "@/components/DinersStep";
import TipCalculator from "@/components/TipCalculator";
import { apiRequest } from "@/lib/queryClient";
import { SCAN_JPEG_QUALITY, scanImageScale, trySessionStore } from "@/lib/imageUtils";
import { useSelfPerson } from "@/hooks/useSelfPerson";
import { useToast } from "@/hooks/use-toast";
import { useUpload } from "@/hooks/use-upload";
import {
  Camera, Upload, Loader2, RotateCw, RotateCcw, Check, ArrowLeft, ArrowRight,
  Sparkles, Users, Plus, X, CheckCircle2, Circle, AlertTriangle,
  Pencil, Trash2, MinusCircle, UserPlus, Utensils, Layers, Shuffle, ImageIcon,
  Share2, Copy, MessageSquare, ChevronRight, Phone, Search,
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import ItemEditFields from "@/components/ItemEditFields";
import FeeEditDialog from "@/components/FeeEditDialog";
import { useReceiptFees } from "@/hooks/useReceiptFees";
import { useDeleteReceiptItem, useUpdateReceiptItem } from "@/hooks/useReceiptItemMutations";
import QRCodeLib from "qrcode";
import type { Receipt, ReceiptItem, Person } from "@shared/schema";
import { getItemLineTotal, getPersonTotals, describeSubtotalMismatch, reconcileItems, checkBill, billLooksRight, findLowTotals, type BillCheck } from "@shared/splitMath";
import { CAT_LABELS, getInitials, PERSON_COLORS } from "@/lib/categories";
import { firstNameOnly as firstName } from "@/lib/receiptSummary";
import AssignPersonSheetBody from "@/components/AssignPersonSheetBody";
import ReceiptSummaryItemRow from "@/components/ReceiptSummaryItemRow";
import AddItemToPersonSheet from "@/components/AddItemToPersonSheet";
import ReceiptSummaryTotalsRows from "@/components/ReceiptSummaryTotalsRows";
import { initialAssignees, planFormat, startsWithEveryone, suggestFormat, type DiningFormat } from "@shared/diningFormat";
import { addDinersToItem, bulkStart, itemsSharedByAll, walkGroup, walkOrder, walkPosition } from "@shared/assignFlow";
import { useMismatchFinder } from "@/hooks/useMismatchFinder";
import MismatchNote from "@/components/MismatchNote";
import { totalsHint } from "@shared/findMismatch";
import { loadScanFacts, saveScanFacts, type ScanFacts } from "@/lib/scanFacts";

// ─── Constants ────────────────────────────────────────────────────────────────


const STEP_LABELS = ["Scan receipt", "Check the items", "Add diners", "Choose meal format", "Assign items", "Choose tip amount", "Review diner totals", "Share the tab"];
const STEP_PILLS = ["Scan", "Items", "Diners", "Format", "Assign", "Tip", "Review", "Share"];
const STEP_SUBTITLES = [
  "Take or upload a photo of your receipt",
  "Verify items and review categories",
  "Who's splitting the bill?",
  "How did your table split the bill?",
  "Match items to people",
  "Confirm the tip amount",
  "Check each person's bill before sharing",
  "Send the bill to your diners",
];


/** Plain-language lines for the review step's bill check. */
function describeBillProblems(check: BillCheck): string[] {
  return check.problems.map(p => {
    switch (p.kind) {
      case "unassigned":
        return `$${p.amount.toFixed(2)} in items isn't charged to anyone: ${p.itemNames.join(", ")}.`;
      case "tip-below-receipt":
        return `The tip is $${p.chosenTip.toFixed(2)}, but the receipt already charged $${p.receiptTip.toFixed(2)}. You'd cover the $${(p.receiptTip - p.chosenTip).toFixed(2)} difference.`;
      case "printed-total-gap":
        return `The receipt total is $${p.printedTotal.toFixed(2)}, but its subtotal, tax and tip add up to $${p.receiptMath.toFixed(2)}. A line may have been misread.`;
    }
  });
}

const SERVICE_CHARGE_TERMS = ["gratuity", "service charge", "service fee", "auto-grat", "auto grat", "autogratuity"];

// ─── Main Wizard Component ────────────────────────────────────────────────────

interface ReceiptWizardProps {
  open: boolean;
  onClose: (receiptId?: string, completed?: boolean) => void;
  initialReceiptId?: string;
}

export default function ReceiptWizard({ open, onClose, initialReceiptId }: ReceiptWizardProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const selfPerson = useSelfPerson();
  const { uploadFile } = useUpload();

  const [step, setStep] = useState(0);
  // Furthest step reached this session: pills up to it stay "finished" and
  // clickable after going back, so you can jump straight forward again.
  const [furthestStep, setFurthestStep] = useState(0);
  useEffect(() => { setFurthestStep(f => Math.max(f, step)); }, [step]);
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [diningFormat, setDiningFormat] = useState<DiningFormat | null>(null);
  const hasInitializedFromReceipt = useRef(false);
  const LAST_STEP = STEP_PILLS.length - 1;
  const selfAddedRef = useRef(false);

  // Step 0 scan state
  const [previewUrl, setPreviewUrl] = useState("");
  const [rotation, setRotation] = useState(0);
  const [isScanning, setIsScanning] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  // Step 2 categorize
  const [isCategorizing, setIsCategorizing] = useState(false);

  // Step 4 assign
  const [assignSheet, setAssignSheet] = useState<{
    label: string; itemIds: string[];
  } | null>(null);
  const [assignPeople, setAssignPeople] = useState<string[]>([]);
  const [assignedQuantities, setAssignedQuantities] = useState<Record<string, number>>({});
  const [isAssigning, setIsAssigning] = useState(false);
  // The message ("Assigned to Sam") holds on the button for a beat before the next item slides in.
  const [justAssigned, setJustAssigned] = useState<string | null>(null);
  const advanceCancelledRef = useRef(false);
  // Sequential auto-advance
  const [autoAdvanceMode, setAutoAdvanceMode] = useState(true);
  const [seqProcessed, setSeqProcessed] = useState<Set<string>>(new Set());
  // Items confirmed or put off in this pass, oldest first, for the sheet's back button.
  const [seqHistory, setSeqHistory] = useState<string[]>([]);
  // Diners added after dishes were already split with the whole table: offer to include them.
  const [lateDiners, setLateDiners] = useState<{ personIds: string[]; itemIds: string[] } | null>(null);
  const [addingLateDiners, setAddingLateDiners] = useState(false);

  // Assign step — full item edit sheet
  // Review step: "+ Add an item to <person>" opens the whole receipt for them.
  const [addItemFor, setAddItemFor] = useState<string | null>(null);
  const [assignEditSheet, setAssignEditSheet] = useState<{ id: string; name: string; quantity: number; price: string; category: string | null; shared: boolean } | null>(null);
  const [assignItemToDelete, setAssignItemToDelete] = useState<string | null>(null);

  // Step 6 review
  const [reviewPersonIdx, setReviewPersonIdx] = useState(0);
  const [reviewedIds, setReviewedIds] = useState<Set<string>>(new Set());
  const [billWarningOpen, setBillWarningOpen] = useState(false);
  const [scanFacts, setScanFacts] = useState<ScanFacts | null>(null);

  // Step 5 tip
  const [tipPct, setTipPct] = useState(20);
  const [tipAmt, setTipAmt] = useState(0);
  const [tipSaving, setTipSaving] = useState(false);

  // Step 7 payer
  const [payerId, setPayerId] = useState<string | null>(null);
  const [venmoInput, setVenmoInput] = useState("");
  const payerSuggestedRef = useRef(false);

  // Header: tab name editing, scanned receipt photo, step pill scroller
  const [editingRestaurantName, setEditingRestaurantName] = useState(false);
  const [editRestaurantValue, setEditRestaurantValue] = useState("");
  const [scannedImageUrl, setScannedImageUrl] = useState<string | null>(null);
  const [showImageDialog, setShowImageDialog] = useState(false);
  const pillScrollerRef = useRef<HTMLDivElement>(null);
  const [pillOverflow, setPillOverflow] = useState({ left: false, right: false });

  // Share step (last)
  const [wizardShareToken, setWizardShareToken] = useState<string | null>(null);
  // Share: adding a missing phone number inline
  // Share: the "Paid by" row, open to change who paid
  const [payerOpen, setPayerOpen] = useState(false);

  // Reset wizard on open
  useEffect(() => {
    if (open) {
      if (initialReceiptId) {
        // Launched from an existing receipt — skip the scan step
        setReceiptId(initialReceiptId);
        setStep(1);
        setFurthestStep(1);
      } else {
        setStep(0);
        setFurthestStep(0);
        setReceiptId(null);
        setPreviewUrl("");
        setRotation(0);
      }
      setPayerId(null);
      setVenmoInput("");
      setWizardShareToken(null);
      setPayerOpen(false);
      setDiningFormat(null);
      hasInitializedFromReceipt.current = false;
      selfAddedRef.current = false;
      payerSuggestedRef.current = false;
      setAutoAdvanceMode(true);
      setSeqProcessed(new Set());
      setSeqHistory([]);
      setLateDiners(null);
      setReviewPersonIdx(0);
      setReviewedIds(new Set());
      setScanFacts(loadScanFacts(initialReceiptId ?? null));
    }
  }, [open, initialReceiptId]);

  // ─── Data queries ────────────────────────────────────────────────────────
  const { data: receipt } = useQuery<Receipt>({
    queryKey: ["/api/receipts", receiptId],
    queryFn: () => apiRequest(`/api/receipts/${receiptId}`, "GET"),
    enabled: !!receiptId,
  });

  const { data: fetchedItems, refetch: refetchItems } = useQuery<ReceiptItem[]>({
    queryKey: ["/api/receipts", receiptId, "items"],
    queryFn: () => apiRequest(`/api/receipts/${receiptId}/items`, "GET"),
    enabled: !!receiptId,
  });

  // The server returns items in no fixed order, and saving one can move it. Keep
  // the order they were first seen in, so the list and "4 of 12" hold still.
  const itemOrder = useRef(new Map<string, number>());
  const items = useMemo(() => {
    const order = itemOrder.current;
    for (const i of fetchedItems ?? []) if (!order.has(i.id)) order.set(i.id, order.size);
    return [...(fetchedItems ?? [])].sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }, [fetchedItems]);

  const { data: receiptPeople = [], isSuccess: receiptPeopleLoaded } = useQuery<Person[]>({
    queryKey: ["/api/receipts", receiptId, "people"],
    queryFn: () => apiRequest(`/api/receipts/${receiptId}/people`, "GET"),
    enabled: !!receiptId,
  });

  const { data: allPeople = [] } = useQuery<RankedPerson[]>({
    queryKey: ["/api/people"],
    enabled: !!receiptId,
  });

  const peopleWithColors = receiptPeople.map((p, i) => ({
    ...p,
    color: PERSON_COLORS[i % PERSON_COLORS.length],
  }));

  const getPersonColor = (pid: string) =>
    peopleWithColors.find(p => p.id === pid)?.color ?? PERSON_COLORS[0];


  // Populate diningFormat and paidBy from saved receipt data (once per open session)
  useEffect(() => {
    if (!open || !receipt || hasInitializedFromReceipt.current) return;
    hasInitializedFromReceipt.current = true;
    // Reopened on an existing receipt: resume at the furthest step reached, with
    // every pill up to it marked done and clickable. Once finished, that's Share.
    if (initialReceiptId) {
      const furthest = receipt.wizardCompletedAt ? LAST_STEP : Math.min(receipt.wizardStep ?? 1, LAST_STEP);
      if (furthest > 1) {
        setStep(furthest);
        setFurthestStep(furthest);
      }
    }
    if (receipt.diningFormat) {
      setDiningFormat(receipt.diningFormat as DiningFormat);
    }
    if (receipt.paidById) {
      setPayerId(receipt.paidById);
      const payer = receiptPeople.find(p => p.id === receipt.paidById)
        || allPeople.find(p => p.id === receipt.paidById);
      if (payer?.venmoUsername) setVenmoInput(payer.venmoUsername);
    }
  }, [open, receipt, receiptPeople, allPeople]);

  // Save the furthest step reached on the receipt, so the wizard can resume there.
  useEffect(() => {
    if (!receiptId || !receipt || furthestStep <= (receipt.wizardStep ?? 0)) return;
    apiRequest(`/api/receipts/${receiptId}`, "PATCH", { wizardStep: furthestStep })
      .then(() => queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId], exact: true }))
      .catch(() => { /* progress is a convenience; never interrupt the wizard over it */ });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [furthestStep, receiptId, receipt?.wizardStep]);

  // Tip: init from receipt when it loads (Step 5)
  useEffect(() => {
    if (!receipt) return;
    const sub = parseFloat(receipt.subtotal) || 0;
    const tip = parseFloat(receipt.tip) || 0;
    if (tip > 0) {
      setTipAmt(tip);
      setTipPct(sub > 0 ? Math.round((tip / sub) * 1000) / 10 : 20);
    } else {
      setTipPct(20);
      setTipAmt(sub * 0.2);
    }
  }, [receipt?.id]);


  const wizardFees = useReceiptFees(receiptId, receipt, items, { quiet: true });

  // ─── Header ───────────────────────────────────────────────────────────────
  const updatePillOverflow = () => {
    const el = pillScrollerRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setPillOverflow(prev => (prev.left === left && prev.right === right ? prev : { left, right }));
  };

  // Keep the current step's pill in view (centered when the row overflows).
  useEffect(() => {
    const el = pillScrollerRef.current;
    if (!el || !open) return;
    const pill = el.querySelector<HTMLElement>(`[data-step-pill="${step}"]`);
    if (pill) {
      const target = pill.offsetLeft - (el.clientWidth - pill.offsetWidth) / 2;
      el.scrollTo({ left: Math.max(0, target), behavior: "smooth" });
    }
    updatePillOverflow();
  }, [step, open]);

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", updatePillOverflow);
    return () => window.removeEventListener("resize", updatePillOverflow);
  }, [open]);

  useEffect(() => {
    if (!receiptId) { setScannedImageUrl(null); return; }
    const stored = sessionStorage.getItem(`scanned_image_${receiptId}`);
    setScannedImageUrl(stored || receipt?.imageUrl || null);
  }, [receiptId, receipt?.imageUrl]);

  const saveRestaurantName = async () => {
    const trimmed = editRestaurantValue.trim();
    if (!trimmed || !receiptId) return;
    try {
      await apiRequest(`/api/receipts/${receiptId}`, "PATCH", { restaurantName: trimmed });
      queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId] });
      queryClient.invalidateQueries({ queryKey: ["/api/receipts"] });
      setEditingRestaurantName(false);
    } catch { toast({ title: "Failed to update restaurant name", variant: "destructive" }); }
  };

  // ─── Step 0: Scan helpers ─────────────────────────────────────────────────
  const getRotatedBase64 = (): Promise<string> =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d")!;
        const scale = scanImageScale(img.width, img.height);
        const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
        if (rotation === 90 || rotation === 270) {
          canvas.width = h; canvas.height = w;
        } else {
          canvas.width = w; canvas.height = h;
        }
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate((rotation * Math.PI) / 180);
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
        resolve(canvas.toDataURL("image/jpeg", SCAN_JPEG_QUALITY).split(",")[1]);
      };
      img.onerror = reject;
      img.src = previewUrl;
    });

  const handleScan = async () => {
    setIsScanning(true);
    try {
      const base64Image = await getRotatedBase64();
      const response = await apiRequest("/api/scan-receipt", "POST", { image: base64Image });

      const sub = response.subtotal || 0;
      const newReceipt: Receipt = await apiRequest("/api/receipts", "POST", {
        restaurantName: response.restaurantName || "Unknown Restaurant",
        subtotal: sub.toFixed(2),
        tax: (response.tax || 0).toFixed(2),
        tip: (response.tip || 0).toFixed(2),
        total: (response.total || 0).toFixed(2),
        fees: (Number(response.fees) || 0).toFixed(2),
        feeLabel: response.feeLabel ?? null,
      });

      if (response.items?.length) {
        for (const item of response.items) {
          await apiRequest(`/api/receipts/${newReceipt.id}/items`, "POST", {
            name: item.name, quantity: item.quantity || 1, price: item.price.toFixed(2),
          });
        }
      }

      const facts: ScanFacts = { receiptTip: Number(response.tip) || 0, printedTotal: Number(response.total) || 0 };
      saveScanFacts(newReceipt.id, facts);
      setScanFacts(facts);

      const rotatedDataUrl = `data:image/jpeg;base64,${base64Image}`;
      trySessionStore(`scanned_image_${newReceipt.id}`, rotatedDataUrl);

      // Upload to storage (best-effort)
      try {
        const bytes = atob(base64Image);
        const arr = new Uint8Array(bytes.length);
        for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
        const file = new File([arr], `receipt-${newReceipt.id}.jpg`, { type: "image/jpeg" });
        const uploaded = await uploadFile(file);
        if (uploaded) {
          await apiRequest(`/api/receipts/${newReceipt.id}`, "PATCH", { imageUrl: uploaded.objectPath });
        }
      } catch { /* silent */ }

      queryClient.invalidateQueries({ queryKey: ["/api/receipts"] });
      setReceiptId(newReceipt.id);

      const ocrtip = response.tip || 0;
      setTipPct(ocrtip > 0 && sub > 0 ? Math.round((ocrtip / sub) * 1000) / 10 : 20);
      setTipAmt(ocrtip > 0 ? ocrtip : sub * 0.2);
      setStep(1);
    } catch (err: any) {
      toast({ title: "Scan failed", description: err.message, variant: "destructive" });
    } finally {
      setIsScanning(false);
    }
  };

  const createManual = async () => {
    setIsScanning(true);
    try {
      const newReceipt: Receipt = await apiRequest("/api/receipts", "POST", {
        restaurantName: "New Receipt", subtotal: "0.00", tax: "0.00", tip: "0.00", total: "0.00",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/receipts"] });
      setReceiptId(newReceipt.id);
      setTipPct(20);
      setTipAmt(0);
      setStep(1);
    } catch (err: any) {
      toast({ title: "Failed", description: err.message, variant: "destructive" });
    } finally {
      setIsScanning(false);
    }
  };

  // ─── Step 2: Categorize ───────────────────────────────────────────────────
  const handleCategorize = async (silent = false) => {
    if (!receiptId) return;
    setIsCategorizing(true);
    try {
      await apiRequest(`/api/receipts/${receiptId}/categorize`, "POST", {});
      await refetchItems();
    } catch (err: any) {
      if (!silent) toast({ title: "Categorization failed", description: err.message, variant: "destructive" });
    } finally {
      setIsCategorizing(false);
    }
  };

  // Auto-categorize silently when the user lands on the Items step (step 1)
  useEffect(() => {
    const alreadyCategorized = items.some(i => i.category);
    if (step === 1 && receiptId && items.length > 0 && !alreadyCategorized && !isCategorizing) {
      handleCategorize(true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, receiptId, items.length]);

  // Auto-add the organizer (their own linked diner record) when entering the Add Diners step
  useEffect(() => {
    if (step !== 2 || !receiptId || !selfPerson || !receiptPeopleLoaded || selfAddedRef.current) return;
    selfAddedRef.current = true;
    if (receiptPeople.some(p => p.id === selfPerson.id)) return;
    addExistingToReceipt(selfPerson.id).then(() =>
      queryClient.invalidateQueries({ queryKey: ["/api/people"] }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, receiptId, selfPerson?.id, receiptPeopleLoaded]);

  // ─── Step 2: Diners ───────────────────────────────────────────────────────
  const addPersonMutation = useMutation({
    mutationFn: async ({ name, phone }: { name: string; phone?: string }) => {
      const person: Person = await apiRequest("/api/people", "POST", { name, phone: phone || null, isRegular: 1 });
      await apiRequest(`/api/receipts/${receiptId}/people`, "POST", { personId: person.id });
      return person;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "people"] });
      queryClient.invalidateQueries({ queryKey: ["/api/people"] });
    },
    onError: (err: any) => toast({ title: "Failed to add person", description: err.message, variant: "destructive" }),
  });

  // Remembers someone who joined after dishes were split with the whole table.
  // The item open right now is left out: they're selected on it directly.
  const noteLateDiner = (personId: string) => {
    const others = receiptPeople.map(p => p.id).filter(id => id !== personId);
    const itemIds = itemsSharedByAll(items, others).map(i => i.id)
      .filter(id => !assignSheet?.itemIds.includes(id));
    setLateDiners(prev => prev
      ? { ...prev, personIds: [...new Set([...prev.personIds, personId])] }
      : itemIds.length > 0 ? { personIds: [personId], itemIds } : null);
  };

  const includeLateDiners = async () => {
    if (!lateDiners) return;
    setAddingLateDiners(true);
    try {
      await Promise.all(items.filter(i => lateDiners.itemIds.includes(i.id)).map(item =>
        apiRequest(`/api/items/${item.id}`, "PATCH", addDinersToItem(item, lateDiners.personIds))));
      setLateDiners(null);
    } catch (err: any) {
      toast({ title: "Couldn't update every item", description: err?.message, variant: "destructive" });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "items"] });
      setAddingLateDiners(false);
    }
  };

  const addExistingToReceipt = async (personId: string) => {
    try {
      await apiRequest(`/api/receipts/${receiptId}/people`, "POST", { personId });
      noteLateDiner(personId);
      queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "people"] });
    } catch { toast({ title: "Failed to add diner", variant: "destructive" }); }
  };

  // The server also unassigns their items and clears them as payer, so refresh those too.
  const removeFromReceipt = async (personId: string) => {
    try {
      await apiRequest(`/api/receipts/${receiptId}/people/${personId}`, "DELETE");
      if (payerId === personId) setPayerId(null);
      setLateDiners(prev => {
        const personIds = prev?.personIds.filter(id => id !== personId) ?? [];
        return prev && personIds.length > 0 ? { ...prev, personIds } : null;
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "people"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "items"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId], exact: true }),
      ]);
    } catch (err: any) {
      toast({ title: "Couldn't remove diner", description: err?.message, variant: "destructive" });
    }
  };

  // ─── Step 4: Assign ───────────────────────────────────────────────────────
  // Someone added from the assign sheet joins the tab and is selected for the open item.
  const selectAddedDiner = async (personId: string) => {
    noteLateDiner(personId);
    await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "people"] });
    setAssignPeople(prev => (prev.includes(personId) ? prev : [...prev, personId]));
    setAssignedQuantities(prev => (Object.keys(prev).length > 0 ? { ...prev, [personId]: 1 } : prev));
  };

  const openAssignSheet = (
    label: string,
    itemIds: string[],
    currentAssignment?: string[],
    currentQuantities?: Record<string, number>,
  ) => {
    const qtys = currentQuantities ?? {};
    const hasSaved = (currentAssignment?.length ?? 0) > 1 &&
      (currentAssignment?.some(pid => (qtys[pid] ?? 0) > 0) ?? false);
    setAssignPeople(currentAssignment ?? []);
    setAssignedQuantities(qtys);
    setAssignSheet({ label, itemIds });
  };

  // Opens one item with its saved assignment, or the format's starting selection
  // (everyone, for food in Family Style). Nothing is saved until it's confirmed.
  const openItemSheet = (item: ReceiptItem) => openAssignSheet(item.name, [item.id],
    initialAssignees(item, diningFormat, peopleWithColors.map(p => p.id)),
    (item.assignedQuantities as Record<string, number>) || {},
  );

  // Tapping a row on the Assign list: open it, then carry on through what's left.
  const openItemFromList = (itemId: string) => {
    const item = items.find(i => i.id === itemId);
    if (!item) return;
    setAutoAdvanceMode(true);
    setSeqProcessed(new Set());
    setSeqHistory([]);
    openItemSheet(item);
  };

  // Tapping a category header: assign what's still open in it, or, when nothing
  // is, change all of it, starting from who's on it now.
  const openCategorySheet = (label: string, catItems: ReceiptItem[]) => {
    const open = catItems.filter(i => !((i.assignedTo as string[]) ?? []).length);
    const targets = open.length > 0 ? open : catItems;
    if (targets.length === 1) { openItemFromList(targets[0].id); return; }
    const start = bulkStart(targets, diningFormat, peopleWithColors.map(p => p.id));
    openAssignSheet(label, targets.map(i => i.id), start.people, start.quantities);
  };

  const saveAssignEdit = useUpdateReceiptItem(receiptId, { quiet: true });
  const deleteAssignEditItem = useDeleteReceiptItem(receiptId, { quiet: true });

  const saveAssignment = async (): Promise<boolean> => {
    if (!assignSheet) return false;
    setIsAssigning(true);
    try {
      const qtys = assignPeople.length === 0 ? {} : assignedQuantities;
      await Promise.all(
        assignSheet.itemIds.map(id =>
          apiRequest(`/api/items/${id}`, "PATCH", { assignedTo: assignPeople, assignedQuantities: qtys })
        )
      );
      await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "items"] });
      return true;
    } catch (err: any) {
      toast({ title: "Assignment failed", description: err.message, variant: "destructive" });
      return false;
    } finally {
      setIsAssigning(false);
    }
  };

  const confirmAssign = async () => {
    if (!assignSheet) return;
    if (assignPeople.length === 0 && autoAdvanceMode) return;
    if (await saveAssignment()) setAssignSheet(null);
  };

  // What's still unassigned, in the order the Assign step goes through it.
  const getSeqItems = (itemList: ReceiptItem[], processed: Set<string>) =>
    walkOrder(itemList).filter(i => !(i.assignedTo as string[])?.length && !processed.has(i.id));

  // Opens the next item in place (no close/reopen), so the sheet can slide the new one in.
  const advanceTo = (processed: Set<string>) => {
    const next = getSeqItems(items, processed)[0];
    if (!next) { setAssignSheet(null); return; }
    openItemSheet(next);
  };

  const confirmAssignAndNext = async () => {
    if (!assignSheet || assignPeople.length === 0 || justAssigned) return;
    const ids = assignSheet.itemIds;
    const who = assignPeople.length === peopleWithColors.length && assignPeople.length > 1
      ? "Assigned to everyone"
      : "Assigned to " + assignPeople.map(pid => firstName(peopleWithColors.find(p => p.id === pid)?.name ?? "")).join(" & ");
    advanceCancelledRef.current = false;
    if (!(await saveAssignment())) return;
    const processed = new Set([...seqProcessed, ...ids]);
    await finishItems(ids, processed, who);
  };

  /** Marks items done, holds the confirmation for a beat, then moves on. */
  const finishItems = async (ids: string[], processed: Set<string>, message: string) => {
    setSeqProcessed(processed);
    setSeqHistory(h => [...h.filter(id => !ids.includes(id)), ...ids]);
    setJustAssigned(message);
    await new Promise(r => setTimeout(r, 450));
    setJustAssigned(null);
    if (!advanceCancelledRef.current) advanceTo(processed);
  };

  /** The rest of this group's items that would also start with everyone. */
  const restForEveryone = (() => {
    if (step !== 4 || !autoAdvanceMode || !diningFormat || assignSheet?.itemIds.length !== 1) return [];
    const current = items.find(i => i.id === assignSheet.itemIds[0]);
    if (!current || !startsWithEveryone(current, diningFormat)) return [];
    return getSeqItems(items, new Set([...seqProcessed, current.id]))
      .filter(i => startsWithEveryone(i, diningFormat) && walkGroup(i) === walkGroup(current));
  })();

  // Saves the open item as it's selected, then splits the rest of the group with everyone.
  const splitRestWithEveryone = async () => {
    if (!assignSheet || assignPeople.length === 0 || justAssigned || isAssigning) return;
    const rest = restForEveryone.map(i => i.id);
    const ids = [...assignSheet.itemIds, ...rest];
    advanceCancelledRef.current = false;
    if (!(await saveAssignment())) return;
    setIsAssigning(true);
    try {
      const everyone = peopleWithColors.map(p => p.id);
      await Promise.all(rest.map(id =>
        apiRequest(`/api/items/${id}`, "PATCH", { assignedTo: everyone, assignedQuantities: {} })));
    } catch (err: any) {
      toast({ title: "Couldn't split every item", description: err?.message, variant: "destructive" });
      return;
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "items"] });
      setIsAssigning(false);
    }
    await finishItems(ids, new Set([...seqProcessed, ...ids]), `${ids.length} items assigned`);
  };

  // Back to the item before this one, showing what was saved for it.
  const previousItem = items.find(i => i.id === seqHistory[seqHistory.length - 1]);
  const backToPreviousItem = () => {
    if (!previousItem || justAssigned || isAssigning) return;
    setSeqHistory(h => h.slice(0, -1));
    setSeqProcessed(prev => new Set([...prev].filter(id => id !== previousItem.id)));
    openItemSheet(previousItem);
  };

  // "Assign 3 remaining": another pass over whatever has no one on it.
  const assignRemaining = () => {
    const next = getSeqItems(items, new Set())[0];
    if (next) openItemFromList(next.id);
  };

  const skipAndNext = () => {
    if (!assignSheet || justAssigned) return;
    const ids = assignSheet.itemIds;
    const processed = new Set([...seqProcessed, ...ids]);
    setSeqProcessed(processed);
    setSeqHistory(h => [...h.filter(id => !ids.includes(id)), ...ids]);
    advanceTo(processed);
  };

  /** Opens the assign sheet for one item from the review step (not the auto-advance flow), optionally adding someone. */
  const openReviewAssign = (item: ReceiptItem, addPersonId?: string) => {
    const assignedTo = (item.assignedTo as string[]) || [];
    const quantities = { ...((item.assignedQuantities as Record<string, number>) || {}) };
    const hasQuantities = assignedTo.some(pid => (quantities[pid] ?? 0) > 0);
    const people = addPersonId && !assignedTo.includes(addPersonId) ? [...assignedTo, addPersonId] : assignedTo;
    if (hasQuantities && addPersonId && !(addPersonId in quantities)) quantities[addPersonId] = 1;
    setAutoAdvanceMode(false);
    openAssignSheet(item.name, [item.id], people, hasQuantities ? quantities : undefined);
  };

  // From a review suggestion ("+ Riptide" under Sam's low total): an unclaimed item goes straight to them.
  const giveUnclaimedItem = async (item: ReceiptItem, personId: string) => {
    try {
      await apiRequest(`/api/items/${item.id}`, "PATCH", { assignedTo: [personId], assignedQuantities: {} });
      await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "items"] });
    } catch (err: any) {
      toast({ title: "Couldn't assign item", description: err?.message, variant: "destructive" });
    }
  };

  // From "+ Add an item to Sam": an unassigned item goes straight to Sam; anything
  // else opens the assign sheet with Sam added, to share it or move it.
  const pickItemForPerson = async (item: ReceiptItem) => {
    if (!addItemFor) return;
    const assignedTo = (item.assignedTo as string[]) || [];
    if (assignedTo.length === 0) {
      try {
        await apiRequest(`/api/items/${item.id}`, "PATCH", { assignedTo: [addItemFor], assignedQuantities: {} });
        await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "items"] });
      } catch (err: any) {
        toast({ title: "Couldn't assign item", description: err?.message, variant: "destructive" });
      }
      return;
    }
    const personId = addItemFor;
    setAddItemFor(null);
    openReviewAssign(item, personId);
  };

  // Close the assign sheet if its item was deleted or turned into a fee from "Edit item".
  useEffect(() => {
    setSeqHistory(h => (h.every(id => items.some(i => i.id === id)) ? h : h.filter(id => items.some(i => i.id === id))));
    if (assignSheet && assignSheet.itemIds.some(id => !items.some(i => i.id === id))) setAssignSheet(null);
  }, [assignSheet, items]);

  // ─── Step 5: Tip save ─────────────────────────────────────────────────────
  const saveTip = async () => {
    if (!receiptId || !receipt) return;
    setTipSaving(true);
    try {
      const sub = parseFloat(receipt.subtotal) || 0;
      const tax = parseFloat(receipt.tax) || 0;
      const fees = parseFloat(receipt.fees ?? "0") || 0;
      await apiRequest(`/api/receipts/${receiptId}`, "PATCH", {
        tip: tipAmt.toFixed(2),
        total: (sub + fees + tax + tipAmt).toFixed(2),
      });
      await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId] });
    } catch { toast({ title: "Failed to save tip", variant: "destructive" }); }
    finally { setTipSaving(false); }
  };

  // ─── Share step (last) ────────────────────────────────────────────────────
  const generateWizardShareMutation = useMutation({
    mutationFn: () => apiRequest(`/api/receipts/${receiptId}/generate-share-token`, "POST", {}),
    onSuccess: (data: { shareToken: string }) => setWizardShareToken(data.shareToken),
    onError: (error: any) => {
      toast({ title: "Failed to generate share link", description: error.message, variant: "destructive" });
    },
  });

  useEffect(() => {
    if (step !== LAST_STEP || !receiptId || wizardShareToken || generateWizardShareMutation.isPending) return;
    generateWizardShareMutation.mutate();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, receiptId]);

  // ─── Share step: who paid ─────────────────────────────────────────────────
  // The organizer's linked diner record, when they're on this tab.
  const selfPersonId = selfPerson && peopleWithColors.some(p => p.id === selfPerson.id) ? selfPerson.id : null;

  // Usually whoever is running the wizard paid, so pre-select them once (never
  // over a payer that was already saved or picked).
  // Saved straight away: there's no later step to save it on, and the share
  // messages name the payer.
  useEffect(() => {
    if (step !== LAST_STEP || payerSuggestedRef.current || !receipt || peopleWithColors.length === 0) return;
    payerSuggestedRef.current = true;
    if (payerId || receipt.paidById) return;
    if (!selfPersonId) { setPayerOpen(true); return; }
    const self = peopleWithColors.find(p => p.id === selfPersonId);
    choosePayer(selfPersonId, self?.venmoUsername ?? "");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, receipt, selfPersonId, peopleWithColors.length]);

  const savePayerAs = async (id: string | null, venmo: string) => {
    if (!receiptId || !id) return;
    try {
      const username = venmo.trim().replace("@", "");
      const current = peopleWithColors.find(p => p.id === id)?.venmoUsername ?? "";
      if (username && username !== current) {
        await apiRequest(`/api/people/${id}`, "PATCH", { venmoUsername: username });
      }
      await apiRequest(`/api/receipts/${receiptId}`, "PATCH", { paidById: id });
      await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId] });
      await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "people"] });
    } catch { /* ignore */ }
  };
  const savePayer = () => savePayerAs(payerId, venmoInput);
  const choosePayer = (id: string, venmo: string) => {
    setPayerId(id);
    setVenmoInput(venmo);
    savePayerAs(id, venmo);
  };

  // ─── Format step: pre-select the suggested format ─────────────────────────
  useEffect(() => {
    if (step !== 3 || diningFormat || !receiptId) return;
    const suggestion = suggestFormat(items, peopleWithColors.length);
    if (!suggestion) return;
    setDiningFormat(suggestion.format);
    apiRequest(`/api/receipts/${receiptId}`, "PATCH", { diningFormat: suggestion.format }).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, receiptId, items.length, peopleWithColors.length]);

  // ─── Auto-advance: open the next unassigned item when no sheet is open ───
  useEffect(() => {
    if (step !== 4 || !autoAdvanceMode || assignSheet) return;
    // The format decides who starts selected, so wait for it to load
    if (!diningFormat) return;
    if (items.length === 0 || peopleWithColors.length === 0) return;

    const seq = getSeqItems(items, seqProcessed);
    if (seq.length === 0) return;
    openItemSheet(seq[0]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, autoAdvanceMode, diningFormat, items, assignSheet, seqProcessed, peopleWithColors.length]);

  // Review: keep the current diner's pill in view as the review moves along the row
  const reviewPillsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (step !== 6) return;
    const pill = reviewPillsRef.current?.querySelector<HTMLElement>(`[data-testid="button-review-tab-${reviewPersonIdx}"]`);
    pill?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }, [step, reviewPersonIdx]);

  // ─── Navigation ───────────────────────────────────────────────────────────
  const handleNext = async () => {
    if (step === 6) {
      // Walk through each diner before leaving the review, so a $0.43 total
      // gets looked at instead of skipped.
      const current = peopleWithColors[reviewPersonIdx];
      const reviewed = new Set(reviewedIds);
      if (current) reviewed.add(current.id);
      setReviewedIds(reviewed);
      const remaining = peopleWithColors.findIndex((p, i) => i !== reviewPersonIdx && !reviewed.has(p.id));
      if (remaining !== -1 && nextUnreviewedIdx !== -1) {
        setReviewPersonIdx(nextUnreviewedIdx);
        return;
      }
      if (!billOk) { setBillWarningOpen(true); return; }
    }
    if (step === LAST_STEP) {
      await savePayer();
      // First full run-through: the receipt page's main action becomes "Share with diners".
      if (receiptId && !receipt?.wizardCompletedAt) {
        try {
          await apiRequest(`/api/receipts/${receiptId}`, "PATCH", { wizardCompletedAt: new Date().toISOString() });
          await queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId], exact: true });
        } catch { /* still let them out; it'll be marked next time they finish */ }
      }
      onClose(receiptId ?? undefined, true);
      return;
    }
    goToStep(step + 1);
  };

  /** Moves to another step, saving the tip/payer when leaving those steps (back, pills and Next alike). */
  const goToStep = (target: number) => {
    if (target === step) return;
    if (step === 5) saveTip(); // fire-and-forget — don't block step transition
    if (step === LAST_STEP) savePayer(); // fire-and-forget — don't block step transition
    setStep(target);
  };

  const nextDisabled = (() => {
    if (step === 0) return !previewUrl || isScanning;
    if (step === 2) return addPersonMutation.isPending;
    if (step === 3) return !diningFormat;
    return false;
  })();

  // Items step: the button says whether the scan checks out against the receipt.
  const itemsSubtotal = parseFloat(receipt?.subtotal ?? "0") || 0;
  const itemsCheck: "match" | "off" | null = step !== 1 || items.length === 0 || itemsSubtotal <= 0
    ? null : reconcileItems(items, itemsSubtotal).matches ? "match" : "off";

  if (!open) return null;

  // ─── Derived data for steps ───────────────────────────────────────────────
  const sub = parseFloat(receipt?.subtotal ?? "0") || 0;
  const tax = parseFloat(receipt?.tax ?? "0") || 0;
  const fees = parseFloat(receipt?.fees ?? "0") || 0;
  const feeLabel = receipt?.feeLabel || "Fees";
  const hasCategoryData = items.some(i => i.category);
  const hasServiceCharge = items.some(i =>
    SERVICE_CHARGE_TERMS.some(term => i.name.toLowerCase().includes(term))
  );
  const assignedCount = items.filter(i => (i.assignedTo as string[])?.length > 0).length;
  // Assign step: how many items still need someone (0 elsewhere, or with no diners to pick).
  const toAssignNow = step === 4 && peopleWithColors.length > 0 ? items.length - assignedCount : 0;

  // Assign sheet: where the open item sits, and whether it starts a new group.
  const sheetItem = step === 4 && assignSheet?.itemIds.length === 1 ? items.find(i => i.id === assignSheet.itemIds[0]) : undefined;
  const sheetPosition = sheetItem ? walkPosition(items, sheetItem.id) : null;
  const GROUP_LABELS = { food: "Food", drinks: "Drinks", other: hasCategoryData ? "Other items" : "Item" };
  const startsNewGroup = autoAdvanceMode && !!sheetItem && !!previousItem && walkGroup(previousItem) !== walkGroup(sheetItem);
  const lateDinerNames = (lateDiners?.personIds ?? []).map(id => receiptPeople.find(p => p.id === id)?.name).filter((n): n is string => !!n).map(firstName).join(" & ");

  // Review (step 6): uses the tip chosen on step 5 (tipAmt), not receipt.tip,
  // which is still the pre-save value while saveTip is in flight.
  const reviewTotals = getPersonTotals(items, { subtotal: sub, tax, tip: tipAmt, fees });
  const billCheck = checkBill(items, {
    subtotal: sub, tax, tip: tipAmt, fees,
    receiptTip: scanFacts?.receiptTip, printedTotal: scanFacts?.printedTotal,
  });
  const billOk = billLooksRight(billCheck);
  const itemsOffSubtotal = items.length > 0 && !reconcileItems(items, sub).matches;
  const lowTotalIds = findLowTotals(reviewTotals, peopleWithColors.map(p => p.id));
  const nextUnreviewedIdx = (() => {
    const n = peopleWithColors.length;
    for (let k = 1; k <= n; k++) {
      const i = (reviewPersonIdx + k) % n;
      if (!reviewedIds.has(peopleWithColors[i].id)) return i;
    }
    return -1;
  })();

  return (
    <div className="fixed inset-0 z-50 bg-background flex flex-col" data-testid="wizard-overlay">

      {/* ── Header ── */}
      <div className="flex-shrink-0 px-4 pt-safe-top pt-4 pb-2 border-b bg-card">
        <div className="flex items-start justify-between gap-2 mb-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-lg font-bold leading-tight">{STEP_LABELS[step]}</h1>
              {step === 4 && items.length > 0 && (
                <span className={`flex-shrink-0 flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${assignedCount === items.length ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400" : "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-500"}`}>
                  {assignedCount === items.length
                    ? <><Check className="h-3 w-3" /> Done</>
                    : `${assignedCount}/${items.length}`}
                </span>
              )}
            </div>
            {/* Tab name: secondary context, tap to rename */}
            {receiptId && receipt && (
              <button
                className="mt-0.5 flex items-center gap-1 max-w-full text-xs text-muted-foreground hover:text-foreground transition-colors rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => { setEditRestaurantValue(receipt.restaurantName ?? ""); setEditingRestaurantName(true); }}
                data-testid="button-edit-restaurant-name"
              >
                <span className="truncate">{receipt.restaurantName || "Unknown Restaurant"}</span>
                <Pencil className="h-2.5 w-2.5 flex-shrink-0" />
              </button>
            )}
          </div>
          <div className="flex items-center flex-shrink-0 -mr-2">
            {scannedImageUrl && step > 0 && (
              <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setShowImageDialog(true)} aria-label="View receipt photo" data-testid="button-view-scanned-image">
                <ImageIcon className="h-4 w-4 text-muted-foreground" />
              </Button>
            )}
            {receiptId && (
              <Button size="sm" variant="ghost" onClick={() => onClose(receiptId)} className="text-xs text-link" data-testid="button-exit-wizard">
                Exit to receipt
              </Button>
            )}
          </div>
        </div>
        {/* Step pills double as the progress indicator: no scrollbar; a fade + chevron on the clipped edge hints there's more */}
        <div className="relative">
          <div
            ref={pillScrollerRef}
            onScroll={updatePillOverflow}
            className="relative flex gap-1.5 overflow-x-auto scrollbar-hide"
          >
            {STEP_PILLS.map((pill, i) => (
              i !== step && i <= furthestStep ? (
                <button
                  key={pill}
                  onClick={() => goToStep(i)}
                  className="flex-shrink-0 flex items-center gap-1 text-xs px-2.5 py-1 rounded-full font-medium bg-primary/20 text-primary hover:bg-primary/35 transition-colors"
                  data-testid={`wizard-step-pill-${i}`}
                  data-step-pill={i}
                >
                  <Check className="h-3 w-3 flex-shrink-0" />{pill}
                </button>
              ) : (
                <span
                  key={pill}
                  className={`flex-shrink-0 text-xs px-2.5 py-1 rounded-full font-medium ${i === step ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}
                  data-testid={`wizard-step-pill-${i}`}
                  data-step-pill={i}
                  aria-current={i === step ? "step" : undefined}
                >
                  {pill}
                </span>
              )
            ))}
          </div>
          {pillOverflow.left && (
            <div className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-card to-transparent" />
          )}
          {pillOverflow.right && (
            <div className="pointer-events-none absolute inset-y-0 right-0 w-10 flex items-center justify-end bg-gradient-to-l from-card via-card/80 to-transparent">
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            </div>
          )}
        </div>
      </div>

      {/* ── Step Content ── */}
      <div className="flex-1 overflow-y-auto">

        {/* ────────────────────────────── STEP 0: SCAN ────────────────────────────── */}
        {step === 0 && (
          <div className="p-4 space-y-4">
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" data-testid="input-camera"
              onChange={e => { const f = e.target.files?.[0]; if (f) { setPreviewUrl(URL.createObjectURL(f)); setRotation(0); } }} />
            <input ref={uploadRef} type="file" accept="image/*" className="hidden" data-testid="input-upload"
              onChange={e => { const f = e.target.files?.[0]; if (f) { setPreviewUrl(URL.createObjectURL(f)); setRotation(0); } }} />

            {!previewUrl ? (
              <Card>
                <CardContent className="p-6 space-y-3">
                  <Button className="w-full h-14" onClick={() => cameraRef.current?.click()} data-testid="button-take-photo">
                    <Camera className="h-5 w-5 mr-2" /> Take Photo
                  </Button>
                  <Button variant="outline" className="w-full h-14" onClick={() => uploadRef.current?.click()} data-testid="button-upload-image">
                    <Upload className="h-5 w-5 mr-2" /> Upload Image
                  </Button>
                  <div className="relative">
                    <div className="absolute inset-0 flex items-center"><div className="w-full border-t" /></div>
                    <div className="relative flex justify-center text-xs uppercase"><span className="bg-card px-2 text-muted-foreground">or</span></div>
                  </div>
                  <Button variant="ghost" className="w-full text-link" onClick={createManual} disabled={isScanning} data-testid="button-manual-entry">
                    {isScanning ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
                    Enter manually
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <Card>
                <CardContent className="p-4 space-y-3">
                  <div className="relative rounded-lg overflow-hidden bg-muted">
                    <img src={previewUrl} alt="Receipt" className={`w-full max-h-80 object-contain transition-[transform,opacity] duration-300 ${isScanning ? "opacity-40" : ""}`} style={{ transform: `rotate(${rotation}deg)` }} data-testid="img-receipt-preview" />
                    {/* While the scan runs: say what's happening, so the wait reads as progress */}
                    {isScanning && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center p-4" aria-live="polite" data-testid="overlay-scanning">
                        <Loader2 className="h-8 w-8 animate-spin text-primary" />
                        <p className="text-sm font-semibold">Reading your receipt…</p>
                        <p className="text-xs text-muted-foreground">Finding items, tax and tip. This takes a few seconds.</p>
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-center gap-3">
                    <Button size="icon" variant="outline" onClick={() => setRotation(r => (r - 90 + 360) % 360)} disabled={isScanning} data-testid="button-rotate-left"><RotateCcw className="h-4 w-4" /></Button>
                    <span className="text-sm text-muted-foreground w-16 text-center">{rotation === 0 ? "Portrait" : `${rotation}°`}</span>
                    <Button size="icon" variant="outline" onClick={() => setRotation(r => (r + 90) % 360)} disabled={isScanning} data-testid="button-rotate-right"><RotateCw className="h-4 w-4" /></Button>
                  </div>
                  <div className="flex gap-2">
                    <Button variant="outline" className="flex-1" onClick={() => { setPreviewUrl(""); setRotation(0); }} disabled={isScanning} data-testid="button-retake">Retake</Button>
                  </div>
                </CardContent>
              </Card>
            )}
            <div className="text-xs text-muted-foreground space-y-1 px-1">
              <p className="font-medium text-foreground">Tips for best results</p>
              <p>• Lay the receipt flat with good lighting</p>
              <p>• Include the entire receipt in the frame</p>
              <p>• Avoid shadows and glare</p>
            </div>
          </div>
        )}

        {/* ────────────────────────────── STEP 1: ITEMS + CATEGORIES ────────────────────────────── */}
        {step === 1 && (
          <ReviewItemsStep
            receiptId={receiptId!}
            items={items}
            receipt={receipt}
            onEditItem={(item) => setAssignEditSheet({ id: item.id, name: item.name, quantity: item.quantity ?? 1, price: item.price, category: item.category ?? null, shared: !!item.shared })}
            isCategorizing={isCategorizing}
            scanFacts={scanFacts}
          />
        )}

        {/* ────────────────────────────── STEP 3: FORMAT ────────────────────────────── */}
        {step === 3 && (() => {
          const formats = [
            {
              id: "family" as DiningFormat,
              icon: Utensils,
              label: "Family Style",
              description: "Food starts split with everyone. You pick who had each drink.",
            },
            {
              id: "courses" as DiningFormat,
              icon: Layers,
              label: "Coursed",
              description: "Apps & desserts start split with everyone. You pick who had each entrée and drink.",
            },
            {
              id: "mixed" as DiningFormat,
              icon: Shuffle,
              label: "Item by item",
              description: "Assign each item to whoever had it.",
            },
          ];
          const suggestion = suggestFormat(items, peopleWithColors.length);
          const ASSIGN_NOUNS: Record<string, [string, string]> = {
            appetizer: ["app", "apps"], meal: ["entrée", "entrées"], drink: ["drink", "drinks"],
            dessert: ["dessert", "desserts"], other: ["other item", "other items"], __none__: ["item", "items"],
          };
          const ASSIGN_ORDER = ["meal", "drink", "appetizer", "dessert", "other", "__none__"];
          const describePlan = (fmt: DiningFormat) => {
            const plan = planFormat(items, fmt);
            const parts = ASSIGN_ORDER.filter(k => plan.toAssign[k]).map(k => {
              const count = plan.toAssign[k];
              return `${count} ${ASSIGN_NOUNS[k][count === 1 ? 0 : 1]}`;
            });
            const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} & ${parts[parts.length - 1]}` : parts[0];
            return {
              shared: plan.sharedIds.length > 0 ? `${plan.sharedIds.length} ${plan.sharedIds.length === 1 ? "starts" : "start"} with everyone` : null,
              assign: plan.toAssignCount > 0 ? `you pick for ${list}` : "just confirm each one",
            };
          };
          return (
            <div className="p-4 space-y-3">
              {suggestion && (
                <div className="flex items-start gap-2 text-sm" data-testid="text-format-suggestion">
                  <Sparkles className="h-4 w-4 text-primary flex-shrink-0 mt-0.5" />
                  <p>
                    <span className="font-medium">{formats.find(f => f.id === suggestion.format)!.label}</span>
                    <span className="text-muted-foreground"> looks right: {suggestion.reason}.</span>
                  </p>
                </div>
              )}
              {formats.map(fmt => {
                const Icon = fmt.icon;
                const selected = diningFormat === fmt.id;
                const isSuggested = suggestion?.format === fmt.id;
                const plan = describePlan(fmt.id);
                return (
                  <button
                    key={fmt.id}
                    type="button"
                    onClick={() => {
                      setDiningFormat(fmt.id);
                      if (receiptId) {
                        apiRequest(`/api/receipts/${receiptId}`, "PATCH", { diningFormat: fmt.id });
                      }
                    }}
                    className={`w-full rounded-lg border-2 flex items-start gap-3 p-3.5 text-left transition-colors ${selected ? "border-primary bg-primary/5" : "border-border hover-elevate"}`}
                    data-testid={`button-format-${fmt.id}`}
                    aria-pressed={selected}
                  >
                    <div className={`h-10 w-10 rounded-full flex items-center justify-center flex-shrink-0 ${selected ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                      <Icon className="h-5 w-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className={`text-sm font-semibold ${selected ? "text-primary" : ""}`}>{fmt.label}</p>
                        {isSuggested && (
                          <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-primary/15 text-primary">Suggested</span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5">{fmt.description}</p>
                      {items.length > 0 && (
                        <p className="text-xs font-medium mt-1.5" data-testid={`text-format-plan-${fmt.id}`}>
                          {plan.shared ? `${plan.shared} · ${plan.assign}` : plan.assign.charAt(0).toUpperCase() + plan.assign.slice(1)}
                        </p>
                      )}
                    </div>
                    {selected && <CheckCircle2 className="h-5 w-5 text-primary flex-shrink-0" />}
                  </button>
                );
              })}
            </div>
          );
        })()}

        {/* ────────────────────────────── STEP 2: DINERS ────────────────────────────── */}
        {step === 2 && (
          <DinersStep
            onTab={peopleWithColors}
            allPeople={allPeople}
            adding={addPersonMutation.isPending}
            onAddNew={async (name, phone) => {
              const person = await addPersonMutation.mutateAsync({ name, phone });
              noteLateDiner(person.id);
            }}
            onAddExisting={addExistingToReceipt}
            onRemove={removeFromReceipt}
            itemCountFor={personId => items.filter(i => ((i.assignedTo as string[]) ?? []).includes(personId)).length}
          />
        )}

        {/* ────────────────────────────── STEP 4: ASSIGN ────────────────────────────── */}
        {step === 4 && (
          <div className="p-4 space-y-4">
            {peopleWithColors.length === 0 && (
              <p className="text-sm text-muted-foreground text-center py-4">Go back and add diners first.</p>
            )}

            {/* Category sections */}
            {hasCategoryData ? (
              <Card>
                <CardContent className="p-0">
                  {(["appetizer", "meal", "dessert", "other", "drink"] as const).map(cat => {
                    const catItems = items.filter(i => i.category === cat);
                    if (catItems.length === 0) return null;
                    const catAssigned = catItems.filter(i => (i.assignedTo as string[])?.length > 0).length;
                    return (
                      <AssignCategorySection key={cat} label={CAT_LABELS[cat]} items={catItems} assigned={catAssigned}
                        peopleWithColors={peopleWithColors} getPersonColor={getPersonColor}
                        onAssignAll={() => openCategorySheet(CAT_LABELS[cat], catItems)}
                        onAssignItem={openItemFromList}
                        onEditItem={(item) => setAssignEditSheet({ id: item.id, name: item.name, quantity: item.quantity ?? 1, price: item.price, category: item.category ?? null, shared: !!item.shared })} />
                    );
                  })}
                  {/* Unassigned/uncategorized */}
                  {items.filter(i => !i.category).length > 0 && (
                    <AssignCategorySection label="Other Items" items={items.filter(i => !i.category)}
                      assigned={items.filter(i => !i.category && (i.assignedTo as string[])?.length > 0).length}
                      peopleWithColors={peopleWithColors} getPersonColor={getPersonColor}
                      onAssignAll={() => openCategorySheet("Other Items", items.filter(i => !i.category))}
                      onAssignItem={openItemFromList}
                      onEditItem={(item) => setAssignEditSheet({ id: item.id, name: item.name, quantity: item.quantity ?? 1, price: item.price, category: item.category ?? null, shared: !!item.shared })} />
                  )}
                </CardContent>
              </Card>
            ) : (
              <Card>
                <CardContent className="p-0">
                  <AssignCategorySection label="All Items" items={items} assigned={assignedCount}
                    peopleWithColors={peopleWithColors} getPersonColor={getPersonColor}
                    onAssignAll={() => openCategorySheet("All Items", items)}
                    onAssignItem={openItemFromList}
                    onEditItem={(item) => setAssignEditSheet({ id: item.id, name: item.name, quantity: item.quantity ?? 1, price: item.price, category: item.category ?? null, shared: !!item.shared })} />
                </CardContent>
              </Card>
            )}
          </div>
        )}

        {/* ────────────────────────────── STEP 5: TIP ────────────────────────────── */}
        {step === 5 && (
          <div className="p-4 space-y-4">
            {(scanFacts?.receiptTip ?? 0) > 0 && (
              <div className="flex items-start gap-3 p-3 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800" data-testid="note-receipt-gratuity">
                <Sparkles className="h-4 w-4 text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-blue-800 dark:text-blue-200">
                  <strong>This receipt already includes a ${scanFacts!.receiptTip.toFixed(2)} tip</strong>
                  {sub > 0 && <> ({Math.round((scanFacts!.receiptTip / sub) * 100)}%)</>}. It's filled in below. Only change it if the restaurant didn't actually charge it.
                </p>
              </div>
            )}
            {hasServiceCharge && !((scanFacts?.receiptTip ?? 0) > 0) && (
              <div className="flex items-start gap-3 p-3 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800">
                <AlertTriangle className="h-4 w-4 text-amber-600 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">Service charge detected</p>
                  <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">A service charge or gratuity may already be included. Double-check before adding a tip on top.</p>
                </div>
              </div>
            )}

            <TipCalculator
              subtotal={sub}
              tipPercentage={tipPct}
              tipAmount={tipAmt}
              onTipPercentageChange={setTipPct}
              onTipAmountChange={setTipAmt}
              receiptTip={scanFacts?.receiptTip ?? 0}
            />

            {/* Summary */}
            <Card>
              <CardContent className="p-4 space-y-2">
                <div className="flex justify-between text-sm"><span className="text-muted-foreground">Subtotal</span><span>${sub.toFixed(2)}</span></div>
                {fees > 0 && <div className="flex justify-between gap-3 text-sm"><span className="text-muted-foreground min-w-0">{feeLabel}</span><span className="flex-shrink-0">${fees.toFixed(2)}</span></div>}
                <div className="flex justify-between text-sm"><span className="text-muted-foreground">Tax</span><span>${tax.toFixed(2)}</span></div>
                <div className="flex justify-between text-sm"><span className="text-muted-foreground">Tip ({Math.round(tipPct)}%)</span><span>${tipAmt.toFixed(2)}</span></div>
                <div className="flex justify-between font-semibold border-t pt-2 mt-1"><span>Total</span><span>${(sub + fees + tax + tipAmt).toFixed(2)}</span></div>
              </CardContent>
            </Card>

          </div>
        )}

        {/* ────────────────────────────── STEP 6: REVIEW ────────────────────────────── */}
        {step === 6 && (() => {
          const currentPerson = peopleWithColors[reviewPersonIdx] ?? peopleWithColors[0];

          if (!currentPerson) {
            return (
              <div className="p-4 flex flex-col items-center justify-center gap-3 text-muted-foreground">
                <Users className="h-8 w-8" />
                <p className="text-sm">Go back and add diners first.</p>
              </div>
            );
          }

          const currentTotals = reviewTotals.get(currentPerson.id) ?? { subtotal: 0, fees: 0, tax: 0, tip: 0, total: 0 };
          const personItems = items.filter(i =>
            (i.assignedTo as string[])?.includes(currentPerson.id)
          );
          const isLow = lowTotalIds.has(currentPerson.id) || personItems.length === 0;
          const problemLines = describeBillProblems(billCheck);
          const unassignedItems = items.filter(i => !((i.assignedTo as string[]) ?? []).length);

          return (
            <div className="p-4 space-y-4">
              {/* Bill check: what diners will pay vs what the bill was */}
              <div
                className={`rounded-lg border p-3 space-y-2 ${billOk
                  ? "bg-green-50 border-green-200 dark:bg-green-950/30 dark:border-green-800"
                  : "bg-red-50 border-red-200 dark:bg-red-950/40 dark:border-red-800"}`}
                data-testid="card-bill-check"
              >
                <div className="flex items-center gap-2">
                  {billOk
                    ? <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400 flex-shrink-0" />
                    : <AlertTriangle className="h-4 w-4 text-red-600 dark:text-red-400 flex-shrink-0" />}
                  <p className={`text-sm font-semibold ${billOk ? "text-green-800 dark:text-green-200" : "text-red-800 dark:text-red-200"}`}>
                    {billOk
                      ? "Everyone's totals add up to the bill"
                      : billCheck.shortfall >= 0.01
                        ? `You'd be short $${billCheck.shortfall.toFixed(2)}`
                        : "Something doesn't match the receipt"}
                  </p>
                </div>
                {/* Nothing flagged: no need to tap through every diner */}
                {billOk && lowTotalIds.size === 0 && peopleWithColors.length > 1 && peopleWithColors.every(p => (reviewTotals.get(p.id)?.total ?? 0) > 0) && peopleWithColors.some(p => !reviewedIds.has(p.id)) && (
                  <button type="button"
                    onClick={() => { setReviewedIds(new Set(peopleWithColors.map(p => p.id))); goToStep(LAST_STEP); }}
                    className="text-sm font-medium text-link"
                    data-testid="button-review-all-good">
                    All look right · skip to Share
                  </button>
                )}
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <p className="text-muted-foreground">Charged to diners</p>
                    <p className="text-base font-semibold tabular-nums" data-testid="text-charged-total">${billCheck.chargedTotal.toFixed(2)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">{scanFacts?.printedTotal ? "Bill (from receipt)" : "Bill total"}</p>
                    <p className="text-base font-semibold tabular-nums" data-testid="text-bill-total">${billCheck.billTotal.toFixed(2)}</p>
                  </div>
                </div>
                {problemLines.length > 0 && (
                  <ul className="space-y-1 text-xs text-red-800 dark:text-red-200 list-disc pl-4" data-testid="list-bill-problems">
                    {problemLines.map(line => <li key={line}>{line}</li>)}
                  </ul>
                )}
                {itemsOffSubtotal && (
                  <button type="button" onClick={() => goToStep(1)} className="text-sm font-medium text-link" data-testid="button-review-find-mismatch">
                    Items don't add up to the subtotal. Show me where
                  </button>
                )}
                {unassignedItems.length > 0 && (
                  <div className="flex flex-wrap gap-1.5" data-testid="container-unassigned-items">
                    {unassignedItems.map(item => (
                      <button key={item.id} type="button" onClick={() => openReviewAssign(item)}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-full border border-red-300 dark:border-red-700 bg-background text-xs font-medium hover-elevate active-elevate-2"
                        data-testid={`button-assign-unassigned-${item.id}`}>
                        <UserPlus className="h-3 w-3" /> Assign {item.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Person pill tab bar: reviewed diners get a tinted fill and a check, like the step pills */}
              <div ref={reviewPillsRef} className="-mx-4 px-4 overflow-x-auto scrollbar-hide">
                <div className="flex gap-2 min-w-max pb-0.5">
                  {peopleWithColors.map((p, i) => {
                    const active = i === reviewPersonIdx;
                    const done = reviewedIds.has(p.id);
                    const flagged = lowTotalIds.has(p.id);
                    return (
                      <button key={p.id} type="button" onClick={() => setReviewPersonIdx(i)}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium border transition-colors flex-shrink-0 whitespace-nowrap ${active ? "text-white border-transparent" : done ? "border-transparent text-foreground hover-elevate" : "border-border text-foreground hover-elevate"}`}
                        style={active
                          ? { backgroundColor: p.color, borderColor: p.color }
                          : done ? { backgroundColor: `color-mix(in srgb, ${p.color} 22%, transparent)` } : undefined}
                        data-testid={`button-review-tab-${i}`}
                        data-reviewed={done || undefined}>
                        {done
                          ? <Check className="h-3.5 w-3.5 flex-shrink-0" style={active ? undefined : { color: p.color }} strokeWidth={3} />
                          : !active && <div className="w-3.5 h-3.5 rounded-full flex-shrink-0" style={{ backgroundColor: p.color }} />}
                        {p.name}
                        {flagged && <AlertTriangle className={`h-3.5 w-3.5 flex-shrink-0 ${active ? "text-white" : "text-amber-500"}`} />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Person bill card: laid out like the receipt summary, total at the bottom */}
              <Card>
                <CardContent className="p-0">
                  {isLow && (
                    <div className="flex items-start gap-2 m-4 mb-0 p-2.5 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800" data-testid="warning-low-total">
                      <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
                      <div className="space-y-2 min-w-0">
                        <p className="text-xs text-amber-800 dark:text-amber-200">
                          {personItems.length === 0
                            ? `${firstName(currentPerson.name)} isn't charged for anything. Missing an item?`
                            : `${firstName(currentPerson.name)}'s total is much lower than everyone else's. Missing a drink or dish?`}
                        </p>
                        {/* The likely fix: items nobody has claimed yet, drinks first */}
                        {unassignedItems.length > 0 && (
                          <div className="flex flex-wrap gap-1.5" data-testid="container-low-total-suggestions">
                            {[...unassignedItems]
                              .sort((a, b) => Number(b.category === "drink") - Number(a.category === "drink"))
                              .slice(0, 3)
                              .map(item => (
                                <button key={item.id} type="button" onClick={() => giveUnclaimedItem(item, currentPerson.id)}
                                  className="flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-300 dark:border-amber-700 bg-background text-xs font-medium hover-elevate active-elevate-2"
                                  data-testid={`button-suggest-item-${item.id}`}>
                                  <Plus className="h-3 w-3" /> {item.name}
                                </button>
                              ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="px-4 pt-2">
                    {personItems.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-4">No items assigned yet</p>
                    ) : (
                      personItems.map(item => {
                        return (
                          // Tap an item to change who had it.
                          <button key={item.id} type="button"
                            onClick={() => openReviewAssign(item)}
                            className="w-full flex items-center gap-1 text-left -mx-2 px-2 rounded-md hover-elevate active-elevate-2"
                            data-testid={`button-review-item-${item.id}`}>
                            <div className="flex-1 min-w-0">
                              <ReceiptSummaryItemRow item={item} isAllTab={false} selectedTab={currentPerson.id}
                                getColorForPerson={getPersonColor} getInitialsForPerson={pid => getInitials(peopleWithColors.find(p => p.id === pid)?.name ?? "")} />
                            </div>
                            <ChevronRight className="h-4 w-4 text-muted-foreground/60 flex-shrink-0" />
                          </button>
                        );
                      })
                    )}
                    <Button variant="ghost" size="sm" className="-ml-2 mt-1 mb-1 text-link"
                      onClick={() => setAddItemFor(currentPerson.id)} data-testid="button-review-add-item">
                      <Plus className="h-4 w-4 mr-1.5" /> Add an item to {firstName(currentPerson.name)}
                    </Button>
                  </div>

                  <div className="border-t px-4 pt-3 pb-4 space-y-2 mt-1">
                    <ReceiptSummaryTotalsRows
                      subtotal={currentTotals.subtotal}
                      fees={currentTotals.fees}
                      feeLabel={feeLabel}
                      tax={currentTotals.tax}
                      tip={currentTotals.tip}
                      tipPercent={Math.round(tipPct)}
                      total={currentTotals.total}
                      totalTestId="text-review-person-total"
                    />
                  </div>
                </CardContent>
              </Card>

            </div>
          );
        })()}

        {/* ────────────────────────────── STEP 7: SHARE (with who paid) ────────────────────────────── */}
        {step === LAST_STEP && receiptId && (() => {
          const payer = peopleWithColors.find(p => p.id === payerId) ?? null;
          const payerRow = (
            <Card>
              <CardContent className="p-0">
                <button type="button" onClick={() => setPayerOpen(o => !o)}
                  className="w-full flex items-center gap-3 p-4 text-left rounded-lg hover-elevate"
                  aria-expanded={payerOpen} data-testid="button-toggle-payer">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex-shrink-0">Paid by</span>
                  {payer ? (
                    <span className="flex items-center gap-2 min-w-0 flex-1">
                      <span className="h-6 w-6 rounded-full flex items-center justify-center text-white text-[10px] font-semibold flex-shrink-0" style={{ backgroundColor: payer.color }}>
                        {getInitials(payer.name)}
                      </span>
                      <span className="text-sm font-medium truncate">
                        {payer.id === selfPersonId ? "You" : firstName(payer.name)}
                        {venmoInput.trim() && <span className="text-muted-foreground font-normal"> · @{venmoInput.trim().replace("@", "")}</span>}
                      </span>
                    </span>
                  ) : (
                    <span className="text-sm text-muted-foreground flex-1">No one chosen</span>
                  )}
                  <span className="text-xs text-link flex-shrink-0">{payerOpen ? "Done" : "Change"}</span>
                </button>
                <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${payerOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
                  <div className="overflow-hidden">
                    {payerOpen && (
                      <div className="px-4 pb-4 space-y-2">
                        {/* You (the usual payer, pre-selected) first; everyone else keeps tab order */}
                        {[...peopleWithColors].sort((a, b) => Number(b.id === selfPersonId) - Number(a.id === selfPersonId)).map(person => {
                          const selected = payerId === person.id;
                          return (
                            <div key={person.id} className={`rounded-lg border transition-colors ${selected ? "border-primary bg-primary/5" : "border-border"}`}>
                              <button type="button"
                                onClick={() => { if (!selected) choosePayer(person.id, person.venmoUsername ?? ""); }}
                                className={`w-full flex items-center justify-between p-3 rounded-lg ${selected ? "" : "hover-elevate"}`}
                                aria-pressed={selected} data-testid={`button-select-payer-${person.id}`}>
                                <div className="flex items-center gap-3">
                                  <div className="h-8 w-8 rounded-full flex items-center justify-center text-white text-xs font-semibold" style={{ backgroundColor: person.color }}>
                                    {getInitials(person.name)}
                                  </div>
                                  <span className="font-medium text-sm">{person.name}</span>
                                  {person.id === selfPersonId && <span className="text-xs text-muted-foreground" data-testid="text-payer-you">(you)</span>}
                                </div>
                                {selected && <CheckCircle2 className="h-5 w-5 text-primary flex-shrink-0" />}
                              </button>
                              {selected && (
                                <div className="px-3 pb-3 pt-1">
                                  <label htmlFor="input-venmo-username" className="text-xs font-medium text-muted-foreground block mb-1.5">
                                    {firstName(person.name)}'s Venmo (optional)
                                  </label>
                                  <div className="relative">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">@</span>
                                    <Input id="input-venmo-username" className="pl-7 bg-background" placeholder="username" value={venmoInput}
                                      onChange={e => setVenmoInput(e.target.value.replace("@", ""))} onBlur={savePayer}
                                      data-testid="input-venmo-username" />
                                  </div>
                                  <p className="text-xs text-muted-foreground mt-1.5">Messages include a one-tap Venmo link to pay {firstName(person.name)} back.</p>
                                </div>
                              )}
                            </div>
                          );
                        })}
                        {payerId && (
                          <Button variant="ghost" size="sm" className="text-link -ml-2"
                            onClick={() => { setPayerId(null); setVenmoInput(""); apiRequest(`/api/receipts/${receiptId}`, "PATCH", { paidById: null }).catch(() => {}); }}
                            data-testid="button-clear-payer">
                            No one needs paying back
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          );
          return (
            <div className="p-4 space-y-4">
              {receipt && describeSubtotalMismatch(items, receipt.subtotal) && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300" data-testid="note-wizard-share-mismatch">
                  <AlertTriangle className="h-4 w-4 flex-shrink-0" />
                  <span>
                    {describeSubtotalMismatch(items, receipt.subtotal)}{" "}
                    <button type="button" className="underline font-medium" onClick={() => goToStep(1)} data-testid="button-share-find-mismatch">Show me where</button>
                  </span>
                </div>
              )}
              <ShareTabPanel
                receiptId={receiptId}
                shareToken={wizardShareToken}
                generating={generateWizardShareMutation.isPending}
                error={generateWizardShareMutation.error?.message}
                onRetry={() => generateWizardShareMutation.mutate()}
                restaurantName={receipt?.restaurantName}
                people={peopleWithColors}
                totals={reviewTotals}
                payer={payer ? { id: payer.id, name: payer.name, venmo: venmoInput.trim().replace("@", "") || null } : null}
                selfPersonId={selfPersonId}
                payerSlot={payerRow}
              />
            </div>
          );
        })()}

      </div>

      {/* ── Bottom Navigation ── */}
      <div className="flex-shrink-0 p-4 border-t bg-card flex flex-wrap gap-3">
        {step > 0 && (
          <Button variant="outline" onClick={() => goToStep(step - 1)} data-testid="button-wizard-back">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        )}
        {step === 0 && (
          <Button className="flex-1 h-12" onClick={handleScan} disabled={!previewUrl || isScanning} data-testid="button-wizard-scan">
            {isScanning ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Scanning…</> : <>Scan Receipt <ArrowRight className="h-4 w-4 ml-2" /></>}
          </Button>
        )}
        {step > 0 && step < LAST_STEP && (
          <Button className="flex-1 h-12" onClick={toAssignNow > 0 ? assignRemaining : handleNext} disabled={nextDisabled || tipSaving} data-testid="button-wizard-next">
            {tipSaving
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : toAssignNow > 0
                ? <>Assign {toAssignNow} remaining</>
              : step === 6 && peopleWithColors.length > 0 && nextUnreviewedIdx !== -1 && peopleWithColors.some((p, i) => i !== reviewPersonIdx && !reviewedIds.has(p.id))
                ? <span className="truncate">Looks right · next: {firstName(peopleWithColors[nextUnreviewedIdx].name)}</span>
                : step === 1 && itemsCheck === "match"
                  ? <><Check className="h-4 w-4 mr-2" />Looks right</>
                  : step === 1 && itemsCheck === "off"
                    ? <>Continue anyway <ArrowRight className="h-4 w-4 ml-2" /></>
                    : <>Continue <ArrowRight className="h-4 w-4 ml-2" /></>}
          </Button>
        )}
        {toAssignNow > 0 && (
          <button type="button" className="w-full text-sm text-link py-1" onClick={handleNext} data-testid="button-continue-unassigned">
            Continue without assigning {toAssignNow === 1 ? "it" : "them"}
          </button>
        )}
        {step === LAST_STEP && (
          <Button className="flex-1 h-12" onClick={handleNext} data-testid="button-wizard-done">
            <Check className="h-4 w-4 mr-2" /> View diner summaries
          </Button>
        )}
      </div>

      {/* ── Assign People Sheet ── */}
      <BottomSheet open={!!assignSheet}
        onClose={() => { advanceCancelledRef.current = true; setAssignSheet(null); setAutoAdvanceMode(false); }}
        contentKey={assignSheet?.itemIds.join(",") ?? null}
        progress={autoAdvanceMode && sheetItem
          ? walkOrder(items).findIndex(i => i.id === sheetItem.id) / items.length
          : undefined}
        headerAction={autoAdvanceMode && assignSheet?.itemIds.length === 1 ? (
          <Button variant="ghost" size="sm" className="h-9 px-2 text-sm font-normal text-link" onClick={skipAndNext}
            disabled={isAssigning || !!justAssigned} data-testid="button-skip-item">
            {(sheetItem?.assignedTo as string[] | undefined)?.length ? "Next" : "Decide later"}
          </Button>
        ) : undefined}
        title={assignSheet?.itemIds.length === 1
          ? (() => {
              const item = items.find(i => i.id === assignSheet.itemIds[0]);
              return (
                <span>
                  {sheetPosition && (
                    <span className="block text-xs font-medium text-muted-foreground tabular-nums mb-0.5" data-testid="text-assign-position">
                      {GROUP_LABELS[sheetPosition.group]} · {sheetPosition.index} of {sheetPosition.total}
                    </span>
                  )}
                  Who had a <strong>{item?.name ?? assignSheet.label}</strong>?
                  {item && (
                    <button type="button" aria-label={`Edit ${item.name}`}
                      onClick={() => setAssignEditSheet({ id: item.id, name: item.name, quantity: item.quantity ?? 1, price: item.price, category: item.category ?? null, shared: !!item.shared })}
                      className="inline-flex align-middle ml-1 -mt-0.5 p-1 rounded-md text-muted-foreground hover-elevate active-elevate-2"
                      data-testid={`button-assign-edit-item-${item.id}`}>
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                </span>
              );
            })()
          : `Assign ${assignSheet?.itemIds.length ?? ""} items`}
        footer={(() => {
          const isSingle = assignSheet?.itemIds.length === 1;
          const seqRemaining = getSeqItems(items, new Set([
            ...seqProcessed,
            ...(assignSheet?.itemIds ?? []),
          ]));
          const isLast = seqRemaining.length === 0;

          if (justAssigned) {
            return (
              <Button className="w-full h-12 pointer-events-none" aria-live="polite" data-testid="button-assign-and-next">
                <Check className="h-4 w-4 mr-2" /> {justAssigned}
              </Button>
            );
          }

          if (autoAdvanceMode && isSingle) {
            return (
              <div className="space-y-2">
                <div className="flex gap-3">
                  {previousItem && (
                    <Button variant="outline" className="h-12" onClick={backToPreviousItem} disabled={isAssigning}
                      aria-label={`Back to ${previousItem.name}`} data-testid="button-assign-back">
                      <ArrowLeft className="h-4 w-4" />
                    </Button>
                  )}
                  <Button className="flex-1 h-12" disabled={assignPeople.length === 0 || isAssigning}
                    onClick={confirmAssignAndNext} data-testid="button-assign-and-next">
                    {isAssigning
                      ? <Loader2 className="h-4 w-4 animate-spin" />
                      : isLast
                        ? "Assign and review"
                        : "Assign and continue"}
                  </Button>
                </div>
                {restForEveryone.length > 0 && (
                  <button type="button" className="w-full text-sm text-link py-1.5 disabled:opacity-50"
                    disabled={assignPeople.length === 0 || isAssigning}
                    onClick={splitRestWithEveryone} data-testid="button-split-rest">
                    Assign this, then split the other {restForEveryone.length === 1 ? "one" : restForEveryone.length} with everyone
                  </button>
                )}
              </div>
            );
          }

          return (
            <Button className="w-full h-12" disabled={isAssigning || (!isSingle && assignPeople.length === 0)}
              variant={assignPeople.length === 0 ? "outline" : "default"}
              onClick={confirmAssign} data-testid="button-confirm-assign">
              {isAssigning
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : assignPeople.length === 0
                  ? isSingle ? "Leave unassigned" : "Pick who had these"
                  : `Assign to ${assignPeople.length === peopleWithColors.length && assignPeople.length > 0 ? "everyone" : `${assignPeople.length} person${assignPeople.length !== 1 ? "s" : ""}`}`}
            </Button>
          );
        })()}
        subtitle={(() => {
          if (!assignSheet || assignSheet.itemIds.length !== 1) return undefined;
          const item = items.find(i => i.id === assignSheet.itemIds[0]);
          if (!item) return undefined;
          const linePrice = getItemLineTotal(item);
          const qty = item.quantity ?? 1;
          return (
            <div className="flex items-center gap-2">
              {/* Quiet for one; gold for 2+, since those may need splitting across people */}
              <QtyBadge qty={qty} testId={`text-qty-${item.id}`} />
              <span className="text-sm font-medium tabular-nums" data-testid={`text-item-price-${item.id}`}>
                ${linePrice.toFixed(2)}
              </span>
              {qty > 1 && (
                <span className="text-xs text-muted-foreground tabular-nums">${(linePrice / qty).toFixed(2)} each</span>
              )}
            </div>
          );
        })()}>
        <div className="space-y-4 pb-2">
          {startsNewGroup && sheetItem && (
            <p className="text-sm font-medium rounded-md bg-primary/10 text-foreground px-3 py-2" data-testid="text-new-group">
              {walkGroup(sheetItem) === "drinks" ? "Now drinks: who had each one?" : walkGroup(sheetItem) === "food" ? "Now the food" : "Now the other items"}
            </p>
          )}
          {/* ── Bulk item meta: category + price per item ── */}
          {assignSheet && assignSheet.itemIds.length > 1 && (() => {
            const sheetItems = assignSheet.itemIds.map(id => items.find(i => i.id === id)).filter(Boolean) as ReceiptItem[];
            const { mixed } = bulkStart(sheetItems, diningFormat, peopleWithColors.map(p => p.id));
            const replaces = mixed && sheetItems.some(i => ((i.assignedTo as string[]) ?? []).length > 0);
            // Bulk: list each item with its quantity and price
            return (
              <>
              {replaces && (
                <p className="text-sm text-amber-700 dark:text-amber-400" data-testid="text-bulk-replaces">
                  These are assigned to different people. Whoever you pick replaces them on all {sheetItems.length}.
                </p>
              )}
              <div className="space-y-1 rounded-md border border-border overflow-hidden">
                {sheetItems.map((item, idx) => {
                  const totalPrice = getItemLineTotal(item);
                  return (
                    <div key={item.id}
                      className={`flex items-center gap-2 px-3 py-2 ${idx < sheetItems.length - 1 ? "border-b border-border" : ""}`}>
                      <QtyBadge qty={item.quantity ?? 1} testId={`text-qty-${item.id}`} />
                      <span className="flex-1 text-sm truncate">{item.name}</span>
                      <span className="text-xs text-muted-foreground tabular-nums shrink-0" data-testid={`text-item-price-${item.id}`}>
                        ${totalPrice.toFixed(2)}
                      </span>
                    </div>
                  );
                })}
              </div>
              </>
            );
          })()}

          {(() => {
            const currentCat = assignSheet?.itemIds.length === 1
              ? items.find(i => i.id === assignSheet.itemIds[0])?.category
              : null;

            const isSingleMeal = currentCat === "meal" && diningFormat === "courses";
            const mealItems = isSingleMeal
              ? items.filter(i => i.category === "meal" && i.id !== assignSheet!.itemIds[0])
              : [];

            const isSingleDrink = currentCat === "drink";
            const drinkItems = isSingleDrink
              ? items.filter(i => i.category === "drink" && i.id !== assignSheet!.itemIds[0])
              : [];

            const getAnnotation = (isSingleMeal || isSingleDrink)
              ? (personId: string) => {
                  if (isSingleMeal) {
                    const theirMeals = mealItems.filter(i => (i.assignedTo as string[])?.includes(personId));
                    if (theirMeals.length === 1)
                      return (
                        <span className="text-[10px] font-medium text-muted-foreground max-w-[72px] truncate leading-none"
                          title={theirMeals[0].name}>
                          {theirMeals[0].name}
                        </span>
                      );
                    if (theirMeals.length > 1)
                      return (
                        <span className="text-[10px] font-medium text-red-500 leading-none">
                          ×{theirMeals.length} entrees
                        </span>
                      );
                    return null;
                  }
                  if (isSingleDrink) {
                    const theirDrinks = drinkItems.filter(i => (i.assignedTo as string[])?.includes(personId));
                    if (theirDrinks.length === 1)
                      return (
                        <span className="text-[10px] text-muted-foreground max-w-[72px] truncate leading-none"
                          title={theirDrinks[0].name}>
                          {theirDrinks[0].name}
                        </span>
                      );
                    if (theirDrinks.length > 1)
                      return (
                        <span className="text-[10px] text-muted-foreground leading-none">
                          ×{theirDrinks.length} drinks
                        </span>
                      );
                    return null;
                  }
                  return null;
                }
              : undefined;


            return (
              <AssignPersonSheetBody
                addPersonSlot={
                  <InlineAddDiner
                    pending={addPersonMutation.isPending}
                    available={allPeople.filter(p => !receiptPeople.some(r => r.id === p.id))}
                    onAddNew={async (name, phone) => {
                      const person = await addPersonMutation.mutateAsync({ name, phone });
                      await selectAddedDiner(person.id);
                    }}
                    onAddExisting={async (personId) => {
                      try {
                        await apiRequest(`/api/receipts/${receiptId}/people`, "POST", { personId });
                      } catch (err: any) {
                        toast({ title: "Failed to add diner", description: err?.message, variant: "destructive" });
                        throw err;
                      }
                      await selectAddedDiner(personId);
                    }}
                    onContactsError={() => toast({ title: "Could not open contacts", description: "Type their name instead.", variant: "destructive" })}
                  />
                }
                people={peopleWithColors}
                selectedPeople={assignPeople}
                assignedQuantities={assignedQuantities}
                onSelectedPeopleChange={setAssignPeople}
                onAssignedQuantitiesChange={setAssignedQuantities}
                resetKey={assignSheet?.itemIds.join(",") ?? null}
                getChipAnnotation={getAnnotation}
              />
            );
          })()}

        </div>
      </BottomSheet>

      <AddItemToPersonSheet
        open={!!addItemFor}
        onClose={() => setAddItemFor(null)}
        person={peopleWithColors.find(p => p.id === addItemFor) ?? null}
        items={items}
        people={peopleWithColors}
        onPick={pickItemForPerson}
      />

      {/* ── Assign Step: Full Item Edit Sheet ── */}
      <BottomSheet
        open={!!assignEditSheet}
        onClose={() => setAssignEditSheet(null)}
        title="Edit Item"
        footer={
          <div className="flex gap-2 w-full">
            <Button
              variant="ghost"
              size="icon"
              className="text-destructive flex-shrink-0"
              onClick={() => {
                if (assignEditSheet) {
                  setAssignItemToDelete(assignEditSheet.id);
                  setAssignEditSheet(null);
                }
              }}
              data-testid="button-delete-assign-item"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
            <Button
              className="flex-1"
              onClick={() => {
                if (!assignEditSheet) return;
                saveAssignEdit.mutate(
                  { itemId: assignEditSheet.id, data: { name: assignEditSheet.name, quantity: assignEditSheet.quantity, price: assignEditSheet.price, category: assignEditSheet.category, shared: assignEditSheet.shared } },
                  { onSuccess: () => setAssignEditSheet(null) }
                );
              }}
              disabled={!assignEditSheet?.name || !assignEditSheet?.price || saveAssignEdit.isPending}
              data-testid="button-save-assign-item-edit"
            >
              {saveAssignEdit.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save Changes"}
            </Button>
          </div>
        }
      >
        {assignEditSheet && (
          <ItemEditFields
            value={assignEditSheet}
            onChange={(v) => setAssignEditSheet(prev => prev ? { ...prev, ...v } : null)}
            idPrefix="assign-edit"
            categoryTestidPrefix="assign-edit-category"
            onMakeFee={() => {
              const item = items.find(i => i.id === assignEditSheet.id);
              setAssignEditSheet(null);
              if (item) wizardFees.convertItemToFee(item);
            }}
          />
        )}
      </BottomSheet>

      <AlertDialog open={assignItemToDelete !== null} onOpenChange={(open) => !open && setAssignItemToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this item?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove {assignItemToDelete && items.find(i => i.id === assignItemToDelete)?.name} from this receipt. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete-assign-item">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (assignItemToDelete) {
                  deleteAssignEditItem.mutate(assignItemToDelete);
                  setAssignItemToDelete(null);
                }
              }}
              data-testid="button-confirm-delete-assign-item"
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Leaving the review with a known problem: allowed, but never silently. */}
      {/* Someone joined after dishes were split with the whole table (asked once you leave the Diners step) */}
      <AlertDialog open={!!lateDiners && step !== 2 && lateDinerNames !== ""} onOpenChange={(open) => !open && !addingLateDiners && setLateDiners(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Add {lateDinerNames} to the {lateDiners?.itemIds.length === 1 ? "item" : `${lateDiners?.itemIds.length} items`} everyone shared?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {lateDiners?.itemIds.length === 1 ? "It was" : "They were"} split before {lateDinerNames} joined the tab: {items.filter(i => lateDiners?.itemIds.includes(i.id)).map(i => i.name).join(", ")}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={addingLateDiners} data-testid="button-late-diner-no">No, leave as is</AlertDialogCancel>
            <AlertDialogAction disabled={addingLateDiners} onClick={(e) => { e.preventDefault(); includeLateDiners(); }} data-testid="button-late-diner-yes">
              {addingLateDiners ? <Loader2 className="h-4 w-4 animate-spin" /> : `Add ${lateDinerNames}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={billWarningOpen} onOpenChange={setBillWarningOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {billCheck.shortfall >= 0.01
                ? `Diners would pay $${billCheck.shortfall.toFixed(2)} less than the bill`
                : "This tab doesn't match the receipt"}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>Charged to diners: <strong>${billCheck.chargedTotal.toFixed(2)}</strong> · Bill: <strong>${billCheck.billTotal.toFixed(2)}</strong></p>
                <ul className="list-disc pl-4 space-y-1">
                  {describeBillProblems(billCheck).map(line => <li key={line}>{line}</li>)}
                  {billCheck.problems.length === 0 && <li>The totals differ by more than rounding.</li>}
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-bill-warning-fix">Go back and fix</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => { setBillWarningOpen(false); setStep(LAST_STEP); }}
              data-testid="button-bill-warning-continue"
              className="bg-muted text-foreground hover:bg-muted/80"
            >
              Continue anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Tab name editor (opened from the header) */}
      <Dialog open={editingRestaurantName} onOpenChange={(o) => !o && setEditingRestaurantName(false)}>
        <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Edit Tab Name</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="wizard-tab-name">Restaurant / Tab Name</Label>
              <Input
                id="wizard-tab-name"
                value={editRestaurantValue}
                onChange={e => setEditRestaurantValue(e.target.value)}
                placeholder="e.g., Joe's Pizza"
                onKeyDown={e => { if (e.key === "Enter" && editRestaurantValue.trim()) saveRestaurantName(); }}
                data-testid="input-restaurant-name"
                autoFocus
              />
            </div>
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => setEditingRestaurantName(false)} data-testid="button-cancel-restaurant-name">
                Cancel
              </Button>
              <Button className="flex-1" onClick={saveRestaurantName} disabled={!editRestaurantValue.trim()} data-testid="button-save-restaurant-name">
                Save
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Scanned receipt photo (opened from the header) */}
      <Dialog open={showImageDialog} onOpenChange={setShowImageDialog}>
        <DialogContent className="max-w-sm p-2">
          <DialogTitle className="sr-only">Receipt scan</DialogTitle>
          {scannedImageUrl && (
            <img src={scannedImageUrl} alt="Scanned receipt" className="w-full rounded-md object-contain max-h-[80vh]" />
          )}
        </DialogContent>
      </Dialog>

    </div>
  );
}

// ─── Sub-components ────────────────────────────────────────────────────────────

function ReviewItemsStep({ receiptId, items, receipt, onEditItem, isCategorizing, scanFacts }: {
  receiptId: string;
  items: ReceiptItem[];
  receipt: Receipt | undefined;
  onEditItem: (item: ReceiptItem) => void;
  isCategorizing: boolean;
  /** Set when the receipt was scanned in this session. */
  scanFacts: ScanFacts | null;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const [addName, setAddName] = useState("");
  const [addQty, setAddQty] = useState("1");
  const [addPrice, setAddPrice] = useState("");
  const [feeDialogOpen, setFeeDialogOpen] = useState(false);
  const feeActions = useReceiptFees(receiptId, receipt, items, { quiet: true });
  const { fees, feeLabel, convertItemToFee } = feeActions;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId, "items"] });
    queryClient.invalidateQueries({ queryKey: ["/api/receipts", receiptId] });
  };

  const sub = parseFloat(receipt?.subtotal ?? "0") || 0;
  const recon = reconcileItems(items, sub);
  const itemsTotal = recon.itemsTotal;

  const updateItemCategory = async (itemId: string, category: string | null) => {
    try {
      await apiRequest(`/api/items/${itemId}`, "PATCH", { category: category || null });
      invalidate();
    } catch { toast({ title: "Failed to update category", variant: "destructive" }); }
  };

  const addItem = async () => {
    if (!addName.trim() || !addPrice) return;
    try {
      await apiRequest(`/api/receipts/${receiptId}/items`, "POST", {
        name: addName.trim(), quantity: parseInt(addQty) || 1, price: parseFloat(addPrice).toFixed(2),
      });
      invalidate();
      setAddName(""); setAddQty("1"); setAddPrice(""); setShowAdd(false);
    } catch { toast({ title: "Failed to add item", variant: "destructive" }); }
  };

  const openAddItem = () => {
    // Prefill the missing amount: the usual fix is one dropped line.
    if (recon.difference < 0 && !addPrice) setAddPrice((-recon.difference).toFixed(2));
    setShowAdd(true);
  };

  const gap = Math.abs(recon.difference);

  // Off by something: read the photo again and mark the line that's behind it.
  // Runs by itself once after a scan; otherwise from the button.
  const finder = useMismatchFinder(receiptId, receipt, items);
  const autoChecked = useRef(false);
  useEffect(() => {
    if (autoChecked.current || !scanFacts || !finder.canCheck || finder.checked || sub <= 0) return;
    autoChecked.current = true;
    finder.check();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanFacts, finder.canCheck, finder.checked, sub]);

  const hint = totalsHint(itemsTotal, sub, fees + (parseFloat(receipt?.tax ?? "0") || 0) + (scanFacts?.receiptTip ?? 0), scanFacts?.printedTotal);
  const findingCount = finder.result?.findings.length ?? 0;
  const finderStatus = finder.checking
    ? "Checking the photo line by line…"
    : findingCount > 0
      ? finder.result!.explained
        ? `Found it. ${findingCount === 1 ? "The line is" : "The lines are"} marked below.`
        : `${findingCount === 1 ? "One line looks" : `${findingCount} lines look`} different on the receipt. Check ${findingCount === 1 ? "it" : "them"} below.`
      : hint === "items-right"
        ? "Your items agree with the receipt's printed total, so the subtotal was probably misread."
        : [
            finder.checked ? "A second read of the photo matched your items." : finder.failed ? "Couldn't check the photo." : null,
            hint === "subtotal-right" ? "The subtotal agrees with the printed total, so look for an item that's off." : null,
          ].filter(Boolean).join(" ") || null;

  return (
    <div className="px-4 pb-4 space-y-4">
      {/* Totals check: the one thing to confirm on this step, pinned at the top */}
      <div className="sticky top-0 z-10 -mx-4 px-4 py-2.5 bg-background/95 backdrop-blur border-b" data-testid="items-totals-check">
        {sub <= 0 ? (
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">Items total</span>
            <span className="font-semibold tabular-nums">${itemsTotal.toFixed(2)}</span>
          </div>
        ) : recon.matches ? (
          <div className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400">
            <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
            <span className="flex-1 font-medium min-w-0 truncate" data-testid="text-items-summary">
              {(() => {
                const count = items.length;
                const types = isCategorizing ? 0 : new Set(items.map(i => i.category).filter(Boolean)).size;
                return `${count} item${count === 1 ? "" : "s"}${types > 1 ? `, ${types} types` : ""} · match the subtotal`;
              })()}
            </span>
            <span className="font-semibold tabular-nums">${sub.toFixed(2)}</span>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600 flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">
                {recon.difference < 0 ? `$${gap.toFixed(2)} missing from items` : `Items are $${gap.toFixed(2)} over the subtotal`}
              </p>
              <p className="text-xs text-amber-700 dark:text-amber-300 tabular-nums">
                Items ${itemsTotal.toFixed(2)} · receipt subtotal ${sub.toFixed(2)}
              </p>
              {finderStatus && (
                <p className="mt-0.5 flex items-center gap-1.5 text-xs font-medium text-amber-900 dark:text-amber-100" aria-live="polite" data-testid="text-mismatch-status">
                  {finder.checking && <Loader2 className="h-3 w-3 animate-spin flex-shrink-0" />}
                  {finderStatus}
                </p>
              )}
            </div>
            {finder.canCheck && !finder.checked && !finder.checking ? (
              <Button size="sm" className="flex-shrink-0 h-8" onClick={finder.check} data-testid="button-find-mismatch">
                {finder.failed ? "Try again" : "Find it"}
              </Button>
            ) : recon.difference < 0 && !showAdd && !finder.checking && findingCount === 0 && (
              <Button size="sm" variant="outline" className="flex-shrink-0 h-8" onClick={openAddItem} data-testid="button-add-missing-item-top">
                <Plus className="h-3.5 w-3.5 mr-1" /> Add item
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Off lines that aren't one of the items below: the subtotal, or something the scan missed */}
      {finder.otherFindings.map((f, i) => (
        <MismatchNote key={`${f.kind}-${i}`} finding={f} onApply={finder.apply} disabled={finder.applying} />
      ))}

      {/* Categorizing banner */}
      {isCategorizing && (
        <div className="flex items-center gap-3 px-4 py-3 rounded-lg bg-muted/60 border border-border">
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground flex-shrink-0" />
          <div>
            <p className="text-sm font-medium">Categorizing items…</p>
            <p className="text-xs text-muted-foreground">AI is sorting your items by type</p>
          </div>
        </div>
      )}

      {(() => {
        const showGrouped = !isCategorizing && items.some(i => i.category);
        const CAT_ORDER_LOCAL = ["appetizer", "meal", "dessert", "other", "drink", "__none__"] as const;

        const renderItemRow = (item: ReceiptItem) => (
          <div key={item.id}>
          <div className="flex items-center">
            {/* Name + price, edit pencil inline next to the title */}
            <div className="flex-1 min-w-0 px-4 py-3">
              <div className="flex items-center gap-1.5 min-w-0">
                {item.quantity > 1 && !item.name.startsWith(`${item.quantity} `) && (
                  <span className="text-xs text-muted-foreground font-medium tabular-nums flex-shrink-0">{item.quantity}×</span>
                )}
                <p className="text-sm font-medium truncate">{item.name}</p>
                <button
                  onClick={() => onEditItem(item)}
                  className="p-1 rounded-md text-muted-foreground hover-elevate active-elevate-2 flex-shrink-0"
                  data-testid={`button-edit-item-${item.id}`}
                >
                  <Pencil className="h-3 w-3" />
                </button>
              </div>
              <p className="text-xs text-muted-foreground tabular-nums mt-0.5">
                ${parseFloat(item.price).toFixed(2)}
                {item.shared && (
                  <span className="ml-1.5 inline-flex items-center gap-0.5 text-[11px] font-medium px-1.5 py-px rounded-full bg-primary/10 text-primary" data-testid={`badge-shared-${item.id}`}>
                    <Users className="h-2.5 w-2.5" /> Shared by the table
                  </span>
                )}
              </p>
            </div>
            {/* Category pill column — far right */}
            <div className="px-2 self-stretch flex items-center flex-shrink-0">
              <Select
                value={item.category ?? "none"}
                onValueChange={val => {
                  if (val === "fee") { convertItemToFee(item); return; }
                  updateItemCategory(item.id, val === "none" ? null : val);
                }}
              >
                <SelectTrigger
                  className="rounded-full h-7 text-xs px-3 min-w-[90px] gap-1"
                  data-testid={`select-category-${item.id}`}
                >
                  <SelectValue placeholder="— None" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">— None</SelectItem>
                  <SelectItem value="appetizer">Appetizer</SelectItem>
                  <SelectItem value="meal">Meal</SelectItem>
                  <SelectItem value="drink">Drink</SelectItem>
                  <SelectItem value="dessert">Dessert</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                  <SelectSeparator />
                  <SelectItem value="fee" data-testid={`option-fee-${item.id}`}>Fee · split like tax</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {finder.findingsFor(item.id).map((f, i) => (
            <div key={i} className="px-4 pb-3">
              <MismatchNote finding={f} onApply={finder.apply} disabled={finder.applying} />
            </div>
          ))}
          </div>
        );

        // Fees sit with the items so they're found where people look for them,
        // but they're labeled as split like tax rather than assigned.
        const feeSection = fees > 0 && (
          <div className="border-t">
            <div className="px-4 py-1.5 bg-muted/40 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
              Fees · split like tax
            </div>
            <button
              className="w-full flex items-center gap-1.5 px-4 py-3 text-left hover-elevate active-elevate-2"
              onClick={() => setFeeDialogOpen(true)}
              data-testid="button-edit-fee"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <p className="text-sm font-medium truncate">{feeLabel}</p>
                  <Pencil className="h-3 w-3 text-muted-foreground flex-shrink-0" />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">Shared by everyone in proportion to what they ordered</p>
              </div>
              <span className="text-sm tabular-nums flex-shrink-0">${fees.toFixed(2)}</span>
            </button>
          </div>
        );

        if (showGrouped) {
          const groups = CAT_ORDER_LOCAL
            .map(cat => ({
              cat,
              label: cat === "__none__" ? "Uncategorized" : CAT_LABELS[cat],
              groupItems: items.filter(i => (i.category ?? "__none__") === cat),
            }))
            .filter(g => g.groupItems.length > 0);
          return (
            <Card>
              <CardContent className="p-0">
                {groups.map((g, gi) => (
                  <div key={g.cat} className={gi > 0 ? "border-t" : ""}>
                    <div className="px-4 py-1.5 bg-muted/40 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
                      {g.label}
                    </div>
                    <div className="divide-y">
                      {g.groupItems.map(item => renderItemRow(item))}
                    </div>
                  </div>
                ))}
                {feeSection}
              </CardContent>
            </Card>
          );
        }

        return (
          <Card>
            <CardContent className="p-0">
              <div className="divide-y">
                {items.length === 0 && <p className="p-4 text-muted-foreground text-sm text-center">No items — add them below.</p>}
                {items.map(item => renderItemRow(item))}
              </div>
              {feeSection}
            </CardContent>
          </Card>
        );
      })()}

      {/* Add item */}
      {showAdd ? (
        <Card>
          <CardContent className="p-4 space-y-2">
            <p className="text-sm font-medium">Add item</p>
            <Input placeholder="Item name" value={addName} onChange={e => setAddName(e.target.value)} data-testid="input-add-name" autoFocus />
            <div className="flex gap-2">
              <div className="w-20">
                <label className="text-[10px] text-muted-foreground">Qty</label>
                <Input type="number" min="1" value={addQty} onChange={e => setAddQty(e.target.value)} data-testid="input-add-qty" />
              </div>
              <div className="flex-1">
                <label className="text-[10px] text-muted-foreground">Price</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
                  <Input type="number" step="0.01" value={addPrice} onChange={e => setAddPrice(e.target.value)} className="pl-6" data-testid="input-add-price" />
                </div>
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => { setShowAdd(false); setAddName(""); setAddQty("1"); setAddPrice(""); }}>Cancel</Button>
              <Button className="flex-1" disabled={!addName.trim() || !addPrice} onClick={addItem} data-testid="button-confirm-add-item">Add</Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Button variant="outline" className="w-full" onClick={openAddItem} data-testid="button-add-item">
          <Plus className="h-4 w-4 mr-2" /> Add missing item
        </Button>
      )}

      <FeeEditDialog
        open={feeDialogOpen}
        onOpenChange={setFeeDialogOpen}
        label={receipt?.feeLabel ?? null}
        amount={fees}
        pending={feeActions.pending}
        onSave={feeActions.saveFee}
        onMoveToItems={feeActions.moveFeeToItems}
      />
    </div>
  );
}

function AssignCategorySection({ label, items, assigned, peopleWithColors, getPersonColor, onAssignAll, onAssignItem, onEditItem }: {
  label: string;
  items: ReceiptItem[];
  assigned: number;
  peopleWithColors: { id: string; name: string; color: string }[];
  getPersonColor: (pid: string) => string;
  onAssignAll: () => void;
  onAssignItem: (itemId: string, itemName: string) => void;
  onEditItem: (item: ReceiptItem) => void;
}) {
  const allAssigned = assigned === items.length;
  const someAssigned = assigned > 0 && !allAssigned;

  return (
    <div>
      {/* ── Category header — "Select all" row ── */}
      <button type="button" onClick={onAssignAll}
        className="w-full flex items-center gap-3 px-4 py-2.5 bg-muted/40 border-b hover-elevate active-elevate-2"
        data-testid={`button-assign-section-${label.toLowerCase().replace(/\s+/g, "-")}`}>
        {/* Radio-style indicator */}
        <div className={`h-5 w-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 transition-colors ${
          allAssigned
            ? "border-primary bg-primary"
            : someAssigned
              ? "border-primary/50 bg-primary/10"
              : "border-muted-foreground/40"
        }`}>
          {allAssigned && <Check className="h-3 w-3 text-primary-foreground" />}
          {someAssigned && <div className="h-2 w-2 rounded-full bg-primary/70" />}
        </div>
        <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground flex-1 text-left">{label}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {assigned > 0 ? `${assigned}/${items.length}` : `${items.length} items`}
        </span>
      </button>

      {/* ── Individual item rows ── */}
      <div className="divide-y">
        {items.map(item => {
          const assignedPeople = (item.assignedTo as string[]) || [];
          const isAssigned = assignedPeople.length > 0;
          const qty = item.quantity ?? 1;
          const nameHasCount = qty > 1 && item.name.startsWith(`${qty} `);
          const drawerLabel = qty > 1 && !nameHasCount ? `${qty}× ${item.name}` : item.name;
          return (
            <div key={item.id} className="flex items-center">
              <div className="flex-1 flex items-center gap-3 px-4 py-2.5 min-w-0">
                {/* Per-item indicator */}
                <div className={`h-4 w-4 rounded-full border-2 flex-shrink-0 flex items-center justify-center transition-colors ${
                  isAssigned ? "border-primary bg-primary" : "border-muted-foreground/30"
                }`}>
                  {isAssigned && <Check className="h-2.5 w-2.5 text-primary-foreground" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1 min-w-0">
                    {qty > 1 && (
                      <span className="text-xs font-bold px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 tabular-nums flex-shrink-0"
                        data-testid={`badge-qty-${item.id}`}>
                        {qty}×
                      </span>
                    )}
                    <p className="text-sm truncate">{item.name}</p>
                    <button type="button"
                      onClick={() => onEditItem(item)}
                      className="p-1 rounded-md text-muted-foreground hover-elevate active-elevate-2 flex-shrink-0"
                      data-testid={`button-edit-assign-item-${item.id}`}>
                      <Pencil className="h-3 w-3" />
                    </button>
                  </div>
                  <p className="text-xs text-muted-foreground">${parseFloat(item.price).toFixed(2)}</p>
                </div>
              </div>
              {/* Assign column — far right */}
              <button type="button"
                onClick={() => onAssignItem(item.id, drawerLabel)}
                className="px-3 py-2.5 flex items-center justify-center self-stretch hover-elevate active-elevate-2 flex-shrink-0"
                data-testid={`button-assign-item-${item.id}`}>
                <div className="flex -space-x-1.5">
                  {!isAssigned && <span className="text-xs text-muted-foreground italic pr-1 whitespace-nowrap">tap to assign</span>}
                  {assignedPeople.slice(0, 4).map(pid => {
                    const person = peopleWithColors.find(p => p.id === pid);
                    if (!person) return null;
                    return (
                      <div key={pid} title={person.name}
                        className="w-7 h-7 rounded-full text-white text-xs font-semibold flex items-center justify-center ring-2 ring-background"
                        style={{ backgroundColor: person.color }}>
                        {getInitials(person.name)}
                      </div>
                    );
                  })}
                  {assignedPeople.length > 4 && (
                    <div className="w-7 h-7 rounded-full ring-2 ring-background bg-muted flex items-center justify-center text-xs font-semibold">
                      +{assignedPeople.length - 4}
                    </div>
                  )}
                </div>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * "+ Add diner" chip for the assign sheet: someone forgotten on the diners
 * step can be added (and selected) without leaving the wizard. It offers the
 * same sources as the diners step: regulars first, a search of every saved
 * diner, the phone's contacts, or a brand-new name.
 */
function InlineAddDiner({ pending, available, onAddNew, onAddExisting, onContactsError }: {
  pending: boolean;
  /** Saved diners not on this tab, most likely first. */
  available: RankedPerson[];
  onAddNew: (name: string, phone?: string) => Promise<void>;
  onAddExisting: (personId: string) => Promise<void>;
  onContactsError: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);

  const q = query.trim();
  const ql = q.toLowerCase();
  const matches = (ql ? available.filter(p => p.name.toLowerCase().includes(ql)) : available).slice(0, 6);
  const exact = ql ? available.find(p => p.name.trim().toLowerCase() === ql) : undefined;

  const close = () => { setEditing(false); setQuery(""); };
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); close(); } catch { /* the caller already showed a toast */ } finally { setBusy(false); }
  };
  const addExisting = (id: string) => run(() => onAddExisting(id));
  // Enter picks the saved diner with that exact name rather than making a duplicate.
  const submit = () => { if (q) (exact ? addExisting(exact.id) : run(() => onAddNew(q))); };
  const fromContacts = () => run(async () => {
    let picked: Awaited<ReturnType<typeof pickContacts>>;
    try { picked = await pickContacts(); } catch { onContactsError(); return; }
    for (const c of picked) await onAddNew(c.name, c.phone);
  });

  if (!editing) {
    return (
      <button type="button" onClick={() => setEditing(true)}
        className="flex items-center gap-1.5 px-3 h-9 rounded-full text-sm font-medium border border-dashed border-border text-muted-foreground hover-elevate"
        data-testid="button-sheet-add-diner">
        <UserPlus className="h-3.5 w-3.5" /> Add diner
      </button>
    );
  }
  const working = busy || pending;
  return (
    <div className="w-full rounded-lg border p-2 space-y-2" data-testid="container-sheet-add-diner">
      <form className="flex items-center gap-1.5" onSubmit={e => { e.preventDefault(); submit(); }}>
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input autoFocus placeholder={available.length ? "Search or type a new name" : "Name"} value={query}
            onChange={e => setQuery(e.target.value)} autoCapitalize="words"
            className="h-9 pl-8" data-testid="input-sheet-add-diner" />
        </div>
        <Button type="button" size="icon" variant="ghost" className="h-9 w-9" onClick={close} aria-label="Cancel adding a diner">
          <X className="h-4 w-4" />
        </Button>
      </form>

      {matches.length > 0 && (
        <div>
          <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">
            {ql ? "Saved diners" : "Your regulars"}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {matches.map(p => (
              <button key={p.id} type="button" disabled={working} onClick={() => addExisting(p.id)}
                className="flex items-center gap-1 px-2.5 h-8 rounded-full border text-sm hover-elevate active-elevate-2 disabled:opacity-50"
                data-testid={`button-sheet-add-existing-${p.id}`}>
                <Plus className="h-3.5 w-3.5" /> {p.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {q && !exact && (
        <button type="button" disabled={working} onClick={submit}
          className="w-full flex items-center gap-2 px-2 h-9 rounded-md text-sm text-left hover-elevate active-elevate-2 disabled:opacity-50"
          data-testid="button-sheet-add-diner-save">
          {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4 text-muted-foreground" />}
          <span className="truncate">Add <strong>{q}</strong> as a new diner</span>
        </button>
      )}

      {contactsSupported && (
        <button type="button" disabled={working} onClick={fromContacts}
          className="w-full flex items-center gap-2 px-2 h-9 rounded-md text-sm text-link hover-elevate active-elevate-2 disabled:opacity-50"
          data-testid="button-sheet-add-diner-contacts">
          <Phone className="h-4 w-4" /> Pick from contacts
        </button>
      )}
    </div>
  );
}

/** An item's quantity: plain for one, gold for 2+ as a cue it may need splitting. */
function QtyBadge({ qty, testId }: { qty: number; testId?: string }) {
  const multi = qty > 1;
  return (
    <span data-testid={testId}
      className={`inline-flex items-center justify-center min-w-7 h-6 px-1.5 rounded-md text-xs font-semibold tabular-nums shrink-0 ${
        multi
          ? "border-2 border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-100"
          : "text-muted-foreground"
      }`}
      aria-label={`Quantity ${qty}`}>
      {qty}×
    </span>
  );
}
