CREATE TABLE IF NOT EXISTS "core"."DrivingLicenseBinding" (
  "accountId" TEXT PRIMARY KEY REFERENCES "core"."Account"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "personId" TEXT NOT NULL REFERENCES "core"."Person"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "comparator" TEXT NOT NULL,
  "revision" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "DrivingLicenseBinding_comparator_key" ON "core"."DrivingLicenseBinding"("comparator");
CREATE UNIQUE INDEX IF NOT EXISTS "DrivingLicenseBinding_personId_key" ON "core"."DrivingLicenseBinding"("personId");
