-- Per-product maximum discount percentage cap (NULL = no cap).
-- When set (1-100), cashiers cannot discount this product beyond this percent,
-- enforced on both item-level and whole-bill discounts at checkout.
ALTER TABLE products ADD COLUMN IF NOT EXISTS max_discount_percent integer;
