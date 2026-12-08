import { pgTable, text, uuid, numeric, integer, timestamp, boolean, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const productsTable = pgTable(
  "products",
  {
    id:                uuid("id").primaryKey().defaultRandom(),
    /** Tenant owner. NULL = legacy Hira & Sons row (visible to all during migration). */
    tenantId:          text("tenant_id"),
    name:              text("name").notNull(),
    /* Uniqueness for sku & barcode is enforced PER TENANT via migration 0010
       (products_tenant_sku_uq / products_tenant_barcode_uq), NOT a global
       UNIQUE — so different shops may reuse the same SKU/barcode. */
    sku:               text("sku").notNull(),
    barcode:           text("barcode"),
    category:          text("category").notNull(),
    price:             numeric("price", { precision: 10, scale: 2 }).notNull(),
    salePrice:         numeric("sale_price", { precision: 10, scale: 2 }),
    salePriceUntil:    timestamp("sale_price_until", { withTimezone: true }),
    /** Cashier-controlled flag: only products with this true show on the
        Today's Deals page (independent of having a sale price). */
    isTodayDeal:       boolean("is_today_deal").notNull().default(false),
    /** Per-product checkout discount switch. false = cashiers cannot apply any
        %/₹ discount to this product (same rule as the category/supplier flags,
        and ANDed with them). Defaults true so existing products are unchanged. */
    checkoutDiscountEnabled: boolean("checkout_discount_enabled").notNull().default(true),
    /** Per-product maximum discount percentage a cashier may apply at checkout.
        NULL = no cap (any discount allowed, subject to checkoutDiscountEnabled).
        When set (1–100), item and whole-bill discounts on this product are
        refused above this percent. */
    maxDiscountPercent: integer("max_discount_percent"),
    stock:             integer("stock").notNull().default(0),
    lowStockThreshold: integer("low_stock_threshold").notNull().default(5),
    purchasePrice:     numeric("purchase_price", { precision: 10, scale: 2 }),
    imageUrl:          text("image_url"),
    supplierId:        uuid("supplier_id"),
    createdAt:         timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Soft delete (migration 0024). Non-NULL = archived: the product is gone
        from every catalogue-facing read (list/search/scan/stock check/billing)
        but its bills, refunds, reports and stock movements still resolve to
        it. Products are never hard-deleted once created. */
    deletedAt:         timestamp("deleted_at", { withTimezone: true }),
    zeroStockSince:    timestamp("zero_stock_since", { withTimezone: true }),
  },
  (table) => [
    index("products_sku_idx").on(table.sku),
    index("products_barcode_idx").on(table.barcode),
    index("products_tenant_idx").on(table.tenantId),
  ]
);

export const insertProductSchema = createInsertSchema(productsTable).omit({
  id: true,
  createdAt: true,
  zeroStockSince: true,
  deletedAt: true,
});

export type InsertProduct = z.infer<typeof insertProductSchema>;
export type Product = typeof productsTable.$inferSelect;
