import { describe,it,expect,vi } from "vitest";
vi.mock("@workspace/db",async()=>await import("../../../../lib/db/src/schema"));
import { assertCategoryDiscounts,assertBillDiscountAllowed,assertBillDiscountWithinCaps,CategoryDiscountError } from "./category-discounts";

describe("category item discount policy",()=>{
  const productId="e0000000-0000-4000-8000-000000000004";
  const policy={productId,category:"STATIONERY",checkoutDiscountEnabled:false,cataloguePrice:100};
  it("allows full catalogue price in a disabled category",()=>{
    expect(()=>assertCategoryDiscounts([{productId,price:100}],[policy])).not.toThrow();
  });
  it("blocks explicit line discount even when price metadata is inconsistent",()=>{
    expect(()=>assertCategoryDiscounts([{productId,price:100,discountValue:10}],[policy])).toThrow(CategoryDiscountError);
  });
  it("blocks forged discounted price without client metadata",()=>{
    expect(()=>assertCategoryDiscounts([{productId,price:90}],[policy])).toThrow("No discount allowed");
  });
  it("does not disable catalogue promotions",()=>{
    expect(()=>assertCategoryDiscounts([{productId,price:80}],[{...policy,cataloguePrice:80}])).not.toThrow();
  });
  it("allows discounts in enabled categories",()=>{
    expect(()=>assertCategoryDiscounts([{productId,price:90,discountValue:10}],[{...policy,checkoutDiscountEnabled:true}])).not.toThrow();
  });
});

describe("bill-level discount policy",()=>{
  const productId="e0000000-0000-4000-8000-000000000004";
  const disabled={productId,category:"STATIONERY",checkoutDiscountEnabled:false,cataloguePrice:100};
  const enabled ={...disabled,checkoutDiscountEnabled:true};
  it("allows a bill discount when every item's category is enabled",()=>{
    expect(()=>assertBillDiscountAllowed(10,[enabled])).not.toThrow();
  });
  it("allows a zero / absent bill discount even with a disabled item",()=>{
    expect(()=>assertBillDiscountAllowed(0,[disabled])).not.toThrow();
  });
  it("blocks a bill discount when any item's category is disabled",()=>{
    expect(()=>assertBillDiscountAllowed(10,[disabled])).toThrow(CategoryDiscountError);
    expect(()=>assertBillDiscountAllowed(10,[enabled,disabled])).toThrow("No discount allowed");
  });
});

describe("per-product max discount cap",()=>{
  const productId="e0000000-0000-4000-8000-000000000004";
  const capped={productId,category:"TOYS",checkoutDiscountEnabled:true,cataloguePrice:100,maxDiscountPercent:5};
  it("allows a discount within the cap",()=>{
    // 5% off ₹100 → ₹95, exactly at the cap.
    expect(()=>assertCategoryDiscounts([{productId,price:95,discountValue:5}],[capped])).not.toThrow();
  });
  it("blocks a discount above the cap",()=>{
    // 10% off ₹100 → ₹90, beyond the 5% cap.
    expect(()=>assertCategoryDiscounts([{productId,price:90,discountValue:10}],[capped])).toThrow("Maximum discount for this product is 5%");
  });
  it("blocks a forged low price above the cap even without discount metadata",()=>{
    expect(()=>assertCategoryDiscounts([{productId,price:80}],[capped])).toThrow(CategoryDiscountError);
  });
  it("ignores the cap when no discount is applied",()=>{
    expect(()=>assertCategoryDiscounts([{productId,price:100}],[capped])).not.toThrow();
  });
  it("treats no cap (undefined) as unlimited",()=>{
    const uncapped={...capped,maxDiscountPercent:undefined};
    expect(()=>assertCategoryDiscounts([{productId,price:50,discountValue:50}],[uncapped])).not.toThrow();
  });
});

describe("whole-bill discount vs per-product caps",()=>{
  const a={productId:"e0000000-0000-4000-8000-00000000000a",category:"TOYS",checkoutDiscountEnabled:true,cataloguePrice:100,maxDiscountPercent:5};
  const b={productId:"e0000000-0000-4000-8000-00000000000b",category:"TOYS",checkoutDiscountEnabled:true,cataloguePrice:100,maxDiscountPercent:20};
  it("allows a bill discount within the smallest cap",()=>{
    // ₹10 off a ₹200 subtotal = 5%, equal to the smallest cap.
    expect(()=>assertBillDiscountWithinCaps(10,200,[a,b])).not.toThrow();
  });
  it("blocks a bill discount above the smallest cap",()=>{
    // ₹30 off ₹200 = 15% > 5% smallest cap.
    expect(()=>assertBillDiscountWithinCaps(30,200,[a,b])).toThrow("can't exceed 5%");
  });
  it("does nothing when no item is capped",()=>{
    expect(()=>assertBillDiscountWithinCaps(100,200,[{...a,maxDiscountPercent:null}])).not.toThrow();
  });
});
