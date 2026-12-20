-- Internal persistence ownership only. UI/API and existing IDs/data do not change.
-- Hub owns the model Product; Stüberl's not-yet-migrated local catalog stays separate.
DO $upgrade$
BEGIN
  IF to_regclass('stueberl."Product"') IS NOT NULL THEN
    IF to_regclass('stueberl."StueberlProduct"') IS NOT NULL THEN
      RAISE EXCEPTION 'STUEBERL_PRODUCT_UPGRADE_AMBIGUOUS_SCHEMA';
    END IF;
    ALTER TABLE stueberl."Product" RENAME TO "StueberlProduct";
    ALTER TABLE stueberl."StueberlProduct" RENAME CONSTRAINT "Product_pkey" TO "StueberlProduct_pkey";
    ALTER INDEX stueberl."Product_sku_key" RENAME TO "StueberlProduct_sku_key";
    ALTER INDEX stueberl."Product_type_idx" RENAME TO "StueberlProduct_type_idx";
    ALTER INDEX stueberl."Product_active_idx" RENAME TO "StueberlProduct_active_idx";
    ALTER TABLE stueberl."StueberlProduct" RENAME CONSTRAINT "Product_categoryId_fkey" TO "StueberlProduct_categoryId_fkey";
  END IF;
END
$upgrade$;
