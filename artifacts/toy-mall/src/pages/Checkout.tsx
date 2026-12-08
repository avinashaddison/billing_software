import { useState, useEffect, useRef, useCallback, memo } from "react";
import { createPortal } from "react-dom";
import { useCategoryDiscounts } from "@/hooks/use-category-discounts";
import { ItemDiscountEditor, CategoryDiscountLoadError } from "@/components/ItemDiscountEditor";
import { useLocation } from "wouter";
import {
  ShoppingCart, Receipt, Loader2, X, CheckCircle2,
  Phone, User, Wallet, Banknote, Smartphone, Minus, Plus,
  Trash2, ScanLine, WifiOff, RefreshCw, QrCode, BadgeCheck, Tag,
  HandCoins, PencilLine, Truck, PauseCircle, Clock, AlertTriangle, Ban,
} from "lucide-react";
import { toast } from "sonner";
import { QRCodeSVG } from "qrcode.react";
import { playCheckoutSuccess, playError, playTick } from "@/lib/sounds";
import { useCart, effectivePrice, type LineDiscountType } from "@/contexts/cart-context";
import { MAX_MANUAL_COST, isValidManualCost, findUncostedManualLine, uncostedManualLineMessage } from "@/lib/manual-cost";
import {
  isCompleteCustomerPhone, customerPhoneFormatError, customerPhoneSubmitError, CUSTOMER_PHONE_REQUIRED_TOAST,
} from "@/lib/customer-phone";
import { useOfflineQueue } from "@/hooks/use-offline-queue";
import { usePermission } from "@/hooks/use-auth";
import { getListCouponsQueryKey, type CouponPreview } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckoutCoupon } from "@/components/checkout/CheckoutCoupon";
import { useOnline } from "@/hooks/use-online";
import { useStoreSettings } from "@/lib/store-info";
import {
  HeldBillRequestError,
  useHeldBills,
  useHoldBill,
  useResumeHeldBill,
  useDiscardHeldBill,
} from "@/hooks/use-held-bills";
import { useManualBillingGate } from "@/components/ManualBillingAccess";
import { ManualAccessApiError, clearManualApproval } from "@/lib/manual-access-api";
import { useAuth } from "@/hooks/use-auth";
import { HoldBillModal, HeldBillsModal } from "@/components/billing/held-bills-modals";

const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";

type PaymentMode = "cash" | "upi" | "credit";

/** A single line in the checkout payload — either a real catalogue product
 *  or a MANUAL / non-inventory entry (no productId, just a typed-in name). */
type CheckoutPayloadItem =
  | {
      productId: string;
      quantity:  number;
      price:     number;
      mrp?:      number;
      preDiscountPrice?: number;
      discountType?:    LineDiscountType;
      discountValue?:   number;
    }
  | {
      /** Display name for a manual line (e.g. "Customer's gift wrap"). */
      name:     string;
      quantity: number;
      price:    number;
      /** Per-unit cost typed in the Manual Item dialog; omitted = not recorded. */
      purchasePrice?: number;
    };

