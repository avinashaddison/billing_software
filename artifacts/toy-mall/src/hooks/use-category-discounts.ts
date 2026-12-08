import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import type { CartItem } from "@/contexts/cart-context";

const BASE = import.meta.env.BASE_URL.replace(/\/$/,"");
export interface ManagedCategory {
  id:string;name:string;emoji:string;skuCode:string;checkoutDiscountEnabled:boolean;
  productCount:number;totalStock:number;createdAt:string;
}
export function useManagedCategories() {
  const staffId=useAuth(s=>s.staffId),generation=useAuth(s=>s.sessionGeneration);
  return useQuery<ManagedCategory[]>({
    queryKey:["categories",staffId,generation],staleTime:0,refetchInterval:15000,refetchOnWindowFocus:true,
    queryFn:async()=>{
      const r=await fetch(`${BASE}/api/categories`,{credentials:"include",cache:"no-store"});
      if(!r.ok)throw new Error("Could not load available categories. Please retry.");
      const data=await r.json();
      if(!Array.isArray(data))throw new Error("Could not load available categories. Please retry.");
      return data;
    },
  });
}
interface Policy {productId:string;category:string;checkoutDiscountEnabled:boolean;maxDiscountPercent?:number|null;discountBlockReason?:string}
export function useCategoryDiscounts(items:CartItem[]) {
  const staffId=useAuth(s=>s.staffId), generation=useAuth(s=>s.sessionGeneration);
  const ids=[...new Set(items.filter(i=>!i.isManual).map(i=>i.productId))].sort();
  const query=useQuery<Policy[]>({
    queryKey:["checkout-category-discounts",staffId,generation,ids],
    enabled:ids.length>0,staleTime:0,refetchInterval:15000,refetchOnWindowFocus:true,
    queryFn:async()=>{
      const r=await fetch(`${BASE}/api/checkout/category-discounts?ids=${encodeURIComponent(ids.join(","))}`,{credentials:"include",cache:"no-store"});
      if(!r.ok)throw new Error("Could not check category / supplier discount settings. Retry before applying an item discount.");
      const data=await r.json();
      if(!Array.isArray(data))throw new Error("Could not check category discount settings.");
      return data;
    },
  });
  const ready=ids.length===0 || (query.data!==undefined && !query.isError);
  const byId=new Map(query.data?.map(p=>[p.productId,p]));
  const allowed=(id:string)=>ready && byId.get(id)?.checkoutDiscountEnabled===true;
  /* The first non-manual cart item whose category/supplier has checkout
     discounts turned off. A bill-level discount reduces the WHOLE bill
     (this product included), so its presence must block the bill discount. */
  const blockedItem=()=>items.find(i=>!i.isManual && ready && !allowed(i.productId));
  const anyBlocked=()=>blockedItem()!==undefined;
  const blockedLabel=()=>{
    const it=blockedItem(); if(!it)return null;
    const p=byId.get(it.productId);
    return p?.discountBlockReason??p?.category??it.name;
  };
  const NO_DISCOUNT_MESSAGE="No discount allowed for this product.";
  /* Per-product discount cap (percent) or null. */
  const capFor=(id:string)=>{const c=byId.get(id)?.maxDiscountPercent;return c==null?null:c;};
  /* Smallest cap among the cart's capped (non-manual) items — the ceiling a
     whole-bill discount must respect. null when nothing in the cart is capped. */
  const minCap=()=>{
    const caps=items.filter(i=>!i.isManual).map(i=>capFor(i.productId)).filter((c):c is number=>c!=null);
    return caps.length?Math.min(...caps):null;
  };
  const validate=(billDiscount=0,billType:"percent"|"amount"="percent",subtotal=0)=>{
    // Bill-level discount: blocked when ANY cart item is discount-disabled,
    // and capped to the smallest per-product limit in the cart.
    if(billDiscount>0){
      if(!ready)return "Could not check category / supplier discount settings. Retry before billing discounted items.";
      if(anyBlocked())return NO_DISCOUNT_MESSAGE;
      const mc=minCap();
      if(mc!=null){
        const billPct=billType==="amount"?(subtotal>0?billDiscount/subtotal*100:0):billDiscount;
        if(billPct>mc+0.01)return `A whole-bill discount can't exceed ${mc}% here (lowest per-product limit in this cart).`;
      }
    }
    for(const item of items){
      if(item.isManual || !((item.discountPercent??0)>0 || (item.discountAmount??0)>0))continue;
      if(!ready)return "Could not check category / supplier discount settings. Retry before billing discounted items.";
      if(!allowed(item.productId))return NO_DISCOUNT_MESSAGE;
      const cap=capFor(item.productId);
      if(cap!=null){
        const effPct=item.discountType==="amount"?(item.price>0?(item.discountAmount??0)/item.price*100:0):(item.discountPercent??0);
        if(effPct>cap+0.01)return `Maximum discount for this product is ${cap}%.`;
      }
    }
    return null;
  };
  const blockReason=(id:string)=>byId.get(id)?.discountBlockReason;
  return {...query,ready,allowed,validate,blockReason,anyBlocked,blockedLabel,capFor,minCap};
}
