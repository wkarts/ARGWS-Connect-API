CREATE TABLE "StorageCleanupPolicy" (
  "id" INTEGER NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "statusRetentionHours" INTEGER NOT NULL DEFAULT 24,
  "runEveryHours" INTEGER NOT NULL DEFAULT 24,
  "orphanCleanupEnabled" BOOLEAN NOT NULL DEFAULT false,
  "orphanRetentionHours" INTEGER NOT NULL DEFAULT 24,
  "rules" JSONB,
  "version" INTEGER NOT NULL DEFAULT 1,
  "lastRunAt" TIMESTAMP,
  "nextRunAt" TIMESTAMP,
  "leaseUntil" TIMESTAMP,
  "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP NOT NULL,
  CONSTRAINT "StorageCleanupPolicy_pkey" PRIMARY KEY ("id")
);