async function postCheckout(payload: {
  couponCode?: string;
  couponDiscountAmount?: number;
  items: CheckoutPayloadItem[];
  paymentMode: PaymentMode;
  customerName?: string;
  customerPhone?: string;
  manualAccessToken?: string;
  discount?: number;
  discountType?: "percent" | "amount";
}) {
  const res = await fetch(`${BASE_URL}/api/bills/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let data: { error?: string; code?: string } = {};
    try { data = await res.json(); } catch {}
    throw new ManualAccessApiError(data.error || "Could not confirm billing. Keep the cart and try again online.", res.status, data.code);
  }
  const data = await res.json();
  if (typeof data?.bill?.id !== "string") throw new Error("Billing confirmation was unreadable. Keep the cart and check recent bills before retrying.");
  return data;
}

/** Record a payment made TO a supplier (money out). Used by the checkout's
 *  Supplier mode — the grand total is logged in the supplier's payment
 *  history instead of creating a customer sale. */
async function postSupplierPayment(
  supplierId: string,
  payload: { amount: number; method: string; note?: string },
) {
  const res = await fetch(`${BASE_URL}/api/suppliers/${supplierId}/payments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Failed to record supplier payment");
  return data;
}

/* ── Animated running total ─────────────────────────────────────── */
function AnimatedTotal({ value }: { value: number }) {
  const [pulse, setPulse] = useState(false);
  const prev = useRef(value);
  useEffect(() => {
    if (prev.current !== value) {
      prev.current = value;
      setPulse(true);
      const t = setTimeout(() => setPulse(false), 400);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [value]);
  return (
    <span
      className={`font-black tabular-nums transition-all duration-300 ${
        pulse
          ? "text-4xl text-green-600 dark:text-green-400 scale-110"
          : "text-3xl text-foreground scale-100"
      }`}
      style={{ display: "inline-block", transformOrigin: "left center" }}
    >
      ₹{value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
    </span>
  );
}

/* ── Sale complete overlay ──────────────────────────────────────── */
function SuccessOverlay({ billId }: { billId: string }) {
  const [, setLocation] = useLocation();
  useEffect(() => {
    const t = setTimeout(() => setLocation(`/bill/${billId}`), 1600);
    return () => clearTimeout(t);
  }, [billId, setLocation]);
  return (
    <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-background/95 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative flex items-center justify-center">
        <div className="absolute w-40 h-40 rounded-full bg-green-500/10 animate-ping" style={{ animationDuration: "1s" }} />
        <div className="absolute w-28 h-28 rounded-full bg-green-500/20 animate-ping" style={{ animationDuration: "0.8s", animationDelay: "0.1s" }} />
        <div className="w-24 h-24 rounded-full bg-green-500 flex items-center justify-center shadow-2xl shadow-green-500/30 animate-in zoom-in duration-300">
          <CheckCircle2 className="w-12 h-12 text-white" strokeWidth={2.5} />
        </div>
      </div>
      <p className="mt-8 text-2xl font-black text-foreground tracking-wide animate-in slide-in-from-bottom-4 duration-400 delay-200">
        Sale Complete!
      </p>
      <p className="mt-2 text-sm text-muted-foreground animate-in slide-in-from-bottom-4 duration-400 delay-300">
        Opening receipt…
      </p>
    </div>
  );
}

/* ── Memoized cart item row ─────────────────────────────────────── */
interface CartItemRowProps {
  item: {
    productId: string; name: string; sku: string;
    price: number; mrp?: number; quantity: number;
    discountPercent?: number;
    discountAmount?:  number;
    discountType?:    LineDiscountType;
    isManual?: boolean;
    purchasePrice?: number;
  };
  onQtyChange: (productId: string, qty: number) => void;
  onRemove: (productId: string) => void;
  onLineDiscount: (productId: string, type: LineDiscountType, value: number) => void;
  canEditDiscount: boolean;
  categoryDiscountReady: boolean;
  categoryDiscountAllowed: boolean;
  discountBlockReason?: string;
  maxDiscountPercent?: number | null;
}
const CartItemRow = memo(function CartItemRow({ item, onQtyChange, onRemove, onLineDiscount, canEditDiscount, categoryDiscountReady, categoryDiscountAllowed, discountBlockReason, maxDiscountPercent }: CartItemRowProps) {
  const isManual   = !!item.isManual;
  const onSale     = !isManual && item.mrp != null && item.mrp > item.price;
  const eff        = effectivePrice(item);
  const dType      = item.discountType ?? "percent";
  const pct        = item.discountPercent ?? 0;
  const amt        = item.discountAmount ?? 0;
  const hasLineDiscount = (dType === "percent" ? pct : amt) > 0;
  const subtotal   = eff * item.quantity;
  /* Per-product discount cap. In % mode the ceiling is the cap; in ₹ mode it is
     that percent of this item's price. Used to bound the input + clamp edits. */
  const capPct       = maxDiscountPercent != null ? maxDiscountPercent : null;
  const capRupee     = capPct == null ? null : Math.round(item.price * capPct / 100 * 100) / 100;
  const lineInputMax = dType === "percent" ? (capPct ?? 100) : (capRupee ?? item.price);
  const clampLine    = (v: number) => {
    const ceil = dType === "percent" ? capPct : capRupee;
    return ceil != null && v > ceil ? ceil : v;
  };
  return (
    <div className={`rounded-2xl px-4 py-3 border bg-card transition-all ${
      isManual ? "border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/10"
        : hasLineDiscount ? "border-amber-300 dark:border-amber-700"
        : onSale ? "border-red-200 dark:border-red-800"
        : "border-border"
    }`}>
      <div className="flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="font-bold text-sm truncate text-foreground">{item.name}</p>
            {isManual && (
              <span className="shrink-0 text-[10px] font-black px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 leading-none flex items-center gap-1">
                <PencilLine className="w-2.5 h-2.5" /> MANUAL
              </span>
            )}
            {/* The purchase price is mandatory in the Manual Item dialog, so a
                line without one can only be a leftover from before the rule
                (resumed held bill, shared cart from an older tab). Checkout is
                blocked until it is re-added; the amount itself never shows
                here, same as catalogue lines never show their cost. */}
            {isManual && !isValidManualCost(item.purchasePrice) && (
              <span
                className="shrink-0 text-[10px] font-black px-1.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-900/40 text-rose-600 dark:text-rose-400 leading-none"
                title="No purchase price — remove this line and add it again with the purchase price"
                data-testid="badge-manual-cost-missing"
              >
                COST MISSING
              </span>
            )}
            {onSale && (
              <span className="shrink-0 text-[10px] font-black px-1.5 py-0.5 rounded-full bg-red-100 dark:bg-red-900/40 text-red-600 dark:text-red-400 leading-none">
                SALE
              </span>
            )}
            {!isManual && hasLineDiscount && (
              <span className="shrink-0 text-[10px] font-black px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 leading-none">
                {dType === "percent" ? `-${pct}%` : `-₹${amt}`}
              </span>
            )}
          </div>
          {!isManual && <p className="text-xs font-mono text-muted-foreground">{item.sku}</p>}
          <p className="text-xs text-muted-foreground mt-0.5">
            {!isManual && item.mrp != null && item.mrp > eff && (
              <span className="line-through mr-1">MRP ₹{item.mrp.toLocaleString("en-IN")}</span>
            )}
            {!isManual && !item.mrp && hasLineDiscount && (
              <span className="line-through mr-1">₹{item.price.toLocaleString("en-IN")}</span>
            )}
            <span className={`font-bold ${(!isManual && (hasLineDiscount || onSale)) ? "text-red-600 dark:text-red-400" : "text-foreground"}`}>
              ₹{eff.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
            {" × "}{item.quantity} ={" "}
            <span className="font-bold text-foreground">
              ₹{subtotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
            </span>
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => onQtyChange(item.productId, item.quantity - 1)}
            className="w-8 h-8 rounded-full bg-muted hover:bg-muted/80 active:scale-90 flex items-center justify-center transition-all border"
          >
            <Minus className="w-3.5 h-3.5 text-muted-foreground" />
          </button>
          <span className="w-7 text-center font-black text-sm tabular-nums">{item.quantity}</span>
          <button
            onClick={() => onQtyChange(item.productId, item.quantity + 1)}
            className="w-8 h-8 rounded-full bg-muted hover:bg-muted/80 active:scale-90 flex items-center justify-center transition-all border"
          >
            <Plus className="w-3.5 h-3.5 text-muted-foreground" />
          </button>
        </div>
        <button
          onClick={() => onRemove(item.productId)}
          className="w-8 h-8 rounded-full bg-red-50 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-900/40 active:scale-90 flex items-center justify-center transition-all shrink-0 border border-red-200 dark:border-red-800"
        >
          <X className="w-3.5 h-3.5 text-red-500" />
        </button>
      </div>
      {/* Per-line discount input — catalogue items only. Manual lines have
          no MRP / sticker reference, so a "discount %" doesn't apply: the
          cashier types the final price directly in the modal. */}
      {!isManual && categoryDiscountReady && categoryDiscountAllowed && (
      <div className="flex items-center gap-2 mt-2 pl-1 flex-wrap">
        <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
          <Tag className="w-3 h-3" />
          Item discount
        </span>
        {/* %  /  ₹  toggle */}
        <div className="inline-flex rounded-lg border bg-muted/30 overflow-hidden h-8">
          <button
            type="button"
            onClick={() => onLineDiscount(item.productId, "percent", pct)}
            disabled={!canEditDiscount}
            className={`px-2.5 text-xs font-black transition-colors ${
              dType === "percent"
                ? "bg-amber-500 text-white"
                : "text-muted-foreground hover:text-foreground"
            }`}
            aria-label="Percent discount"
          >
            %
          </button>
          <button
            type="button"
            onClick={() => onLineDiscount(item.productId, "amount", amt)}
            disabled={!canEditDiscount}
            className={`px-2.5 text-xs font-black transition-colors border-l ${
              dType === "amount"
                ? "bg-amber-500 text-white"
                : "text-muted-foreground hover:text-foreground"
            }`}
            aria-label="Rupee discount"
          >
            ₹
          </button>
        </div>
        {/* value input — meaning depends on toggle */}
        <div className="relative flex-1 min-w-[100px] max-w-[160px]">
          <input
            type="number"
            min={0}
            max={lineInputMax}
            step={dType === "percent" ? 1 : 0.5}
            inputMode="decimal"
            value={
              dType === "percent"
                ? pct === 0 ? "" : String(pct)
                : amt === 0 ? "" : String(amt)
            }
            placeholder={dType === "percent" ? "0" : "0.00"}
            disabled={!canEditDiscount}
            aria-label={`Item discount for ${item.name}`}
            onChange={(e) => {
              const v = e.target.value === "" ? 0 : parseFloat(e.target.value);
              onLineDiscount(item.productId, dType, clampLine(Number.isFinite(v) ? v : 0));
            }}
            onWheel={(e) => e.currentTarget.blur()}
            className="w-full h-8 pl-2 pr-7 text-xs rounded-lg border bg-muted/40 focus:outline-none focus:ring-2 focus:ring-amber-400/40 font-bold tabular-nums"
          />
          <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-black text-muted-foreground pointer-events-none">
            {dType === "percent" ? "%" : "₹/u"}
          </span>
        </div>
        {capPct != null && (
          <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:bg-amber-950/40 dark:text-amber-400">
            Max {capPct}%
          </span>
        )}
        {hasLineDiscount && (
          <button
            onClick={() => onLineDiscount(item.productId, dType, 0)}
            className="text-[10px] font-bold text-muted-foreground hover:text-foreground underline"
          >
            clear
          </button>
        )}
      </div>
      )}
      {(!categoryDiscountReady || !categoryDiscountAllowed) && <ItemDiscountEditor item={item}
        ready={categoryDiscountReady} allowed={categoryDiscountAllowed} canEdit={canEditDiscount} onChange={onLineDiscount} blockReason={discountBlockReason} maxPercent={maxDiscountPercent} />}
    </div>
  );
});

/* ── Manual / non-inventory item dialog ─────────────────────────
   Lets the cashier bill for something that isn't in the products
   catalogue: a customer's own gift brought in for wrapping, a service
   charge, an ad-hoc one-off item. The line has no SKU, doesn't move
   stock, and prints on the receipt with whatever name was typed here.
─────────────────────────────────────────────────────────────────── */
interface ManualItemModalProps {
  onClose: () => void;
  onAdd:   (input: { name: string; price: number; quantity: number; purchasePrice: number }) => void;
}
const inr2 = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function ManualItemModal({ onClose, onAdd }: ManualItemModalProps) {
  const [name, setName]         = useState("");
  const [costStr, setCostStr]   = useState("");
  const [priceStr, setPriceStr] = useState("");
  const [qty, setQty]           = useState(1);
  const nameRef                 = useRef<HTMLInputElement>(null);
  useEffect(() => { nameRef.current?.focus(); }, []);

  const validName   = name.trim().length > 0 && name.trim().length <= 80;
  /* Every field is required. The purchase price comes first because it is
     what the cashier knows before deciding the selling price, and it is what
     makes the line's profit computable: a blank cost is not "unknown, skip
     it" any more — the item simply cannot be added. 0 is a real answer (a
     service costs nothing); the red border only appears for a typed value
     that is not a storable non-negative number, never for an empty field. */
  const costBlank   = costStr.trim() === "";
  const cost        = parseFloat(costStr);
  const validCost   = isValidManualCost(cost);
  const costError   = !costBlank && !validCost;
  const price       = parseFloat(priceStr);
  const validPrice  = Number.isFinite(price) && price >= 0;
  const canSubmit   = validName && validCost && validPrice && qty > 0;

  const unitProfit  = validCost && validPrice ? price - cost : null;
  const belowCost   = unitProfit != null && unitProfit < 0;

  const submit = () => {
    if (!canSubmit) return;
    onAdd({ name: name.trim(), price, quantity: qty, purchasePrice: cost });
    onClose();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-end md:items-center justify-center bg-black/50 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full md:max-w-sm max-h-[92dvh] overflow-y-auto bg-card rounded-t-3xl md:rounded-3xl border shadow-2xl animate-in slide-in-from-bottom-4 md:zoom-in-95 duration-250">
        <div className="md:hidden flex justify-center pt-3 pb-1">
          <div className="w-10 h-1 rounded-full bg-muted-foreground/30" />
        </div>

        <div className="px-5 pt-4 pb-3 border-b flex items-center justify-between">
          <div>
            <h2 className="text-lg font-black text-foreground flex items-center gap-2">
              <PencilLine className="w-5 h-5 text-amber-500" />
              Manual Item
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Bill a one-off item that isn't in your products list
            </p>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-muted hover:bg-muted/80 flex items-center justify-center transition-all">
            <X className="w-4 h-4 text-muted-foreground" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          {/* Name */}
          <div>
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-1.5 block">
              Item description
            </label>
            <input
              ref={nameRef}
              type="text"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Customer's gift wrap"
              className="w-full h-11 px-3.5 rounded-xl bg-muted border border-border text-foreground text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-400/40 focus:border-amber-400 transition-all"
              onKeyDown={(e) => e.key === "Enter" && submit()}
            />
          </div>

          {/* Purchase price (cost) — required, feeds profit reports only */}
          <div>
            <label htmlFor="manual-item-cost" className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-1.5 block">
              Purchase price (₹) per unit
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground select-none">₹</span>
              <input
                id="manual-item-cost"
                type="number"
                min={0}
                max={MAX_MANUAL_COST}
                step="0.01"
                inputMode="decimal"
                required
                value={costStr}
                onChange={(e) => setCostStr(e.target.value)}
                onWheel={(e) => e.currentTarget.blur()}
                placeholder="What it cost you"
                aria-invalid={costError}
                data-testid="input-manual-purchase-price"
                className={`w-full h-11 pl-8 pr-3 rounded-xl bg-muted border text-foreground font-mono text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-400/40 focus:border-amber-400 transition-all ${costError ? "border-rose-400" : "border-border"}`}
                onKeyDown={(e) => e.key === "Enter" && submit()}
              />
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">
              Used only to work out profit in your reports — never printed on the customer's bill.
            </p>
          </div>

          {/* Selling price */}
          <div>
            <label htmlFor="manual-item-price" className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-1.5 block">
              Selling price (₹) per unit
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground select-none">₹</span>
              <input
                id="manual-item-price"
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                required
                value={priceStr}
                onChange={(e) => setPriceStr(e.target.value)}
                onWheel={(e) => e.currentTarget.blur()}
                placeholder="0.00"
                data-testid="input-manual-price"
                className="w-full h-11 pl-8 pr-3 rounded-xl bg-muted border border-border text-foreground font-mono text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-amber-400/40 focus:border-amber-400 transition-all"
                onKeyDown={(e) => e.key === "Enter" && submit()}
              />
            </div>
          </div>

          {/* Quantity stepper */}
          <div>
            <label className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-1.5 block">
              Quantity
            </label>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setQty((q) => Math.max(1, q - 1))}
                className="w-10 h-10 rounded-full bg-muted hover:bg-muted/80 active:scale-90 flex items-center justify-center transition-all border"
              >
                <Minus className="w-4 h-4 text-muted-foreground" />
              </button>
              <input
                type="number"
                min={1}
                value={qty}
                onChange={(e) => {
                  const v = parseInt(e.target.value, 10);
                  if (Number.isFinite(v) && v >= 1) setQty(v);
                }}
                onWheel={(e) => e.currentTarget.blur()}
                className="flex-1 h-10 text-center font-black text-lg bg-card border rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-400/40 tabular-nums"
              />
              <button
                type="button"
                onClick={() => setQty((q) => q + 1)}
                className="w-10 h-10 rounded-full bg-muted hover:bg-muted/80 active:scale-90 flex items-center justify-center transition-all border"
              >
                <Plus className="w-4 h-4 text-muted-foreground" />
              </button>
            </div>
          </div>

          {/* Live total + profit preview */}
          {validPrice && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3 py-2 text-sm space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-amber-700 dark:text-amber-300 font-bold">Line total</span>
                <span className="font-black text-amber-700 dark:text-amber-300 tabular-nums" data-testid="text-manual-line-total">
                  ₹{inr2(price * qty)}
                </span>
              </div>
              {unitProfit != null ? (
                <div
                  className={`flex items-center justify-between text-xs font-semibold ${belowCost ? "text-rose-600 dark:text-rose-400" : "text-emerald-700 dark:text-emerald-400"}`}
                  data-testid="text-manual-profit-preview"
                >
                  <span>{belowCost ? "Selling below cost" : "Profit"} · cost ₹{inr2(cost * qty)}</span>
                  <span className="tabular-nums">{belowCost ? "−" : ""}₹{inr2(Math.abs(unitProfit * qty))}</span>
                </div>
              ) : (
                <div className="text-[11px] font-semibold text-rose-600 dark:text-rose-400" data-testid="text-manual-cost-required">
                  {costBlank
                    ? "Enter the purchase price to add this item"
                    : cost > MAX_MANUAL_COST
                      ? "Purchase price is too large"
                      : "Purchase price must be 0 or more"}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-5 pb-6 grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={onClose}
            className="py-3.5 rounded-2xl border border-border text-muted-foreground font-bold text-sm hover:bg-muted active:scale-95 transition-all"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!canSubmit}
            className="py-3.5 rounded-2xl bg-amber-500 hover:bg-amber-400 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-amber-500/20 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Plus className="w-4 h-4" />
            Add to Cart
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* Dropdown of returning-customer matches shown under the mobile/name fields.
   `onMouseDown` (not onClick) picks the row so the parent input's onBlur can't
   close the list before the tap registers. */
function CustomerSuggestionDropdown({
  items, onPick,
}: {
  items: { phone: string; name: string | null }[];
  onPick: (c: { phone: string; name: string | null }) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="absolute left-0 right-0 top-full mt-1 z-50 rounded-xl border bg-popover shadow-lg overflow-hidden max-h-64 overflow-y-auto">
      {items.map((c) => (
        <button
          key={c.phone}
          type="button"
          onMouseDown={(e) => { e.preventDefault(); onPick(c); }}
          className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-muted active:bg-muted/70 transition-colors border-b last:border-0"
        >
          <span className="flex items-center gap-2 min-w-0">
            <User className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
            <span className="font-bold text-sm truncate">{c.name || "Unnamed customer"}</span>
          </span>
          <span className="font-mono text-xs text-muted-foreground shrink-0">+91 {c.phone}</span>
        </button>
      ))}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   Ongoing Checkout page
═══════════════════════════════════════════════════════════════════ */
export default function Checkout() {
  const couponQueries = useQueryClient();
  const canEditDiscount = usePermission("checkoutDiscount") === "write";
  const [, setLocation] = useLocation();
  const { items, count, total, removeItem, updateQty, setLineDiscount, addCustomItem, clearCart: rawClearCart, prepareCart, replaceCart: rawReplaceCart } = useCart();
  const clearCart = useCallback(() => { clearManualApproval(); rawClearCart(); }, [rawClearCart]);
  const replaceCart = useCallback((...args: Parameters<typeof rawReplaceCart>) => {
    clearManualApproval(); rawReplaceCart(...args);
  }, [rawReplaceCart]);
  const manualGate = useManualBillingGate();
  const categoryPolicy = useCategoryDiscounts(items);
  const [showManualModal, setShowManualModal] = useState(false);
  const openManualRef = useRef<() => Promise<void>>(async () => {});
  openManualRef.current = async () => {
    const g = await manualGate.ensureAccess({ validate: true });
    if (g) setShowManualModal(true);
  };
  const [showHoldModal, setShowHoldModal] = useState(false);
  const [showHeldBillsModal, setShowHeldBillsModal] = useState(false);
  const [cartSwapPending, setCartSwapPending] = useState(false);

  const { data: heldBills = [], isLoading: isLoadingHeldBills, error: heldBillsError, refetch: refetchHeldBills } = useHeldBills();
  const holdBill = useHoldBill();
  const resumeHeldBill = useResumeHeldBill();
  const discardHeldBill = useDiscardHeldBill();

  const applyHeldBillError = (error: unknown) => {
    if (error instanceof HeldBillRequestError && error.cart) {
      replaceCart(error.cart.items, error.cart.revision);
    }
    toast.error(error instanceof Error ? error.message : "Held bill action failed");
  };

  const handleHoldBill = async (name: string, note: string) => {
    if (cartSwapPending) return;
    setCartSwapPending(true);
    try {
      const expectedRevision = await prepareCart();
      const data = await holdBill.mutateAsync({
        customerName: name || undefined,
        note: note || undefined,
        expectedRevision,
      });
      replaceCart([], data.revision);
      setShowHoldModal(false);
      toast.success("Bill put on hold");
    } catch (error) {
      applyHeldBillError(error);
    } finally {
      setCartSwapPending(false);
    }
  };

  const handleResumeBill = async (id: string) => {
    if (cartSwapPending) return;
    setCartSwapPending(true);
    try {
      const expectedRevision = await prepareCart();
      const data = await resumeHeldBill.mutateAsync({ id, expectedRevision });
      replaceCart(data.items, data.revision);
      setShowHeldBillsModal(false);
      toast.success("Bill resumed");
    } catch (error) {
      applyHeldBillError(error);
    } finally {
      setCartSwapPending(false);
    }
  };

  const handleDiscardBill = (id: string) => {
    discardHeldBill.mutate(id, {
      onSuccess: () => toast.success("Held bill discarded"),
      onError: (err) => toast.error(err.message),
    });
  };

  /* ── Deep-link: open Manual Item dialog from the nav ──
     The "Manual Bill" entry in BottomNav / SideNav both navigates to
     /checkout?manual=1 AND dispatches a window event. We honour either
     trigger so the dialog opens on a cold load (URL flag) or while
     already on this page (event), and we strip the flag so a refresh /
     back navigation doesn't keep re-opening it. */
  useEffect(() => {
    if (typeof window === "undefined") return;

    const consumeUrlFlag = () => {
      const params = new URLSearchParams(window.location.search);
      if (params.get("manual") === "1") {
        void openManualRef.current();
        params.delete("manual");
        const cleaned = params.toString();
        const newUrl = window.location.pathname + (cleaned ? `?${cleaned}` : "") + window.location.hash;
        window.history.replaceState({}, "", newUrl);
      }
    };

    consumeUrlFlag();

    const onOpen = () => void openManualRef.current();
    window.addEventListener("checkout:open-manual", onOpen);
    return () => window.removeEventListener("checkout:open-manual", onOpen);
  }, []);

  /* "You save" = sale-price savings + per-line discount savings (does NOT include
     the global Discount field, which is added separately further below). */
  const totalSavings = items.reduce((sum, i) => {
    const eff       = effectivePrice(i);
    const reference = i.mrp != null ? i.mrp : i.price;
    return sum + Math.max(0, reference - eff) * i.quantity;
  }, 0);
  const isOnline = useOnline();
  const { pendingCount, enqueue, syncAll } = useOfflineQueue();
  const { upiId, dynamicQrMode, name: storeName } = useStoreSettings();

  const [paymentMode, setPaymentMode] = useState<PaymentMode>("cash");
  const paymentModeRef = useRef<PaymentMode>("cash");
  const [customerName, setCustomerName] = useState("");
  /* True only when we filled the name from a previous-bill lookup. Lets the UI
   * show a subtle "from previous visits" hint AND lets us safely overwrite it
   * on a new lookup. If the user typed manually, we leave their value alone. */
  const [nameAutoFilled, setNameAutoFilled] = useState(false);
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState("");
  /* Lets a blank-number submit put the cursor straight into the field. */
  const phoneInputRef = useRef<HTMLInputElement>(null);
  /* ── Customer typeahead ──────────────────────────────────────────────
     Live suggestions of returning customers while the cashier types either a
     mobile OR a name. Picking one fills both fields. `custField` tracks which
     input is active so the dropdown renders under it (and closes on blur). */
  const [custSuggestions, setCustSuggestions] = useState<{ phone: string; name: string | null }[]>([]);
  const [custField, setCustField] = useState<"phone" | "name" | null>(null);
  const [custQuery, setCustQuery] = useState("");
  /* Lookup state — purely cosmetic (spinner + hint). Failures stay silent
   * because this is an auxiliary convenience, not core checkout flow. */
  const [lookingUp, setLookingUp] = useState(false);
  const [loading, setLoading] = useState(false);
  /* Synchronous in-flight guard. `loading` state alone can't prevent a fast
     double-tap (React commits it a frame later), and the offline path never
     sets loading at all — so a double submit could create two bills / two
     queued bills. This ref flips instantly and is checked at handler entry. */
  const submittingRef = useRef(false);
  const [successBillId, setSuccessBillId] = useState<string | null>(null);

  /* Customer (default) vs Supplier mode. In Supplier mode the grand total is
     recorded as a payment to the chosen supplier instead of a customer sale. */
  const [partyType, setPartyType] = useState<"customer" | "supplier">("customer");
  const [supplierId, setSupplierId] = useState("");
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    fetch(`${BASE_URL}/api/suppliers`)
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setSuppliers(Array.isArray(d) ? d.map((s: { id: string; name: string }) => ({ id: s.id, name: s.name })) : []))
      .catch(() => {});
  }, []);

  const [discountValue, setDiscountValue] = useState("");
  const [discountType, setDiscountType]   = useState<"percent" | "amount">("percent");

  const discountNum = parseFloat(discountValue) || 0;
  /* A whole-bill discount reduces every line, so it is not allowed when the
     cart holds any item whose category/supplier has checkout discounts off. */
  const billDiscountBlocked = categoryPolicy.anyBlocked();
  useEffect(() => {
    if (billDiscountBlocked && discountValue !== "") setDiscountValue("");
  }, [billDiscountBlocked, discountValue]);
  const [appliedCoupon, setAppliedCoupon] = useState<CouponPreview | null>(null);

  /* Mirror the server's arithmetic step for step (bills.ts checkout): it
     normalises every line to paise BEFORE summing, rounds the discount, then
     settles the final figure at the nearest whole rupee. Summing raw floats
     here instead would occasionally land a paise out and flip the rupee, so the
     QR would charge one amount and the receipt would print another. */
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const normalizedSubtotal = r2(
    items.reduce((s, i) => s + r2(r2(effectivePrice(i)) * i.quantity), 0),
  );
  /* Smallest per-product discount cap in the cart. A whole-bill discount can't
     exceed it, so bound the input: % mode caps at the percent, ₹ mode at that
     percent of the subtotal. null = nothing in the cart is capped. */
  const billDiscountCap   = categoryPolicy.minCap();
  const billDiscountMax   = discountType === "percent"
    ? Math.min(100, billDiscountCap ?? 100)
    : (billDiscountCap != null ? r2(normalizedSubtotal * billDiscountCap / 100) : normalizedSubtotal);

  const couponActive = partyType === "customer" && appliedCoupon !== null;
  const couponQuoteCurrent = !couponActive || (
    appliedCoupon.customerPhone === phone.trim() &&
    appliedCoupon.subtotal === normalizedSubtotal
  );
  const discountAmount = couponActive
    ? Math.min(normalizedSubtotal, r2(appliedCoupon.discountType === "percent"
      ? normalizedSubtotal * appliedCoupon.discountValue / 100 : appliedCoupon.discountValue))
    : discountNum > 0
    ? discountType === "percent"
      ? Math.min(r2(normalizedSubtotal * discountNum / 100), normalizedSubtotal)
      : Math.min(r2(discountNum), normalizedSubtotal)
    : 0;

  const exactTotal = Math.max(0, r2(normalizedSubtotal - discountAmount));
  const finalTotal = Math.round(exactTotal);
  const roundOff   = finalTotal - exactTotal;

  const qrActive = dynamicQrMode && !!upiId && paymentMode === "upi";

  const upiUrl = qrActive
    ? `upi://pay?pa=${encodeURIComponent(upiId)}&am=${finalTotal.toFixed(2)}&cu=INR&tn=${encodeURIComponent(`${storeName || "Shop"} Sale`)}`
    : "";

  /* Every customer bill needs the customer's 10-digit mobile number (the
     server refuses checkout without it). A blank field is only flagged when
     the cashier tries to complete the sale; a partially typed number shows
     its format error straight away. */
  const validatePhone = customerPhoneFormatError;

  /* Auto-fill the customer name as soon as the phone hits 10 digits AND
   * matches a returning customer. Won't clobber a name the cashier already
   * typed manually (only overwrites an empty field or a previous auto-fill). */
  useEffect(() => {
    if (!/^\d{10}$/.test(phone)) {
      // Clear the auto-fill flag (but not the typed name) when phone shrinks
      if (nameAutoFilled) {
        setCustomerName("");
        setNameAutoFilled(false);
      }
      return;
    }
    // Bail if user has typed a name themselves — don't overwrite their input
    if (customerName.trim() && !nameAutoFilled) return;

    const controller = new AbortController();
    setLookingUp(true);
    fetch(`${BASE_URL}/api/customers/${phone}`, { signal: controller.signal })
      .then((r) => r.ok ? r.json() : null)
      .then((data) => {
        if (!data) return;
        const fetched = data.bills?.[0]?.customerName ?? null;
        if (fetched) {
          setCustomerName(fetched);
          setNameAutoFilled(true);
        }
      })
      .catch(() => { /* network blip — silent, this is auxiliary */ })
      .finally(() => setLookingUp(false));

    return () => controller.abort();
    // We deliberately omit customerName/nameAutoFilled from deps — the lookup
    // is triggered by the phone field reaching 10 digits, not by every keystroke
    // in the name field. Re-running on name change would re-fire the network
    // request and could overwrite the cashier's edit mid-typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone]);

  /* Fetch customer suggestions as the cashier types a mobile or name (min 2
     chars). Debounced; only while a customer field is focused. */
  useEffect(() => {
    const q = custQuery.trim();
    if (!custField || q.length < 2) { setCustSuggestions([]); return; }
    const controller = new AbortController();
    const t = setTimeout(() => {
      fetch(`${BASE_URL}/api/customers/search?q=${encodeURIComponent(q)}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : []))
        .then((data) => { if (Array.isArray(data)) setCustSuggestions(data); })
        .catch(() => { /* silent — auxiliary */ });
    }, 200);
    return () => { clearTimeout(t); controller.abort(); };
  }, [custQuery, custField]);

  /* Pick a returning customer from the dropdown — fills both fields. */
  const pickCustomer = useCallback((c: { phone: string; name: string | null }) => {
    const digits = (c.phone ?? "").replace(/\D/g, "").slice(0, 10);
    setPhone(digits);
    setPhoneError("");
    if (c.name) { setCustomerName(c.name); setNameAutoFilled(true); }
    setCustSuggestions([]);
    setCustField(null);
  }, []);

  const selectPaymentMode = (pm: PaymentMode) => {
    paymentModeRef.current = pm;
    setPaymentMode(pm);
  };

  const handleQtyChange = useCallback(
    (productId: string, qty: number) => {
      playTick();
      updateQty(productId, qty);
    },
    [updateQty],
  );

  const handleLineDiscount = useCallback(
    (productId: string, type: LineDiscountType, value: number) => {
      if (value>0 && (!canEditDiscount || !categoryPolicy.allowed(productId))) return;
      // Enforce the per-product cap even if the input's max is bypassed.
      let v = value;
      const cap = categoryPolicy.capFor(productId);
      if (v > 0 && cap != null) {
        const item = items.find((i) => i.productId === productId);
        const ceil = type === "amount" ? (item ? r2(item.price * cap / 100) : v) : cap;
        if (v > ceil) v = ceil;
      }
      setLineDiscount(productId, type, v);
    },
    [setLineDiscount, canEditDiscount, categoryPolicy, items],
  );

  /* Build the items payload sent to /api/bills/checkout. We send the
     EFFECTIVE per-unit price (after the line discount) as `price`, and the
     reference (MRP, or sticker if no MRP) as `mrp` so the receipt can show
     the savings line correctly.

     Manual / non-inventory cart lines (`isManual`) are sent as
     `{ name, price, quantity, purchasePrice? }` with NO productId — the
     server skips the stock decrement, writes the typed name as
     `custom_name`, and stores the typed cost so profit reports can net it. */
  const buildCheckoutItems = (): CheckoutPayloadItem[] =>
    items.map((i) => {
      if (i.isManual) {
        return {
          name:     i.name,
          quantity: i.quantity,
          price:    i.price,
          ...(i.purchasePrice != null ? { purchasePrice: i.purchasePrice } : {}),
        };
      }
      const eff       = effectivePrice(i);
      const hasLine   = eff < i.price - 0.001;
      const reference = i.mrp != null ? i.mrp : (hasLine ? i.price : undefined);
      const dType     = i.discountType ?? "percent";
      const dValue    = dType === "amount" ? (i.discountAmount ?? 0) : (i.discountPercent ?? 0);
      return {
        productId:        i.productId,
        quantity:         i.quantity,
        price:            eff,
        mrp:              reference,
        // i.price is the sticker price (sale price if on sale), pre-cashier-discount.
        // Only send the breakdown fields when the cashier actually applied a line discount.
        ...(hasLine && dValue > 0 ? {
          preDiscountPrice: i.price,
          discountType:     dType,
          discountValue:    dValue,
        } : {}),
      };
    });

  /* Supplier mode only records a payment amount — the lines are not billed,
     so a stray uncosted manual line must not block that path. */
  const uncostedManual = partyType === "supplier" ? undefined : findUncostedManualLine(items);

  const handleCheckout = async () => {
    const categoryIssue = partyType==="customer" ? categoryPolicy.validate(discountNum, discountType, normalizedSubtotal) : null;
    if(categoryIssue){toast.error(categoryIssue);return;}
    const checkoutSession = useAuth.getState();
    const sameCheckoutSession = () => {
      const a = useAuth.getState();
      return a.isLoggedIn && a.staffId === checkoutSession.staffId && a.role === checkoutSession.role && a.sessionGeneration === checkoutSession.sessionGeneration;
    };
    if (couponActive) {
      if (!isOnline) { toast.error("Coupon billing needs an internet connection. Remove the coupon to bill offline."); return; }
      if (!couponQuoteCurrent || discountNum > 0) { toast.error("Apply the coupon again after updating the cart or customer. Manual bill discounts cannot be combined with coupons."); return; }
    }
    // Apply before both live billing and offline enqueue. Never silently
    // remove existing discounts when access is revoked or a bill resumed.
    if (!canEditDiscount && (discountNum > 0 || items.some(item =>
      (item.discountType === "amount" ? item.discountAmount ?? 0 : item.discountPercent ?? 0) > 0))) {
      toast.error("Ask the owner to allow Edit Checkout Discount in Staff Permissions.");
      playError();
      return;
    }
    /* ── Supplier mode: record a payment to the supplier (money out) ── */
    if (partyType === "supplier") {
      if (!supplierId) { toast.error("Select a supplier first"); playError(); return; }
      if (finalTotal <= 0) { toast.error("Add items or an amount first"); playError(); return; }
      if (!isOnline) { toast.error("Supplier payments need an internet connection"); return; }
      if (submittingRef.current) return;
      submittingRef.current = true;
      setLoading(true);
      try {
        const method = paymentModeRef.current === "upi" ? "upi" : "cash";
        await postSupplierPayment(supplierId, {
          amount: finalTotal,
          method,
          note: count > 0 ? `${count} item${count !== 1 ? "s" : ""} via checkout` : undefined,
        });
        playCheckoutSuccess();
        const supName = suppliers.find((s) => s.id === supplierId)?.name ?? "supplier";
        toast.success(`₹${finalTotal.toLocaleString("en-IN", { maximumFractionDigits: 0 })} paid to ${supName}`);
        clearCart();
        setSupplierId("");
      } catch (e) {
        playError();
        toast.error((e as Error).message || "Failed to record supplier payment");
      } finally {
        setLoading(false);
        submittingRef.current = false;
      }
      return;
    }

    if (!items.length) return;

    /* A manual line without a purchase price would be refused by the server
       (and would land in the offline queue as a bill that can never sync), so
       stop here with the same message the button already shows. */
    if (uncostedManual) {
      toast.error(uncostedManualLineMessage(uncostedManual.name));
      playError();
      return;
    }

    /* The customer's mobile number is required on every bill (cash, UPI and
       credit alike) — the server refuses checkout without it, and offline the
       bill would sit in the queue unable to sync. Flag the field, put the
       cursor in it and stop; this runs before the offline branch on purpose. */
    if (!isCompleteCustomerPhone(phone)) {
      setPhoneError(customerPhoneSubmitError(phone));
      toast.error(CUSTOMER_PHONE_REQUIRED_TOAST);
      playError();
      phoneInputRef.current?.focus();
      phoneInputRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }

    /* Staff manual bills need online approval; never queued offline. */
    let manualToken: string | undefined;
    if (!manualGate.isOwner && items.some((i) => i.isManual)) {
      if (!isOnline) { toast.error("Manual bills need an internet connection for staff."); playError(); return; }
      if (submittingRef.current) return;
      const g = await manualGate.ensureAccess({ validate: false });
      if (!g?.token) return;
      manualToken = g.token;
    }

    /* Committed to submitting — block re-entry from a double-tap. */
    if (submittingRef.current) return;
    submittingRef.current = true;

    if (!isOnline) {
      enqueue({
        items: buildCheckoutItems(),
        paymentMode: paymentModeRef.current,
        customerName: customerName.trim() || undefined,
        customerPhone: phone,
        discount:     discountNum > 0 ? discountNum : undefined,
        discountType: discountNum > 0 ? discountType : undefined,
        total: finalTotal,
        itemsCount: count,
      });
      playCheckoutSuccess();
      clearCart();
      /* Short cooldown before re-arming: the cart is cleared asynchronously,
         so a rapid second tap could otherwise re-queue the same (stale) cart
         before the button's disabled state re-renders. */
      setTimeout(() => { submittingRef.current = false; }, 800);
      return;
    }

    setLoading(true);
    try {
      if (!sameCheckoutSession()) return;
      const result = await postCheckout({
        items: buildCheckoutItems(),
        paymentMode: paymentModeRef.current,
        customerName: customerName.trim() || undefined,
        customerPhone: phone,
        discount:     discountNum > 0 ? discountNum : undefined,
        discountType: discountNum > 0 ? discountType : undefined,
        couponCode: couponActive ? appliedCoupon.code : undefined,
        couponDiscountAmount: couponActive ? appliedCoupon.discountAmount : undefined,
        ...(manualToken ? { manualAccessToken: manualToken } : {}),
      });
      if (!sameCheckoutSession()) return;
      playCheckoutSuccess();
      clearManualApproval();
      clearCart();
      setAppliedCoupon(null);
      if (couponActive) void couponQueries.invalidateQueries({ queryKey: getListCouponsQueryKey() });
      setSuccessBillId(result.bill.id);
    } catch (err: unknown) {
      if (!sameCheckoutSession()) return;
      playError();
      const code = err instanceof ManualAccessApiError ? err.code : undefined;
      if (err instanceof ManualAccessApiError && err.status === 403 && code === "MANUAL_ACCESS_REQUIRED") {
        clearManualApproval();
        toast.error("Manual billing approval expired. Enter the current key again.");
        return;
      }
      if (err instanceof ManualAccessApiError && err.status === 409 && code === "MANUAL_ACCESS_USED") {
        toast.error("This approval was already used for a saved bill. Check recent bills before billing again; your cart is kept.");
        return;
      }
      toast.error((err as Error).message || "Checkout failed");
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  };

  const hasItems = items.length > 0;

  return (
    <div className="relative flex flex-col h-full bg-background text-foreground">
      {manualGate.gate}
      {successBillId && <SuccessOverlay billId={successBillId} />}
      {showManualModal && (
        <ManualItemModal
          onClose={() => setShowManualModal(false)}
          onAdd={(input) => {
            addCustomItem(input);
            playTick();
          }}
        />
      )}
      {showHoldModal && (
        <HoldBillModal
          onClose={() => setShowHoldModal(false)}
          onConfirm={handleHoldBill}
          isPending={cartSwapPending || holdBill.isPending}
          isOnline={isOnline}
        />
      )}
      {showHeldBillsModal && (
        <HeldBillsModal
          onClose={() => setShowHeldBillsModal(false)}
          bills={heldBills}
          onResume={handleResumeBill}
          onDiscard={handleDiscardBill}
          isLoading={isLoadingHeldBills}
          isResuming={cartSwapPending || resumeHeldBill.isPending}
          isDiscarding={discardHeldBill.isPending}
          activeCartCount={count}
          error={heldBillsError as Error | null}
          onRetry={refetchHeldBills}
          isOnline={isOnline}
        />
      )}

      {/* ── Offline / pending sync banner ── */}
      {(!isOnline || pendingCount > 0) && (
        <div
          className={`flex items-center justify-between gap-2 px-4 py-1.5 text-xs font-bold ${
            !isOnline ? "bg-red-600 text-white" : "bg-amber-500 text-white"
          }`}
        >
          <div className="flex items-center gap-1.5">
            <WifiOff className="w-3 h-3" />
            {!isOnline
              ? "Offline — bills will be saved and synced when reconnected"
              : `${pendingCount} bill${pendingCount !== 1 ? "s" : ""} pending sync`}
          </div>
          {isOnline && pendingCount > 0 && (
            <button onClick={syncAll} className="flex items-center gap-1 underline underline-offset-2">
              <RefreshCw className="w-3 h-3" /> Sync now
            </button>
          )}
        </div>
      )}

      {/* ── Page header ── */}
      <div className="flex items-center justify-between px-4 py-3 bg-card border-b shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-green-100 dark:bg-green-900/40">
            <ShoppingCart className="w-4 h-4 text-green-600 dark:text-green-400" />
          </div>
          <div>
            <h1 className="text-base font-black leading-none">Ongoing</h1>
            <p className="text-[10px] text-muted-foreground mt-0.5">
              {hasItems
                ? `${count} item${count !== 1 ? "s" : ""} · review and complete the sale`
                : "No items in cart yet"}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowHeldBillsModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/30 dark:text-indigo-400 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 font-bold text-xs transition-all active:scale-95 relative"
          >
            <Clock className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Held Bills</span>
            {heldBills.length > 0 && (
              <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-indigo-500 text-[9px] font-black text-white">
                {heldBills.length}
              </span>
            )}
          </button>
          <button
            onClick={() => setLocation("/scan")}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary/10 text-primary hover:bg-primary/20 font-bold text-xs transition-all active:scale-95"
          >
            <ScanLine className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Scan</span>
          </button>
        </div>
      </div>

      {/* ── Empty state ── */}
      {!hasItems && (
        <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground px-6 text-center gap-4">
          <div className="w-20 h-20 rounded-3xl bg-muted flex items-center justify-center">
            <ShoppingCart className="w-10 h-10 opacity-30" />
          </div>
          <div>
            <p className="font-black text-lg text-foreground">Cart is empty</p>
            <p className="text-sm mt-1 leading-relaxed">
              No items added yet. Go to the Scan page, scan products, and they'll appear here.
            </p>
          </div>
          <div className="flex flex-col gap-2 w-full max-w-xs">
            <button
              onClick={() => setLocation("/scan")}
              className="flex items-center justify-center gap-2 px-6 py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold text-sm shadow-lg active:scale-95 transition-all"
            >
              <ScanLine className="w-4 h-4" />
              Start Scanning
            </button>
            <button
              onClick={() => void openManualRef.current()}
              className="flex items-center justify-center gap-2 px-6 py-3 rounded-2xl border-2 border-amber-400 text-amber-600 dark:text-amber-400 font-bold text-sm hover:bg-amber-50 dark:hover:bg-amber-950/20 active:scale-95 transition-all"
            >
              <PencilLine className="w-4 h-4" />
              Add Manual Item
            </button>
          </div>
        </div>
      )}

      {/* ── Cart + payment (when items exist) ── */}
      {hasItems && (
        <>
          <div className="flex-1 overflow-y-auto">
            {/* Cart items */}
            <div className="px-4 pt-4 space-y-2">
              <div className="flex items-center justify-between mb-1">
                <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest">
                  Cart · {count} item{count !== 1 ? "s" : ""}
                </p>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => {
                      if (couponActive) { toast.error("Remove the coupon before holding this bill. Apply it again when resumed."); return; }
                      if (!isOnline) { toast.error("Cannot hold bill while offline"); return; }
                      setShowHoldModal(true);
                    }}
                    className={`flex items-center gap-1 text-xs font-semibold transition-colors ${!isOnline ? "text-muted-foreground cursor-not-allowed opacity-50" : "text-indigo-500 hover:text-indigo-600"}`}
                    disabled={!isOnline}
                    title={!isOnline ? "Unavailable offline" : ""}
                  >
                    <PauseCircle className="w-3 h-3" /> Hold bill
                  </button>
                  <button
                    onClick={() => void openManualRef.current()}
                    className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400 hover:text-amber-700 font-semibold transition-colors"
                  >
                    <PencilLine className="w-3 h-3" /> Manual item
                  </button>
                  <button
                    onClick={clearCart}
                    className="flex items-center gap-1 text-xs text-red-500 hover:text-red-600 font-semibold transition-colors"
                  >
                    <Trash2 className="w-3 h-3" /> Clear all
                  </button>
                </div>
              </div>
              {categoryPolicy.isError && <CategoryDiscountLoadError loading={categoryPolicy.isFetching} retry={()=>void categoryPolicy.refetch()} />}
              {items.map((item) => (
                <CartItemRow
                  key={item.productId}
                  item={item}
                  onQtyChange={handleQtyChange}
                  onRemove={removeItem}
                  onLineDiscount={handleLineDiscount}
                  canEditDiscount={canEditDiscount}
                  categoryDiscountReady={categoryPolicy.ready}
                  categoryDiscountAllowed={categoryPolicy.allowed(item.productId)}
                  discountBlockReason={categoryPolicy.blockReason(item.productId)}
                  maxDiscountPercent={categoryPolicy.capFor(item.productId)}
                />
              ))}
            </div>

            {/* Grand total card */}
            <div className="px-4 pt-4">
              <div className="bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800 rounded-2xl px-4 py-3 flex items-center justify-between">
                <div>
                  <p className="text-xs text-muted-foreground font-medium">Grand Total</p>
                  <AnimatedTotal value={finalTotal} />
                  {discountAmount > 0 && (
                    <p className="text-xs text-muted-foreground mt-0.5 line-through">
                      ₹{total.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </p>
                  )}
                  {/* Say so out loud: the cashier is collecting a different
                      figure from the one the lines add up to. */}
                  {Math.abs(roundOff) >= 0.005 && (
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Rounded {roundOff > 0 ? "up" : "down"} from ₹
                      {exactTotal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground mt-1">
                    {items.length} product{items.length !== 1 ? "s" : ""} · {count} unit{count !== 1 ? "s" : ""}
                  </p>
                  {(totalSavings > 0 || discountAmount > 0) && (
                    <p className="text-xs font-bold text-red-600 dark:text-red-400 mt-0.5">
                      You save ₹{(totalSavings + discountAmount).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 🎉
                    </p>
                  )}
                </div>
                <div className="w-12 h-12 rounded-2xl bg-green-100 dark:bg-green-900/40 flex items-center justify-center">
                  <Receipt className="w-6 h-6 text-green-600 dark:text-green-400" />
                </div>
              </div>
            </div>

            {/* Discount */}
            <div className="px-4 pt-3">
              <div className="bg-card border rounded-2xl px-4 py-3 space-y-2">
                <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5" /> Discount
                  <span className="normal-case font-medium text-muted-foreground/60">(optional)</span>
                </p>
                {!canEditDiscount && <p data-testid="checkout-discount-restricted" className="text-xs text-muted-foreground">
                  Owner permission is required to edit checkout discounts.
                </p>}
                {billDiscountBlocked && <div data-testid="checkout-discount-blocked" className="inline-flex items-center gap-1.5 rounded-full border border-rose-200/70 bg-rose-50 px-3 py-1 text-xs font-bold tracking-tight text-rose-600 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-400">
                  <Ban className="w-3.5 h-3.5 shrink-0" strokeWidth={2.5} /> No discount allowed for this product
                </div>}
                {!billDiscountBlocked && billDiscountCap != null && <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-300/70 bg-amber-50 px-3 py-1 text-xs font-bold tracking-tight text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-400">
                  Max {billDiscountCap}% on this bill (lowest product limit in cart)
                </div>}
                {partyType === "customer" && <CheckoutCoupon
                  subtotal={normalizedSubtotal}
                  customerPhone={phone.trim()}
                  isOnline={isOnline}
                  enabled={partyType === "customer"}
                  manualDiscount={discountNum}
                  applied={appliedCoupon}
                  onChange={setAppliedCoupon}
                />}
                <div className="flex items-center gap-2">
                  <div className="flex rounded-xl border overflow-hidden shrink-0">
                    <button
                      type="button"
                      onClick={() => setDiscountType("percent")}
                      disabled={!canEditDiscount || couponActive || billDiscountBlocked}
                      className={`px-3 py-1.5 text-xs font-black transition-colors ${discountType === "percent" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/80"}`}
                    >
                      %
                    </button>
                    <button
                      type="button"
                      onClick={() => setDiscountType("amount")}
                      disabled={!canEditDiscount || couponActive || billDiscountBlocked}
                      className={`px-3 py-1.5 text-xs font-black transition-colors ${discountType === "amount" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/80"}`}
                    >
                      ₹
                    </button>
                  </div>
                  <input
                    type="number"
                    min="0"
                    max={billDiscountMax}
                    step="1"
                    value={discountValue}
                    disabled={!canEditDiscount || couponActive || billDiscountBlocked}
                    aria-label="Bill discount"
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === "") { setDiscountValue(""); return; }
                      const n = parseFloat(raw);
                      setDiscountValue(Number.isFinite(n) && n > billDiscountMax ? String(billDiscountMax) : raw);
                    }}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder={discountType === "percent" ? "e.g. 10" : "e.g. 50"}
                    className="flex-1 h-9 px-3 rounded-xl bg-muted border text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary"
                  />
                  {discountAmount > 0 && (
                    <span className="text-sm font-black text-green-600 dark:text-green-400 shrink-0 tabular-nums">
                      −₹{discountAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Payment mode */}
            <div className="px-4 pt-5">
              <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2.5 flex items-center gap-1.5">
                <Wallet className="w-3.5 h-3.5" /> Payment Mode
              </p>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    {
                      value: "cash" as PaymentMode,
                      label: "Cash",
                      Icon: Banknote,
                      activeClass: "bg-amber-50 dark:bg-amber-950/30 border-amber-400 dark:border-amber-600",
                      iconClass: "bg-amber-100 dark:bg-amber-900/40 text-amber-600 dark:text-amber-400",
                      textClass: "text-amber-700 dark:text-amber-300",
                    },
                    {
                      value: "upi" as PaymentMode,
                      label: "UPI",
                      Icon: Smartphone,
                      activeClass: "bg-blue-50 dark:bg-blue-950/30 border-blue-400 dark:border-blue-600",
                      iconClass: "bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-400",
                      textClass: "text-blue-700 dark:text-blue-300",
                    },
                    {
                      value: "credit" as PaymentMode,
                      label: "Credit",
                      Icon: HandCoins,
                      activeClass: "bg-rose-50 dark:bg-rose-950/30 border-rose-400 dark:border-rose-600",
                      iconClass: "bg-rose-100 dark:bg-rose-900/40 text-rose-600 dark:text-rose-400",
                      textClass: "text-rose-700 dark:text-rose-300",
                    },
                  ] as const
                ).map(({ value, label, Icon, activeClass, iconClass, textClass }) => {
                  const active = paymentMode === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => selectPaymentMode(value)}
                      className={`flex flex-col items-center gap-1.5 px-2 py-3 rounded-2xl border-2 transition-all active:scale-95 ${
                        active ? activeClass : "border-border bg-muted/40 hover:bg-muted"
                      }`}
                    >
                      <div
                        className={`w-8 h-8 rounded-full flex items-center justify-center ${
                          active ? iconClass : "bg-muted text-muted-foreground"
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="text-center leading-tight">
                        <p className={`font-black text-xs ${active ? textClass : "text-muted-foreground"}`}>
                          {label}
                        </p>
                        {active && (
                          <p className={`text-[9px] font-bold ${textClass}`}>Selected ✓</p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
              {paymentMode === "credit" && (
                <p className="mt-2 text-[11px] font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                  <HandCoins className="w-3 h-3" />
                  Recorded as unpaid. Customer mobile is required so you can collect later.
                </p>
              )}
            </div>

            {/* ── Dynamic UPI QR panel — auto-shows when UPI selected (customer sales only) ── */}
            {qrActive && partyType === "customer" && (
              <div className="px-4 pt-4">
                <div className="rounded-2xl border-2 border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/30 overflow-hidden">
                  <div className="px-4 py-3 border-b border-indigo-200 dark:border-indigo-800 flex items-center gap-2">
                    <QrCode className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <span className="font-black text-sm text-indigo-700 dark:text-indigo-300">Scan &amp; Pay via UPI</span>
                  </div>
                  <div className="flex flex-col items-center gap-3 py-5 px-4">
                    <div className="bg-white p-3 rounded-2xl shadow-md">
                      <QRCodeSVG
                        value={upiUrl}
                        size={210}
                        level="M"
                        fgColor="#000000"
                        bgColor="#ffffff"
                      />
                    </div>
                    <div className="text-center">
                      <p className="text-base font-black text-indigo-700 dark:text-indigo-300">
                        ₹{finalTotal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </p>
                      <p className="text-[11px] text-muted-foreground mt-0.5 font-mono">{upiId}</p>
                    </div>
                    <p className="text-[11px] text-center text-muted-foreground leading-relaxed">
                      Ask customer to scan with any UPI app.<br />
                      After they pay, tap <b>Payment Received</b> below.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Customer / Supplier toggle */}
            <div className="px-4 pt-4">
              <div className="grid grid-cols-2 gap-2 p-1 bg-muted rounded-2xl">
                {(["customer", "supplier"] as const).map((t) => {
                  const active = partyType === t;
                  const Icon = t === "customer" ? User : Truck;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setPartyType(t)}
                      className={`h-11 rounded-xl text-sm font-black flex items-center justify-center gap-2 transition-all ${
                        active ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      {t === "customer" ? "Customer" : "Supplier"}
                    </button>
                  );
                })}
              </div>
            </div>

            {partyType === "supplier" && (
              <div className="px-4 pt-4 pb-4">
                <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2 flex items-center gap-1.5">
                  <Truck className="w-3.5 h-3.5" /> Select Supplier
                  <span className="normal-case font-bold text-amber-600 dark:text-amber-400">(payment will be recorded to them)</span>
                </p>
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className="w-full h-12 px-3 rounded-xl bg-muted border border-border text-foreground text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary"
                >
                  <option value="">— Choose a supplier —</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                {suppliers.length === 0 && (
                  <p className="text-[11px] text-muted-foreground mt-1.5">No suppliers yet — add one from the Suppliers page.</p>
                )}
                <p className="text-[11px] text-muted-foreground mt-2 leading-relaxed">
                  The grand total <b className="text-foreground">₹{finalTotal.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</b> will be logged in this supplier's payment history. No stock is changed.
                </p>
              </div>
            )}

            {partyType === "customer" && (<>
            {/* Customer phone — first because typing it auto-fills the name */}
            <div className="px-4 pt-4">
              <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2 flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5" /> Customer Mobile
                <span className="normal-case font-bold text-rose-600 dark:text-rose-400">(required)</span>
              </p>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground select-none">
                  +91
                </span>
                <input
                  ref={phoneInputRef}
                  type="tel"
                  maxLength={10}
                  inputMode="numeric"
                  required
                  aria-required="true"
                  aria-invalid={phoneError ? true : undefined}
                  data-testid="input-customer-phone"
                  value={phone}
                  onChange={(e) => {
                    const v = e.target.value.replace(/\D/g, "").slice(0, 10);
                    setPhone(v);
                    setPhoneError(v ? validatePhone(v) : "");
                    setCustField("phone");
                    setCustQuery(v);
                  }}
                  onFocus={() => { setCustField("phone"); setCustQuery(phone); }}
                  onBlur={() => setTimeout(() => setCustField((f) => (f === "phone" ? null : f)), 150)}
                  placeholder="98765 43210"
                  className={`w-full h-12 pl-12 pr-10 rounded-xl bg-muted border text-foreground font-mono text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 transition-all ${
                    phoneError
                      ? "border-red-500 focus:ring-red-500/30"
                      : "border-border focus:ring-primary/40 focus:border-primary"
                  }`}
                />
                {lookingUp && (
                  <Loader2 className="absolute right-3.5 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-muted-foreground" />
                )}
                {custField === "phone" && (
                  <CustomerSuggestionDropdown items={custSuggestions} onPick={pickCustomer} />
                )}
              </div>
              {phoneError && (
                <p className="text-xs text-red-500 mt-1.5 font-medium" data-testid="text-customer-phone-error">{phoneError}</p>
              )}
            </div>

            {/* Customer name — auto-fills from previous bills when phone is recognized */}
            <div className="px-4 pt-3 pb-4">
              <p className="text-xs font-bold text-muted-foreground uppercase tracking-widest mb-2 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5" /> Customer Name
                <span className="normal-case font-medium text-muted-foreground/60">(optional)</span>
                {nameAutoFilled && (
                  <span className="normal-case font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1 ml-auto">
                    <BadgeCheck className="w-3 h-3" /> auto-filled
                  </span>
                )}
              </p>
              <div className="relative">
                <input
                  type="text"
                  maxLength={80}
                  value={customerName}
                  onChange={(e) => {
                    const v = e.target.value;
                    setCustomerName(v);
                    // Once the cashier edits, treat the value as manual so the
                    // lookup effect stops trying to overwrite it.
                    if (nameAutoFilled) setNameAutoFilled(false);
                    setCustField("name");
                    setCustQuery(v);
                  }}
                  onFocus={() => { setCustField("name"); setCustQuery(customerName); }}
                  onBlur={() => setTimeout(() => setCustField((f) => (f === "name" ? null : f)), 150)}
                  placeholder={lookingUp ? "Looking up returning customer…" : "Type a name to search or add"}
                  className={`w-full h-12 px-3.5 rounded-xl bg-muted border text-foreground text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 transition-all ${
                    nameAutoFilled
                      ? "border-emerald-400 dark:border-emerald-600 focus:ring-emerald-400/30"
                      : "border-border focus:ring-primary/40 focus:border-primary"
                  }`}
                />
                {custField === "name" && (
                  <CustomerSuggestionDropdown items={custSuggestions} onPick={pickCustomer} />
                )}
              </div>
            </div>
            </>)}
          </div>

          {/* ── Sticky checkout button ── */}
          <div className="shrink-0 border-t px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3 bg-card">
            {uncostedManual && (
              <p
                className="mb-2 text-[11px] font-semibold text-rose-600 dark:text-rose-400 flex items-start gap-1.5"
                data-testid="text-uncosted-manual-block"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
                <span>{uncostedManualLineMessage(uncostedManual.name)}</span>
              </p>
            )}
            <button
              onClick={handleCheckout}
              disabled={loading || !!uncostedManual || (partyType === "supplier" ? !supplierId : (!!phone && !!validatePhone(phone)))}
              className={`w-full py-4 rounded-2xl font-black text-base text-white flex items-center justify-center gap-2.5 shadow-lg active:scale-[0.98] transition-all disabled:opacity-50 ${
                partyType === "supplier"
                  ? "bg-amber-600 hover:bg-amber-500 shadow-amber-500/20"
                  : paymentMode === "credit"
                  ? "bg-rose-600 hover:bg-rose-500 shadow-rose-500/20"
                  : qrActive
                    ? "bg-indigo-600 hover:bg-indigo-500 shadow-indigo-500/20"
                    : "bg-green-600 hover:bg-green-500 shadow-green-500/20"
              }`}
              data-testid="btn-complete-sale"
            >
              {loading ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" /> Processing…
                </>
              ) : partyType === "supplier" ? (
                <>
                  <Truck className="w-5 h-5" />
                  Record Payment · ₹{finalTotal.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                </>
              ) : paymentMode === "credit" ? (
                <>
                  <HandCoins className="w-5 h-5" />
                  Save as Credit · ₹{finalTotal.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                </>
              ) : qrActive ? (
                <>
                  <BadgeCheck className="w-5 h-5" />
                  Payment Received · Complete Sale
                </>
              ) : (
                <>
                  <Receipt className="w-5 h-5" />
                  Complete Sale · {count} item{count !== 1 ? "s" : ""}
                </>
              )}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
