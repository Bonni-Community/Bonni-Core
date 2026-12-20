CREATE TABLE IF NOT EXISTS "InventoryRecord" (
 "key" varchar(80) PRIMARY KEY,
 "value" jsonb NOT NULL,
 "revision" integer NOT NULL DEFAULT 1,
 "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
