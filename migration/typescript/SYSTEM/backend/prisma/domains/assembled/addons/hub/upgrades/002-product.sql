-- DEV.01 -> DEV.02. Executed by Core during stopped-system schema preparation,
-- in one transaction, before Prisma push, on primary and mirror independently.
-- Keeps IDs, timestamps, recorded responses and retry hashes intact.
DO $upgrade$
BEGIN
  IF to_regclass('hub."HubProduct"') IS NOT NULL OR to_regclass('hub."HubProductMutation"') IS NOT NULL THEN
    IF to_regclass('hub."HubProduct"') IS NULL OR to_regclass('hub."HubProductMutation"') IS NULL
       OR to_regclass('hub."Product"') IS NOT NULL OR to_regclass('hub."Mutation"') IS NOT NULL THEN
      RAISE EXCEPTION 'HUB_UPGRADE_AMBIGUOUS_SCHEMA';
    END IF;
    ALTER TABLE hub."HubProduct" RENAME TO "Product";
    ALTER TABLE hub."HubProductMutation" RENAME TO "Mutation";
    ALTER TABLE hub."Product" RENAME CONSTRAINT "HubProduct_pkey" TO "Product_pkey";
    ALTER INDEX hub."HubProduct_sku_key" RENAME TO "Product_sku_key";
    ALTER INDEX hub."HubProduct_active_id_idx" RENAME TO "Product_active_id_idx";
    ALTER INDEX hub."HubProduct_barcode_idx" RENAME TO "Product_barcode_idx";
    ALTER TABLE hub."Mutation" RENAME CONSTRAINT "HubProductMutation_pkey" TO "Mutation_pkey";
    ALTER TABLE hub."Mutation" RENAME CONSTRAINT "HubProductMutation_productId_fkey" TO "Mutation_productId_fkey";
    ALTER INDEX hub."HubProductMutation_sourceModule_operationId_key" RENAME TO "Mutation_sourceModule_operationId_key";
    DROP INDEX hub."HubProductMutation_productId_revision_key";
    ALTER TABLE hub."Mutation" ADD COLUMN "entity" VARCHAR(16), ADD COLUMN "entityId" UUID;
    UPDATE hub."Mutation" SET "entity" = 'Product', "entityId" = "productId";
    ALTER TABLE hub."Mutation" ALTER COLUMN "entity" SET NOT NULL, ALTER COLUMN "entityId" SET NOT NULL,
      ALTER COLUMN "kind" TYPE VARCHAR(32);
    CREATE UNIQUE INDEX "Mutation_entity_entityId_revision_key" ON hub."Mutation" ("entity", "entityId", "revision");
  END IF;
END
$upgrade$;
