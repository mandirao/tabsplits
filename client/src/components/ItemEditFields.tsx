import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Receipt } from "lucide-react";
import { CATEGORY_PICKER_OPTIONS } from "@/lib/categories";

export interface ItemFieldsValue {
  name: string;
  quantity: number;
  price: string;
  category?: string | null;
  /** For the whole table: split among everyone automatically. */
  shared?: boolean;
}

interface ItemEditFieldsProps {
  value: ItemFieldsValue;
  onChange: (value: ItemFieldsValue) => void;
  idPrefix: string;
  categoryTestidPrefix: string;
  /** When given, offers to turn this line into a bill-wide fee (split like tax). */
  onMakeFee?: () => void;
}

export default function ItemEditFields({ value, onChange, idPrefix, categoryTestidPrefix, onMakeFee }: ItemEditFieldsProps) {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-name`}>Item Name</Label>
        <Input
          id={`${idPrefix}-name`}
          type="text"
          value={value.name}
          onChange={(e) => onChange({ ...value, name: e.target.value })}
          placeholder="e.g. Caesar Salad"
          data-testid={`input-${idPrefix}-name`}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-quantity`}>Quantity</Label>
        <Input
          id={`${idPrefix}-quantity`}
          type="number"
          min="1"
          value={value.quantity}
          onChange={(e) => onChange({ ...value, quantity: parseInt(e.target.value) || 1 })}
          data-testid={`input-${idPrefix}-quantity`}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-price`}>Price</Label>
        <Input
          id={`${idPrefix}-price`}
          type="text"
          inputMode="decimal"
          value={value.price}
          onChange={(e) => onChange({ ...value, price: e.target.value })}
          placeholder="0.00"
          data-testid={`input-${idPrefix}-price`}
        />
      </div>
      <div className="space-y-2">
        <Label>Category</Label>
        <div className="flex gap-2 flex-wrap">
          {CATEGORY_PICKER_OPTIONS.map(({ value: catValue, label, Icon }) => {
            const selected = (value.category ?? null) === catValue;
            return (
              <button
                key={label}
                type="button"
                onClick={() => onChange({ ...value, category: catValue })}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm border transition-colors
                  ${selected
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background text-muted-foreground border-border hover-elevate"
                  }`}
                data-testid={`button-${categoryTestidPrefix}-${catValue ?? "none"}`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            );
          })}
        </div>
      </div>
      <label className="flex items-center gap-3 rounded-lg border px-3 py-2.5 cursor-pointer" htmlFor={`${idPrefix}-shared`}>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-medium">Shared by the whole table</span>
          <span className="block text-xs text-muted-foreground">e.g. a bottle of wine or a platter. Split among everyone automatically.</span>
        </span>
        <Switch
          id={`${idPrefix}-shared`}
          checked={!!value.shared}
          onCheckedChange={(checked) => onChange({ ...value, shared: checked })}
          data-testid={`switch-${idPrefix}-shared`}
        />
      </label>
      {onMakeFee && (
        <button
          type="button"
          onClick={onMakeFee}
          className="w-full flex items-center gap-2 rounded-lg border border-dashed px-3 py-2.5 text-left hover-elevate active-elevate-2"
          data-testid={`button-${idPrefix}-make-fee`}
        >
          <Receipt className="h-4 w-4 text-muted-foreground flex-shrink-0" />
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-medium">This is a fee, not an item</span>
            <span className="block text-xs text-muted-foreground">e.g. a district or kitchen fee. It'll be split like tax instead of assigned.</span>
          </span>
        </button>
      )}
    </div>
  );
}
