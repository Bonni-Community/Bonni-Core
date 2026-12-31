-- CreateTable
CREATE TABLE "Product" (
    "id" UUID NOT NULL,
    "sku" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "baseUnitKey" VARCHAR(32) NOT NULL,
    "description" VARCHAR(4000),
    "barcode" VARCHAR(64),
    "imageMediaId" VARCHAR(160),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Mutation" (
    "id" UUID NOT NULL,
    "entity" VARCHAR(16) NOT NULL,
    "entityId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "stockItemId" UUID,
    "sourceModule" VARCHAR(180) NOT NULL,
    "operationId" UUID NOT NULL,
    "actorAccountId" VARCHAR(180) NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "revision" INTEGER NOT NULL,
    "resultJson" JSONB NOT NULL,
    "sourceInstanceId" UUID,
    "record" JSONB,
    "transactionRef" JSONB,
    "auditVersion" VARCHAR(32),
    "changes" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Mutation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductComponent" (
    "parentProductId" UUID NOT NULL,
    "componentProductId" UUID NOT NULL,
    "quantity" DECIMAL(18,6) NOT NULL,

    CONSTRAINT "ProductComponent_pkey" PRIMARY KEY ("parentProductId","componentProductId")
);

-- CreateTable
CREATE TABLE "StockItem" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "quantity" DECIMAL(18,6) NOT NULL,
    "serialNumber" VARCHAR(160),
    "parentStockItemId" UUID,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StockItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TreeRecord" (
    "key" VARCHAR(80) NOT NULL,
    "value" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TreeRecord_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "InventoryRecord" (
    "key" VARCHAR(80) NOT NULL,
    "value" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "InventoryRecord_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "Product_sku_key" ON "Product"("sku");

-- CreateIndex
CREATE INDEX "Product_active_id_idx" ON "Product"("active", "id");

-- CreateIndex
CREATE INDEX "Product_barcode_idx" ON "Product"("barcode");

-- CreateIndex
CREATE INDEX "Mutation_productId_idx" ON "Mutation"("productId");

-- CreateIndex
CREATE INDEX "Mutation_stockItemId_idx" ON "Mutation"("stockItemId");

-- CreateIndex
CREATE UNIQUE INDEX "Mutation_sourceModule_operationId_key" ON "Mutation"("sourceModule", "operationId");

-- CreateIndex
CREATE UNIQUE INDEX "Mutation_entity_entityId_revision_key" ON "Mutation"("entity", "entityId", "revision");

-- CreateIndex
CREATE INDEX "ProductComponent_componentProductId_idx" ON "ProductComponent"("componentProductId");

-- CreateIndex
CREATE INDEX "StockItem_active_id_idx" ON "StockItem"("active", "id");

-- CreateIndex
CREATE INDEX "StockItem_parentStockItemId_active_id_idx" ON "StockItem"("parentStockItemId", "active", "id");

-- CreateIndex
CREATE INDEX "StockItem_productId_active_id_idx" ON "StockItem"("productId", "active", "id");

-- CreateIndex
CREATE UNIQUE INDEX "StockItem_productId_serialNumber_key" ON "StockItem"("productId", "serialNumber");

-- AddForeignKey
ALTER TABLE "Mutation" ADD CONSTRAINT "Mutation_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mutation" ADD CONSTRAINT "Mutation_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductComponent" ADD CONSTRAINT "ProductComponent_parentProductId_fkey" FOREIGN KEY ("parentProductId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductComponent" ADD CONSTRAINT "ProductComponent_componentProductId_fkey" FOREIGN KEY ("componentProductId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockItem" ADD CONSTRAINT "StockItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockItem" ADD CONSTRAINT "StockItem_parentStockItemId_fkey" FOREIGN KEY ("parentStockItemId") REFERENCES "StockItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
