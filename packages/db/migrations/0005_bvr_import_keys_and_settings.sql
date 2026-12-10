-- 0005_bvr_import_keys_and_settings.sql — Additive BVR deltas on PostgreSQL 16 (BD-06, N-22). NOT frozen canon:
-- hand-reviewed at Slice 1 pause P1. Depends on 0001-0004. Purely additive: no table, FK, column or row removed.

-- 1. Deterministic import keys (API:L33): UUIDv5 ids are derived from category slug, item sku and
--    `${sku}:${sku_suffix}` for variants, so re-imports are idempotent (PRD:L177-260 template).
--    Nullable: Admin create bodies (API §4) carry no slug/sku, so hand-created rows have none.
--    Uniqueness covers archived rows too: an archived key re-imported maps to the same UUIDv5 id.
ALTER TABLE menu_categories
  ADD COLUMN slug TEXT;
ALTER TABLE menu_items
  ADD COLUMN sku       TEXT,
  ADD COLUMN image_key TEXT;
ALTER TABLE menu_item_variants
  ADD COLUMN sku_suffix TEXT;

CREATE UNIQUE INDEX uq_menu_categories_slug ON menu_categories (slug) WHERE slug IS NOT NULL;
CREATE UNIQUE INDEX uq_menu_items_sku ON menu_items (sku) WHERE sku IS NOT NULL;
CREATE UNIQUE INDEX uq_menu_item_variants_sku_suffix ON menu_item_variants (menu_item_id, sku_suffix)
  WHERE sku_suffix IS NOT NULL;

-- 2. Integrity CHECKs (N-22). Keys: 1-64 chars, no whitespace or control chars, no ':' (the variant key
--    joins sku and sku_suffix with ':', so a ':' inside either would make two variants collide).
ALTER TABLE menu_categories
  ADD CONSTRAINT chk_menu_categories_slug_key CHECK (slug ~ '^[^[:space:][:cntrl:]:]{1,64}$');
ALTER TABLE menu_items
  ADD CONSTRAINT chk_menu_items_sku_key CHECK (sku ~ '^[^[:space:][:cntrl:]:]{1,64}$');
ALTER TABLE menu_item_variants
  ADD CONSTRAINT chk_menu_item_variants_sku_suffix_key CHECK (sku_suffix ~ '^[^[:space:][:cntrl:]:]{1,32}$');

--    image_key is a relative object key appended to MEDIA_PUBLIC_BASE_URL (DX:L74), e.g.
--    'menu/bry-chk-dum.webp': no scheme, no leading '/', no '..' segment, no '//', no backslash/whitespace.
ALTER TABLE menu_items
  ADD CONSTRAINT chk_menu_items_image_key_safe CHECK (
    image_key ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$'
    AND image_key !~ '\.\.'
    AND image_key !~ '//'
  );

-- 3. Runtime-configurable tax & statutory settings, values verbatim from PRD:L35-65 (PRD §2.1).
--    ON CONFLICT DO NOTHING: never overwrite a value an Admin has already set.
INSERT INTO store_settings (key, value_json) VALUES
  ('tax_config', '{
    "gst_mode": "INCLUSIVE",
    "gst_rate_bps": 500,
    "sac_code": "996331"
  }'::jsonb),
  ('pricing_defaults', '{
    "default_packaging_fee_paise": 0,
    "default_delivery_fee_paise": 2500,
    "default_free_delivery_above_paise": 39900,
    "default_min_order_value_paise": 14900,
    "max_order_value_paise": 500000,
    "max_cod_order_value_paise": 150000,
    "max_open_cod_orders_per_customer": 1
  }'::jsonb),
  ('merchant_legal', '{
    "legal_name": "Nagaraju Restaurant",
    "trade_name": "Nagaraju Restaurant",
    "address_line": "Near Shivaji Statue, Nalgonda, Telangana 508001",
    "gstin": "",
    "fssai_number": "",
    "support_phone_e164": "+919000000000",
    "grievance_officer": {
      "name": "Proprietor, Nagaraju Restaurant",
      "email": "privacy@nagarajurestaurant.in",
      "phone_e164": "+919000000000"
    }
  }'::jsonb)
ON CONFLICT (key) DO NOTHING;
