import { useState, useEffect, useCallback, useRef } from "react";
import { useManagedCategories } from "@/hooks/use-category-discounts";
import { createPortal } from "react-dom";
import { useSearch, useLocation, Link } from "wouter";
import { useUsbScanner } from "@/hooks/use-usb-scanner";
import { useScanFlash, ScanFlash } from "@/components/ui/ScanFlash";
import {
  useGetProductBySku, useUpdateStock, useGetProductStockHistory,
  getGetProductBySkuQueryKey, getGetDashboardSummaryQueryKey,
  getGetTodayActivityQueryKey, getListProductsQueryKey,
  getGetLowStockProductsQueryKey, getListStockLogsQueryKey,
  getGetProductStockHistoryQueryKey, getGetProductTimelineQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useCart } from "@/contexts/cart-context";
import { useAuth, usePermission } from "@/hooks/use-auth";
import { ArrowLeft, Package, AlertTriangle, ArrowDownToLine, ArrowUpToLine, ChevronRight, Edit3, X, Check, Loader2, Download, Printer, Barcode, Truck, History } from "lucide-react";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { ImageUploader } from "@/components/ui/ImageUploader";
import { BarcodeImage, barcodePngDataUrl } from "@/components/ui/BarcodeImage";
import { Switch } from "@/components/ui/switch";
import { LabelCard } from "@/components/ui/LabelCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { playTick, playStockIn, playStockOut, playError } from "@/lib/sounds";
import { getCategoryStyle, getCategoryEmoji, getCategoryHex } from "@/lib/category-colors";
import { useStoreSettings } from "@/lib/store-info";
import { MM_TO_PX, loadLabelSize } from "@/lib/label-size";
import { StockBatchHistory } from "@/components/stock/StockBatchHistory";
import { ProductTrackingCard } from "@/components/stock/ProductTrackingCard";

const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";

const PRESET_QTYS = [1, 5, 10, 25, 50];

interface ApiSupplier { id: string; name: string }

