-- Executed by Core in the isolated Hub database, with its controlled deployment role.
CREATE TABLE IF NOT EXISTS "TreeRecord" (
  "key" varchar(80) PRIMARY KEY,
  "value" jsonb NOT NULL,
  "revision" integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
