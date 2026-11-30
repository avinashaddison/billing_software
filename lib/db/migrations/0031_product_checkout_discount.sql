-- Additive only: preserve existing products, prices, stock and payments.
-- Per-product checkout discount switch. Defaults true so every existing
-- product stays discountable (no behaviour change until a cashier flips it).
ALTER TABLE products ADD COLUMN IF NOT EXISTS checkout_discount_enabled boolean NOT NULL DEFAULT true;
