-- Additive media for the existing Person identity. No accounts or roles created.
CREATE TABLE IF NOT EXISTS "core"."SecurityIdentityCode" (
  "id" TEXT PRIMARY KEY,
  "personId" TEXT NOT NULL REFERENCES "core"."Person"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "codeHash" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "lastUsedAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX IF NOT EXISTS "SecurityIdentityCode_codeHash_key" ON "core"."SecurityIdentityCode"("codeHash");
CREATE INDEX IF NOT EXISTS "SecurityIdentityCode_personId_revokedAt_idx" ON "core"."SecurityIdentityCode"("personId", "revokedAt");
GRANT SELECT, INSERT, UPDATE, DELETE ON "core"."SecurityIdentityCode" TO "core_user";
