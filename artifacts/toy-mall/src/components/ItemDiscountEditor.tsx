import { Ban } from "lucide-react";
import type { CartItem, LineDiscountType } from "@/contexts/cart-context";

export function CategoryDiscountLoadError({retry,loading}:{retry:()=>void;loading:boolean}) {
  return <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 text-amber-900 p-3 text-xs mb-3">
    Could not load category / supplier discount settings. Item discount edits are unavailable.{" "}
    <button type="button" disabled={loading} className="underline font-bold" onClick={retry}>Retry</button>
  </div>;
}

export function ItemDiscountEditor({item,ready,allowed,canEdit,onChange,blockReason,maxPercent}:{
  item:Pick<CartItem,"productId"|"name"|"price"|"isManual"|"discountType"|"discountPercent"|"discountAmount">;
  ready:boolean;allowed:boolean;canEdit:boolean;
  blockReason?:string;
  /** Per-product discount cap (percent), or null/undefined for no cap. */
  maxPercent?:number|null;
  onChange:(id:string,type:LineDiscountType,value:number)=>void;
}) {
  if(item.isManual)return null;
  const type=item.discountType??"percent";
  const value=type==="amount"?(item.discountAmount??0):(item.discountPercent??0);
  /* Cap the input: in % mode the ceiling is the cap itself; in ₹ mode it is the
     rupee value of that percent off this item's price. */
  const capPct=maxPercent!=null?maxPercent:null;
  const capForType=capPct==null?null:(type==="percent"?capPct:Math.round(item.price*capPct/100*100)/100);
  const inputMax=type==="percent"?(capForType??100):(capForType??item.price);
  const clamp=(v:number)=>capForType!=null&&v>capForType?capForType:v;
  if(!ready || !allowed)return <div className="mt-2 flex flex-wrap items-center gap-2">
    {ready
      ? <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200/70 bg-rose-50 px-2.5 py-1 text-[11px] font-bold tracking-tight text-rose-600 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-400">
          <Ban className="w-3 h-3 shrink-0" strokeWidth={2.5} /> No discount allowed for this product
        </span>
      : <span className="text-xs text-muted-foreground">Waiting for category / supplier discount settings…</span>}
    {value>0 && <button type="button" className="text-[11px] font-bold underline text-amber-700" onClick={()=>onChange(item.productId,type,0)}>Remove saved discount</button>}
  </div>;
  return <div className="mt-2 flex flex-wrap items-center gap-2" data-testid={`item-discount-${item.productId}`}>
    <span className="text-[11px] font-bold uppercase text-muted-foreground">Item discount</span>
    <div className="inline-flex h-8 rounded-lg border overflow-hidden">
      {(["percent","amount"] as const).map(mode=><button key={mode} type="button" disabled={!canEdit}
        aria-label={mode==="percent"?"Percent discount":"Rupee discount"}
        className={`px-2.5 text-xs font-bold disabled:opacity-50 ${type===mode?"bg-amber-500 text-white":"bg-muted"}`}
        onClick={()=>onChange(item.productId,mode,mode==="percent"?(item.discountPercent??0):(item.discountAmount??0))}>{mode==="percent"?"%":"₹"}</button>)}
    </div>
    <input type="number" inputMode="decimal" min={0} max={inputMax} step="0.5"
      value={value===0?"":value} placeholder="0" disabled={!canEdit} aria-label={`Item discount for ${item.name}`}
      className="h-8 w-24 rounded-lg border bg-muted/30 px-2 font-bold text-xs disabled:opacity-50"
      onWheel={e=>e.currentTarget.blur()} onChange={e=>onChange(item.productId,type,clamp(Number.isFinite(e.currentTarget.valueAsNumber)?e.currentTarget.valueAsNumber:0))} />
    {value>0 && <button type="button" className="text-xs underline" onClick={()=>onChange(item.productId,type,0)}>Clear</button>}
    {capPct!=null && <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:bg-amber-950/40 dark:text-amber-400">Max {capPct}%</span>}
    {!canEdit && <span className="text-[11px] text-muted-foreground">Owner permission is required to edit checkout discounts.</span>}
  </div>;
}
