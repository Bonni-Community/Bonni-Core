-- Additive registry only. No Account/Person/MemberProfile row or ID is rewritten.
DO $$ BEGIN
  CREATE TYPE "core"."ContactKind" AS ENUM ('PERSON', 'FAMILY', 'ORGANIZATION');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "core"."ContactBaseKind" AS ENUM ('GUEST', 'MEMBER');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "core"."ContactTemplate" (
  "id" TEXT PRIMARY KEY, "fields" JSONB NOT NULL, "revision" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE IF NOT EXISTS "core"."ContactGroup" (
  "id" TEXT PRIMARY KEY, "name" TEXT NOT NULL,
  "baseKind" "core"."ContactBaseKind" NOT NULL DEFAULT 'GUEST',
  "proposedPermissions" JSONB NOT NULL, "templateId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 0, "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ContactGroup_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "core"."ContactTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ContactGroup_templateId_key" ON "core"."ContactGroup"("templateId");
CREATE INDEX IF NOT EXISTS "ContactGroup_deletedAt_name_idx" ON "core"."ContactGroup"("deletedAt", "name");
CREATE TABLE IF NOT EXISTS "core"."Contact" (
  "id" TEXT PRIMARY KEY, "kind" "core"."ContactKind" NOT NULL DEFAULT 'PERSON',
  "personId" TEXT, "name" TEXT, "groupId" TEXT NOT NULL, "values" JSONB NOT NULL,
  "photo" TEXT, "revision" INTEGER NOT NULL DEFAULT 0, "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Contact_personId_fkey" FOREIGN KEY ("personId") REFERENCES "core"."Person"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Contact_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "core"."ContactGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "Contact_personId_key" ON "core"."Contact"("personId");
CREATE INDEX IF NOT EXISTS "Contact_deletedAt_groupId_idx" ON "core"."Contact"("deletedAt", "groupId");
CREATE TABLE IF NOT EXISTS "core"."ContactConnection" (
  "id" TEXT PRIMARY KEY, "fromId" TEXT NOT NULL, "toId" TEXT NOT NULL, "kind" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ContactConnection_fromId_fkey" FOREIGN KEY ("fromId") REFERENCES "core"."Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ContactConnection_toId_fkey" FOREIGN KEY ("toId") REFERENCES "core"."Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ContactConnection_fromId_toId_kind_key" ON "core"."ContactConnection"("fromId", "toId", "kind");
CREATE INDEX IF NOT EXISTS "ContactConnection_toId_idx" ON "core"."ContactConnection"("toId");
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'core_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "core"."Contact", "core"."ContactGroup", "core"."ContactTemplate", "core"."ContactConnection" TO "core_user";
  END IF;
END $$;