export default function ProductDetail() {
  const searchParams = new URLSearchParams(useSearch());
  const sku = searchParams.get("sku") || "";
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const { userId, role } = useAuth();

  /* Press Esc to go back to the products list. Skip when a dropdown/menu is
     open or a field is focused so it doesn't interrupt those. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector('[data-state="open"]')) return;
      const el = document.activeElement;
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      setLocation("/products");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setLocation]);
  const isOwner = role === "owner";
  const categoryQuery = useManagedCategories();
  const categoryNames = [...new Set(categoryQuery.data?.map(c=>c.name) ?? [])];
  /* Mirrors the server's requireWrite("stockEntry") on POST /products/:id/stock.
     Without it the Quick Adjust card is replaced by a notice — an enabled
     STOCK IN/OUT that 403s at the server is worse than no button. */
  const canEnterStock = usePermission("stockEntry") === "write";
  const store = useStoreSettings();
  const { addItem, count } = useCart();

  const [quantity, setQuantity]         = useState<number>(1);
  const [savingImg, setSavingImg]       = useState(false);
  const [editOpen, setEditOpen]         = useState(false);
  const [editSaving, setEditSaving]     = useState(false);
  const [editForm, setEditForm]         = useState({ name: "", price: "", salePrice: "", salePriceUntil: "", purchasePrice: "", category: "", lowStockThreshold: "", supplierId: "", barcode: "", checkoutDiscountEnabled: true, maxDiscountPercent: "" });
  const [printing, setPrinting]             = useState(false);
  const [printCopies, setPrintCopies]       = useState(1);
  const [labelSize]                          = useState(loadLabelSize);
  /* Track which product we've already auto-seeded the copy count for so
     we don't keep stomping on the cashier's manual +/- adjustments every
     time the product query revalidates. Reset on navigation. */
  const seededCopiesForRef                  = useRef<string | null>(null);

  /* Load suppliers for the edit panel */
  const { data: suppliers = [], isLoading: suppliersLoading } = useQuery<ApiSupplier[]>({
    queryKey: ["suppliers"],
    queryFn: async () => {
      const r = await fetch(`${BASE_URL}/api/suppliers`);
      if (!r.ok) return [];
      return r.json();
    },
    staleTime: 1000 * 60,
  });

  const { data: product, isLoading, isError } = useGetProductBySku(sku, {
    query: {
      enabled: !!sku,
      queryKey: getGetProductBySkuQueryKey(sku),
      retry: false
    }
  });


  const updateStock = useUpdateStock();

  const stockHistoryId = product?.id ?? "";
  const {
    data: stockHistory,
    isLoading: stockHistoryLoading,
    isError: stockHistoryError,
    refetch: refetchStockHistory,
  } = useGetProductStockHistory(stockHistoryId, {
    query: {
      queryKey: getGetProductStockHistoryQueryKey(stockHistoryId),
      enabled: !!product?.id,
    },
  });

  useEffect(() => {
    if (isError) {
      toast.error("Product not found");
      setLocation("/products");
    }
  }, [isError, setLocation]);

  /* Default the print-label copy count to the product's current stock so
     a fresh shipment can be re-tagged in one tap. We only seed once per
     product visit — the ref guards against a query revalidation (after a
     stock-in / stock-out) wiping the cashier's manual +/- adjustment.
     Stock of 0 falls back to 1 (printing zero labels is pointless). */
  useEffect(() => {
    if (!product) return;
    if (seededCopiesForRef.current === product.id) return;
    const fromStock = Math.max(1, Math.min(999, product.stock));
    setPrintCopies(fromStock);
    seededCopiesForRef.current = product.id;
  }, [product]);

  const { flash, triggerFlash } = useScanFlash();
  const scanCacheRef = useRef<Map<string, { id: string; sku: string; name: string; price: number }>>(new Map());

  const handleUsbScan = useCallback(async (code: string) => {
    triggerFlash(code);
    try {
      const cached = scanCacheRef.current.get(code);
      const found = cached ?? await (async () => {
        const res = await fetch(`${BASE_URL}/api/products/scan/${encodeURIComponent(code)}`);
        if (!res.ok) throw new Error("not_found");
        const data = await res.json();
        scanCacheRef.current.set(code, data);
        return data;
      })();
      /* Add to billing cart so the "Ongoing" strip appears */
      addItem({
        productId: found.id,
        sku:       found.sku,
        name:      found.name,
        price:     found.salePrice != null ? Number(found.salePrice) : Number(found.price),
        mrp:       found.salePrice != null ? Number(found.price) : undefined,
      });
      toast.success(`Added to billing: ${found.name} (${count + 1} in cart)`, { duration: 1500 });

      /* Refresh current page data if it's the same product */
      if (found.sku === sku) {
        queryClient.invalidateQueries({ queryKey: getGetProductBySkuQueryKey(sku) });
      } else {
        /* Navigate to the scanned product */
        setLocation(`/product?sku=${encodeURIComponent(found.sku)}`);
      }
    } catch {
      toast.error(`Lookup failed for ${code}`);
    }
  }, [sku, setLocation, queryClient, addItem, count, triggerFlash]);

  useUsbScanner(handleUsbScan);

  const handleStockAction = async (type: "IN" | "OUT") => {
    if (!product) return;
    if (quantity <= 0) { playError(); toast.error("Quantity must be at least 1"); return; }
    if (type === "OUT" && product.stock < quantity) { playError(); toast.error("Insufficient stock"); return; }

    const previousStock = product.stock;
    const newStock = type === "IN" ? previousStock + quantity : previousStock - quantity;
    queryClient.setQueryData(getGetProductBySkuQueryKey(sku), { ...product, stock: newStock });

    try {
      await updateStock.mutateAsync({ id: product.id, data: { type, quantity, userId } });
      if (type === "IN") playStockIn(); else playStockOut();
      toast.success(`Stock ${type === "IN" ? "added" : "removed"} successfully`);
      queryClient.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetTodayActivityQueryKey() });
      queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetLowStockProductsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getListStockLogsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetProductStockHistoryQueryKey(product.id) });
      queryClient.invalidateQueries({ queryKey: getGetProductTimelineQueryKey(product.id) });
      setQuantity(1);
    } catch (error: any) {
      playError();
      queryClient.setQueryData(getGetProductBySkuQueryKey(sku), { ...product, stock: previousStock });
      toast.error(error?.data?.error || error?.message || "Failed to update stock");
    }
  };

  const saveImageUrl = async (url: string) => {
    if (!product) return;
    setSavingImg(true);
    try {
      await fetch(`${BASE_URL}/api/products/${product.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl: url || null }),
      });
      queryClient.invalidateQueries({ queryKey: getGetProductBySkuQueryKey(sku) });
      toast.success("Image updated");
    } catch { toast.error("Failed to save image"); }
    finally { setSavingImg(false); }
  };

  const printLabel = () => {
    setPrinting(true);
    setTimeout(() => { window.print(); setPrinting(false); }, 300);
  };

  const openEdit = () => {
    if (!product) return;
    // Prefer rawSalePrice/rawSalePriceUntil — they survive sale expiration so editing
    // unrelated fields (e.g. stock, name) doesn't silently null the stored sale price.
    const sp  = "rawSalePrice"      in product && (product as any).rawSalePrice      != null
              ? ((product as any).rawSalePrice      as number)
              : ("salePrice"      in product ? (product.salePrice      as number | null | undefined) ?? null : null);
    const spu = "rawSalePriceUntil" in product && (product as any).rawSalePriceUntil != null
              ? ((product as any).rawSalePriceUntil as string)
              : ("salePriceUntil" in product ? (product.salePriceUntil as string | null | undefined) ?? null : null);
    const pp  = "purchasePrice"  in product ? (product.purchasePrice  as number | null | undefined) : null;
    const sid = "supplierId"     in product ? (product.supplierId     as string | null | undefined) : null;
    setEditForm({
      name:              product.name,
      price:             String(product.price),
      salePrice:         sp  != null ? String(sp)  : "",
      purchasePrice:     pp  != null ? String(pp)  : "",
      salePriceUntil:    spu != null ? spu.slice(0, 10) : "",
      category:          product.category,
      lowStockThreshold: String(product.lowStockThreshold),
      supplierId:        sid ?? "",
      barcode:           product.barcode ?? "",
      checkoutDiscountEnabled: "checkoutDiscountEnabled" in product
        ? ((product as any).checkoutDiscountEnabled as boolean) !== false
        : true,
      maxDiscountPercent: "maxDiscountPercent" in product && (product as any).maxDiscountPercent != null
        ? String((product as any).maxDiscountPercent)
        : "",
    });
    setEditOpen(true);
  };

  const handleEditSave = async () => {
    if (!product) return;
    const name = editForm.name.trim();
    const price = parseFloat(editForm.price);
    const salePriceRaw = editForm.salePrice.trim();
    const salePrice = salePriceRaw ? parseFloat(salePriceRaw) : null;
    // Sale prices no longer auto-expire — always store null for the end date.
    const salePriceUntil = null;
    const purchasePriceRaw = (editForm.purchasePrice ?? "").trim();
    const purchasePrice = purchasePriceRaw ? parseFloat(purchasePriceRaw) : null;
    const threshold = parseInt(editForm.lowStockThreshold, 10);
    const category = editForm.category.trim();
    const barcode = editForm.barcode.trim();
    if (!name)                          { toast.error("Name is required"); return; }
    if (isNaN(price) || price <= 0)     { toast.error("Enter a valid price"); return; }
    if (salePrice !== null && (isNaN(salePrice) || salePrice <= 0)) { toast.error("Sale price must be greater than 0"); return; }
    if (salePrice !== null && salePrice >= price) { toast.error("Sale price must be less than the regular price"); return; }
    if (purchasePrice !== null && (isNaN(purchasePrice) || purchasePrice <= 0)) { toast.error("Purchase price must be greater than 0"); return; }
    if (isNaN(threshold) || threshold < 0) { toast.error("Enter a valid threshold"); return; }
    if (!category)                      { toast.error("Category is required"); return; }
    if (categoryQuery.isError || !categoryQuery.data || !categoryNames.includes(category)) {
      toast.error("Select an available category before saving this product."); return;
    }
    if (editForm.checkoutDiscountEnabled && editForm.maxDiscountPercent.trim() !== "") {
      const cap = parseInt(editForm.maxDiscountPercent, 10);
      if (!Number.isInteger(cap) || cap < 1 || cap > 100) {
        toast.error("Maximum discount must be a whole number between 1 and 100"); return;
      }
    }
    setEditSaving(true);
    try {
      const r = await fetch(`${BASE_URL}/api/products/${product.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name, price, salePrice, salePriceUntil, purchasePrice, category, lowStockThreshold: threshold,
          /* Only send supplierId when the loaded product actually carried the
             field (or the user explicitly picked one). If it's blindly sent as
             "" the server nulls the link — the supplier silently disappears
             from the product. */
          ...("supplierId" in product || editForm.supplierId ? { supplierId: editForm.supplierId || null } : {}),
          barcode: barcode || null,
          checkoutDiscountEnabled: editForm.checkoutDiscountEnabled,
          /* Cap only meaningful when discounts are allowed; empty clears it. */
          maxDiscountPercent: editForm.checkoutDiscountEnabled && editForm.maxDiscountPercent.trim() !== ""
            ? parseInt(editForm.maxDiscountPercent, 10)
            : null,
        }),
      });
      if (!r.ok) { const d = await r.json(); throw new Error(d.error); }
      toast.success("Product updated");
      setEditOpen(false);
      queryClient.invalidateQueries({ queryKey: getGetProductBySkuQueryKey(sku) });
      queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getGetLowStockProductsQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["checkout-category-discounts"] });
    } catch (e: any) { toast.error(e.message || "Update failed"); }
    finally { setEditSaving(false); }
  };

  if (!sku) {
    return (
      <div className="p-6 text-center">
        <p>No SKU provided.</p>
        <Button onClick={() => setLocation("/products")} className="mt-4">Back to Products</Button>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="p-4 md:p-6 space-y-4">
        <Skeleton className="h-12 w-48" />
        <div className="grid gap-4 md:grid-cols-3">
          <Skeleton className="h-64 rounded-3xl md:col-span-1" />
          <Skeleton className="h-64 rounded-3xl md:col-span-1" />
          <Skeleton className="h-64 rounded-3xl md:col-span-1" />
        </div>
      </div>
    );
  }

  if (!product) return null;

  const isLowStock    = product.stock <= product.lowStockThreshold;
  const isAmberStock  = !isLowStock && product.stock <= product.lowStockThreshold * 2;
  const stockPct      = Math.min(product.stock / Math.max(product.lowStockThreshold * 4, 1), 1) * 100;
  const barColor      = isLowStock ? "bg-red-500" : isAmberStock ? "bg-amber-400" : "bg-green-500";
  const catStyle      = getCategoryStyle(product.category);
  const hex           = getCategoryHex(product.category);
  const emoji         = getCategoryEmoji(product.category);
  const imageUrl      = "imageUrl" in product ? (product.imageUrl as string | null | undefined) : null;

  return (
    <>
      {/* ── Scan confirmation flash ── */}
      <ScanFlash flash={flash} />

      {/* ── Print CSS — same strategy as Labels page (portal + display:none) ── */}
      <style>{`
        @page { size: ${labelSize.w}mm ${labelSize.h}mm; margin: 1mm 0 0 0; }
        @media print {
          html, body { height: auto !important; overflow: visible !important; }
          body > *:not(.product-print-area) { display: none !important; }
          .product-print-area {
            display: block !important;
            position: static !important; top: auto !important; left: auto !important;
            width: 100% !important; height: auto !important;
            overflow: visible !important; visibility: visible !important;
            margin: 0 !important; padding: 0 !important; background: white !important;
          }
          .product-print-area .label-page {
            display: block !important;
            width: ${labelSize.w}mm !important; height: ${labelSize.h - 1}mm !important;
            page-break-after: always !important; break-after: page !important;
            overflow: hidden !important;
            print-color-adjust: exact !important;
            -webkit-print-color-adjust: exact !important;
          }
          .product-print-area .label-page:last-child {
            page-break-after: avoid !important; break-after: avoid !important;
          }
        }
      `}</style>

      {/* ── Print portal — mounted at body level so the rest of the app can be display:none-ed ── */}
      {printing && product && createPortal(
        <div className="product-print-area" style={{
          position: "fixed", top: "-200vh", left: 0, width: `${labelSize.w}mm`,
          background: "white",
        }}>
          {Array.from({ length: printCopies }).map((_, i) => (
            <div key={i} className="label-page" style={{ width: `${labelSize.w}mm`, height: `${labelSize.h - 1}mm` }}>
              <LabelCard
                p={{
                  id:        String(product.id),
                  name:      product.name,
                  sku:       product.sku,
                  price:     product.price,
                  salePrice: "salePrice" in product ? (product.salePrice as number | null | undefined) : null,
                  category:  product.category,
                  stock:     product.stock,
                }}
                printMode
                widthMm={labelSize.w}
                heightMm={labelSize.h}
              />
            </div>
          ))}
        </div>,
        document.body
      )}

    <div className="flex flex-col h-full bg-background">
      {/* ── Header ── */}
      <div className="p-4 md:px-6 border-b flex items-center justify-between sticky top-0 bg-background z-10">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/products" className="p-2 -ml-2 rounded-full hover:bg-muted active:scale-95 transition-all shrink-0">
            <ArrowLeft className="w-6 h-6" />
          </Link>
          <div className="min-w-0">
            <h1 className="text-xl font-black truncate">{product.name}</h1>
            <p className="text-xs font-mono text-muted-foreground">{product.sku}</p>
          </div>
        </div>
        {isOwner && (
          <Button variant="ghost" size="icon" className="rounded-full w-10 h-10 shrink-0" onClick={openEdit}>
            <Edit3 className="w-5 h-5 text-muted-foreground" />
          </Button>
        )}
      </div>

      {/* ── Edit panel ── */}
      {editOpen && (
        <div className="border-b bg-primary/5 px-4 md:px-6 py-4 space-y-3 animate-in slide-in-from-top-2 duration-200">
          <div className="flex items-center justify-between">
            <h2 className="font-black text-base flex items-center gap-2">
              <Edit3 className="w-4 h-4 text-primary" /> Edit Product
            </h2>
            <button onClick={() => setEditOpen(false)} className="w-7 h-7 rounded-full bg-muted flex items-center justify-center hover:bg-muted/70">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <p className="text-xs font-bold text-muted-foreground mb-1">Product Name</p>
              <Input value={editForm.name} onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="e.g. Bunny Soft Toy" className="h-11 rounded-xl" />
            </div>
            <div>
              <p className="text-xs font-bold text-muted-foreground mb-1">Category</p>
              <select aria-label="Product category" value={categoryNames.includes(editForm.category)?editForm.category:""}
                disabled={categoryQuery.isPending || categoryQuery.isError}
                onChange={e=>setEditForm(f=>({...f,category:e.target.value}))}
                className="h-11 rounded-xl border bg-background px-3 w-full text-sm">
                <option value="" disabled>{categoryQuery.isPending?"Loading categories…":"Select an available category"}</option>
                {categoryNames.map(name=><option key={name} value={name}>{name}</option>)}
              </select>
              {categoryQuery.isError ? <p className="text-xs text-destructive mt-1">Could not load categories. <button type="button" className="underline" onClick={()=>categoryQuery.refetch()}>Retry</button></p>
                : categoryQuery.data && !categoryNames.includes(editForm.category) && <p className="text-xs text-amber-700 mt-1">Current category “{editForm.category}” is not available. Select an existing category above.</p>}
            </div>
            <div>
              <p className="text-xs font-bold text-muted-foreground mb-1">MRP / Regular Price (₹)</p>
              <Input type="number" min={0.01} step={0.01} value={editForm.price}
                onChange={(e) => setEditForm((f) => ({ ...f, price: e.target.value }))}
                placeholder="0.00" className="h-11 rounded-xl" />
            </div>
            <div>
              <p className="text-xs font-bold text-muted-foreground mb-1">Sale Price (₹) — optional</p>
              <Input type="number" min={0.01} step={0.01} value={editForm.salePrice}
                onChange={(e) => setEditForm((f) => ({ ...f, salePrice: e.target.value }))}
                placeholder="Leave blank to clear" className="h-11 rounded-xl" />
            </div>
            <div>
              <p className="text-xs font-bold text-muted-foreground mb-1">Purchase / Cost Price (₹) — optional</p>
              <Input type="number" min={0.01} step={0.01} value={editForm.purchasePrice}
                onChange={(e) => setEditForm((f) => ({ ...f, purchasePrice: e.target.value }))}
                placeholder="Your cost from supplier" className="h-11 rounded-xl" />
            </div>
            <div>
              <p className="text-xs font-bold text-muted-foreground mb-1">Low Stock Threshold</p>
              <Input type="number" min={0} step={1} value={editForm.lowStockThreshold}
                onChange={(e) => setEditForm((f) => ({ ...f, lowStockThreshold: e.target.value }))}
                placeholder="5" className="h-11 rounded-xl" />
            </div>
            <div>
              <p className="text-xs font-bold text-muted-foreground mb-1">Barcode (Scan or Type) — optional</p>
              <Input value={editForm.barcode} onChange={(e) => setEditForm((f) => ({ ...f, barcode: e.target.value }))}
                placeholder="Scan barcode with USB scanner or type…" className="h-11 rounded-xl font-mono" />
            </div>
            <div>
              <p className="text-xs font-bold text-muted-foreground mb-1 flex items-center gap-1">
                <Truck className="w-3 h-3" /> Supplier — optional
              </p>
              <Select
                value={editForm.supplierId || "__none__"}
                onValueChange={(v) => setEditForm((f) => ({ ...f, supplierId: v === "__none__" ? "" : v }))}
              >
                <SelectTrigger className="h-11 rounded-xl">
                  <SelectValue placeholder={suppliersLoading ? "Loading…" : "Select a supplier…"} />
                </SelectTrigger>
                <SelectContent className="max-h-60">
                  <SelectItem value="__none__">
                    <span className="text-muted-foreground">None</span>
                  </SelectItem>
                  {suppliers.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                  {!suppliersLoading && suppliers.length === 0 && (
                    <div className="px-3 py-2 text-xs text-muted-foreground text-center">
                      No suppliers yet
                    </div>
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-xl border bg-muted/30 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-xs font-bold flex items-center gap-1">Allow discount at checkout</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  {editForm.checkoutDiscountEnabled ? "Cashier can apply % / ₹ on this product" : "No discount allowed for this product"}
                </p>
              </div>
              <Switch aria-label="Allow discount at checkout for this product"
                checked={editForm.checkoutDiscountEnabled}
                onCheckedChange={(v) => setEditForm((f) => ({ ...f, checkoutDiscountEnabled: v }))} />
            </div>
            {editForm.checkoutDiscountEnabled && (
              <div className="flex items-center justify-between gap-3 rounded-xl border bg-muted/30 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-bold">Maximum discount limit</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    {editForm.maxDiscountPercent.trim() === ""
                      ? "No limit — cashier can discount freely"
                      : `Cashier can apply at most ${editForm.maxDiscountPercent.trim()}% on this product`}
                  </p>
                </div>
                <div className="relative shrink-0">
                  <input
                    type="number" min={1} max={100} step={1} inputMode="numeric"
                    value={editForm.maxDiscountPercent}
                    onChange={(e) => setEditForm((f) => ({ ...f, maxDiscountPercent: e.target.value }))}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder="—"
                    aria-label="Maximum discount percent"
                    className="h-9 w-20 rounded-lg border bg-background pl-3 pr-6 text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs font-black text-muted-foreground pointer-events-none">%</span>
                </div>
              </div>
            )}
          </div>
          <button onClick={handleEditSave} disabled={editSaving}
            className="w-full h-12 bg-primary text-primary-foreground rounded-2xl font-black text-sm flex items-center justify-center gap-2 hover:opacity-90 active:scale-[0.98] transition-all disabled:opacity-50">
            {editSaving ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : <><Check className="w-4 h-4" /> Save Changes</>}
          </button>
        </div>
      )}

      {/* ── Content ── */}
      <div className="p-4 md:p-6 overflow-y-auto flex-1 pb-32 md:pb-6">
        <div className="grid gap-4 md:grid-cols-3">

          {/* ══ Col 1: Product info ══ */}
          <div className="bg-card border rounded-3xl shadow-sm overflow-hidden">

            {/* Product image — shown prominently if available */}
            {imageUrl ? (
              <img
                src={imageUrl}
                alt={product.name}
                className="w-full object-cover max-h-48 rounded-2xl"
              />
            ) : (
              <div className="relative overflow-hidden">
                <div className="absolute -right-4 -top-4 opacity-5 pointer-events-none">
                  <Package className="w-32 h-32" />
                </div>
              </div>
            )}

            <div className="p-5">
              {/* SKU row + category badge */}
              <div className="flex justify-between items-start mb-4">
                <div>
                  <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1">SKU</p>
                  <p className="text-xl font-mono font-black">{product.sku}</p>
                </div>
                {/* Category-coloured badge — uses getCategoryStyle like the rest of the app */}
                <span className={`text-xs font-bold px-3 py-1 rounded-full ${catStyle.badge}`}>
                  {emoji} {product.category}
                </span>
              </div>

              <div className="space-y-4 border-t pt-4">
                {/* Price */}
                <div>
                  {"salePrice" in product && (product.salePrice as number | null) != null ? (
                    <>
                      <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Sale Price</p>
                      <p className="text-2xl font-bold text-red-600">
                        ₹{(product.salePrice as number).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </p>
                      <p className="text-sm text-muted-foreground line-through">
                        MRP ₹{product.price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Price</p>
                      <p className="text-2xl font-bold">
                        ₹{product.price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </p>
                    </>
                  )}
                </div>


                {/* Stock count + progress bar */}
                <div>
                  <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1">Current Stock</p>
                  <div className="flex items-center gap-2 mb-2">
                    {isLowStock && <AlertTriangle className="w-5 h-5 text-destructive animate-pulse shrink-0" />}
                    <p className={`text-5xl font-black leading-none ${isLowStock ? "text-destructive" : ""}`} data-testid="text-stock-count">
                      {product.stock}
                    </p>
                    <span className="text-sm text-muted-foreground font-semibold self-end mb-1">units</span>
                  </div>
                  {/* Progress bar */}
                  <div className="h-2 w-full bg-muted rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${barColor}`}
                      style={{ width: `${stockPct}%` }}
                    />
                  </div>
                  <p className="text-[10px] text-muted-foreground mt-1">
                    {isLowStock
                      ? "⚠ Below threshold — restock soon"
                      : isAmberStock
                      ? "Running low — consider restocking"
                      : "Stock level looks good"}
                  </p>
                </div>

                {isLowStock && (
                  <div className="flex items-center gap-2 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2">
                    <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                    <p className="text-xs font-bold text-red-700 dark:text-red-400">
                      Low stock! Threshold: {product.lowStockThreshold} units
                    </p>
                  </div>
                )}

                {/* Purchase price — owner only */}
                {isOwner && (
                  <div>
                    <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1">Cost Price (Owner)</p>
                    {(() => {
                      const pp = "purchasePrice" in product ? (product.purchasePrice as number | null | undefined) : null;
                      const sellingPrice = "salePrice" in product && (product.salePrice as number | null) != null
                        ? (product.salePrice as number)
                        : product.price;
                      const margin = pp != null ? ((sellingPrice - pp) / sellingPrice * 100) : null;
                      return pp != null ? (
                        <div className="flex items-center gap-3">
                          <p className="text-sm font-semibold">₹{pp.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                          {margin != null && (
                            <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${margin >= 30 ? "bg-green-100 text-green-700 dark:bg-green-950/50 dark:text-green-400" : margin >= 15 ? "bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-400" : "bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-400"}`}>
                              {margin.toFixed(1)}% margin
                            </span>
                          )}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">Not set — add in edit panel</p>
                      );
                    })()}
                  </div>
                )}

                {/* Threshold */}
                <div>
                  <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1">Low Stock Threshold</p>
                  <p className="text-sm font-semibold">{product.lowStockThreshold} units</p>
                </div>

                {/* Supplier */}
                {(() => {
                  const sid = "supplierId" in product ? (product.supplierId as string | null | undefined) : null;
                  const supplier = sid ? suppliers.find((s) => s.id === sid) : null;
                  return (
                    <div>
                      <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1">Supplier</p>
                      {supplier ? (
                        <div className="flex items-center gap-1.5">
                          <Truck className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                          <p className="text-sm font-semibold">{supplier.name}</p>
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          {isOwner ? "Not set — add in edit panel" : "Not specified"}
                        </p>
                      )}
                    </div>
                  );
                })()}

                {/* Barcode */}
                <div>
                  <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1">Barcode</p>
                  {product.barcode ? (
                    <div className="flex items-center gap-1.5">
                      <Barcode className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                      <p className="text-sm font-semibold font-mono">{product.barcode}</p>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {isOwner ? "Not set — add in edit panel" : "Not specified"}
                    </p>
                  )}
                </div>
              </div>

              {/* Image upload */}
              <div className="mt-4 pt-4 border-t">
                <ImageUploader
                  value={imageUrl ?? ""}
                  onChange={(url) => saveImageUrl(url)}
                  onClear={() => saveImageUrl("")}
                  label="Product Image"
                />
                {savingImg && <p className="text-xs text-muted-foreground mt-1">Saving…</p>}
              </div>

              {/* Stock entry history */}
              <div className="mt-4 pt-4 border-t">
                <p className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Stock batches
                </p>
                <StockBatchHistory
                  history={stockHistory}
                  isLoading={stockHistoryLoading}
                  isError={stockHistoryError}
                  onRetry={() => { void refetchStockHistory(); }}
                  limit={3}
                  compact
                />

                {/* The entry page is the one screen that shows this product's
                    complete entry record AND lets you add to it. Staff without
                    Entry Data write can't add there, so send them to the read-only log. */}
                <Link
                  href={canEnterStock ? `/stock-entry?sku=${encodeURIComponent(sku)}` : "/logs"}
                  className="mt-3 flex items-center justify-between gap-2 text-sm font-semibold text-primary hover:underline"
                  data-testid="link-full-stock-history"
                >
                  {canEnterStock ? "Full stock history & add stock" : "View full stock history"}
                  <ChevronRight className="w-4 h-4 shrink-0" />
                </Link>

                {/* The tracking card sits under the three columns — on a phone
                    that is two cards further down, so offer a jump. */}
                <button
                  type="button"
                  onClick={() => document.getElementById("tracking")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                  className="mt-2 flex w-full items-center justify-between gap-2 text-sm font-semibold text-primary hover:underline"
                  data-testid="link-jump-tracking"
                >
                  <span className="inline-flex items-center gap-1.5"><History className="w-4 h-4 shrink-0" /> Tracking — every in, sale & return</span>
                  <ChevronRight className="w-4 h-4 shrink-0 rotate-90" />
                </button>
              </div>
            </div>
          </div>

          {/* ══ Col 2: Stock adjust ══ */}
          {!canEnterStock ? (
            <div
              className="p-5 bg-card border rounded-3xl shadow-sm flex flex-col items-center justify-center gap-3 text-center"
              data-testid="stock-adjust-restricted"
            >
              <h2 className="text-lg font-bold">Quick Adjust</h2>
              <div className="text-4xl" aria-hidden>🔒</div>
              <p className="text-sm text-muted-foreground">
                Changing stock needs <span className="font-semibold text-foreground">Entry Data</span> write access.
                <br />Ask the owner to grant it.
              </p>
            </div>
          ) : (
          <div className="p-5 bg-card border rounded-3xl shadow-sm flex flex-col gap-6">
            <h2 className="text-lg font-bold text-center">Quick Adjust</h2>

            {/* +/- quantity picker */}
            <div className="flex items-center justify-center gap-4">
              <Button
                variant="outline"
                size="icon"
                className="w-14 h-14 rounded-full text-2xl font-black shadow-sm"
                onClick={() => { playTick(); setQuantity(Math.max(1, quantity - 1)); }}
              >
                −
              </Button>
              <div className="relative">
                <Input
                  type="number"
                  value={quantity}
                  onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                  className="w-24 h-20 text-4xl text-center font-black rounded-2xl shadow-inner bg-muted/30 border-2 border-muted"
                />
                <span className="absolute -bottom-6 left-1/2 -translate-x-1/2 text-xs font-bold text-muted-foreground uppercase tracking-wider">
                  Quantity
                </span>
              </div>
              <Button
                variant="outline"
                size="icon"
                className="w-14 h-14 rounded-full text-2xl font-black shadow-sm"
                onClick={() => { playTick(); setQuantity(quantity + 1); }}
              >
                +
              </Button>
            </div>

            {/* Preset quantity chips */}
            <div className="flex flex-wrap gap-2 justify-center mt-2">
              {PRESET_QTYS.map((n) => (
                <button
                  key={n}
                  onClick={() => { playTick(); setQuantity(n); }}
                  className={`px-3 py-1 rounded-full text-xs font-bold transition-all active:scale-95 ${
                    quantity === n
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "bg-muted text-muted-foreground hover:bg-muted/70"
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>

            {/* Stock IN / OUT buttons */}
            <div className="grid grid-cols-2 gap-3 flex-1">
              <Button
                className="h-24 text-lg font-black rounded-2xl bg-green-600 hover:bg-green-700 text-white shadow-lg active:scale-95 transition-all flex flex-col gap-1 items-center justify-center"
                onClick={() => handleStockAction("IN")}
                disabled={updateStock.isPending}
                data-testid="button-stock-in"
              >
                <ArrowDownToLine className="w-6 h-6" />
                STOCK IN
              </Button>
              <Button
                className="h-24 text-lg font-black rounded-2xl bg-red-600 hover:bg-red-700 text-white shadow-lg active:scale-95 transition-all flex flex-col gap-1 items-center justify-center"
                onClick={() => handleStockAction("OUT")}
                disabled={updateStock.isPending || product.stock < quantity}
                data-testid="button-stock-out"
              >
                <ArrowUpToLine className="w-6 h-6" />
                STOCK OUT
              </Button>
            </div>
          </div>
          )}

          {/* ══ Col 3: Print Label preview ══ */}
          <div className="bg-card border rounded-3xl shadow-sm overflow-hidden flex flex-col">
            <div className="px-4 py-2.5 shrink-0 border-b bg-muted/40 flex items-center justify-between">
              <span className="text-xs font-black uppercase tracking-widest text-muted-foreground">Print Label Preview</span>
              <span className="text-[10px] font-mono text-muted-foreground">{labelSize.w}×{labelSize.h}mm</span>
            </div>

            <div className="flex flex-col items-center gap-3 p-5 flex-1 justify-center">
              <p className="text-[11px] text-muted-foreground font-medium">Exact size — what will print</p>

              {/* Actual-size LabelCard (same template as Labels page) */}
              <div
                style={{
                  width:  `${Math.round(labelSize.w * MM_TO_PX)}px`,
                  height: `${Math.round(labelSize.h * MM_TO_PX)}px`,
                  boxShadow: "0 2px 12px rgba(0,0,0,0.18)",
                  borderRadius: 4,
                  overflow: "hidden",
                  background: "#fff",
                  border: "1px solid #e5e7eb",
                  flexShrink: 0,
                }}
              >
                <LabelCard
                  p={{
                    id:        String(product.id),
                    name:      product.name,
                    sku:       product.sku,
                    price:     product.price,
                    salePrice: "salePrice" in product ? (product.salePrice as number | null | undefined) : null,
                    category:  product.category,
                    stock:     product.stock,
                  }}
                  printMode
                  widthMm={labelSize.w}
                  heightMm={labelSize.h}
                />
              </div>

              <p className="text-[10px] text-muted-foreground text-center max-w-[220px]">
                Change the label size from the <Link href="/labels" className="font-bold underline">Labels page</Link>
              </p>

              {/* Copies counter */}
              <div className="flex items-center justify-between w-full px-1">
                <span className="text-xs font-bold text-muted-foreground">Copies</span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setPrintCopies((c) => Math.max(1, c - 1))}
                    className="w-7 h-7 rounded-lg border flex items-center justify-center text-base font-black hover:bg-muted transition-colors active:scale-90"
                  >−</button>
                  <span className="w-8 text-center text-sm font-black tabular-nums">{printCopies}</span>
                  <button
                    onClick={() => setPrintCopies((c) => Math.min(999, c + 1))}
                    className="w-7 h-7 rounded-lg border flex items-center justify-center text-base font-black hover:bg-muted transition-colors active:scale-90"
                  >+</button>
                </div>
              </div>

              <div className="flex gap-2 w-full mt-1">
                <button
                  onClick={() => {
                    const dataUrl = barcodePngDataUrl(product.sku);
                    if (!dataUrl) return;
                    // Use Blob URL — browsers treat it as a silent file save,
                    // never triggering Windows "open with" / Microsoft Photos
                    const binary = atob(dataUrl.split(",")[1]);
                    const bytes = new Uint8Array(binary.length);
                    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                    const blob = new Blob([bytes], { type: "image/png" });
                    const blobUrl = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = blobUrl;
                    a.download = `${product.sku}-barcode.png`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
                  }}
                  className="flex-1 flex items-center justify-center gap-1.5 h-10 rounded-xl border border-border text-xs font-bold text-foreground hover:bg-muted transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </button>
                <button
                  onClick={printLabel}
                  className="flex-1 flex items-center justify-center gap-1.5 h-10 rounded-xl text-xs font-bold text-white transition-colors active:scale-95"
                  style={{ background: hex.strip }}>
                  <Printer className="w-3.5 h-3.5" />
                  Print {printCopies > 1 ? `${printCopies} Labels` : "Label"}
                </button>
              </div>
            </div>
          </div>

        </div>

        {/* ══ Tracking: every movement of this product, right here ══ */}
        <div id="tracking" className="mt-4 scroll-mt-4">
          {/* Keyed by product: this page stays mounted when the URL moves to
              another sku (scan → scan), and the card's type filter must not
              carry over from the previous product. */}
          <ProductTrackingCard key={product.id} productId={product.id} />
        </div>
      </div>
    </div>
    </>
  );
}
