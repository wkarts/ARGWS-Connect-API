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

CREATE TABLE "StorageCleanupExecution" (
  "id" VARCHAR(64) NOT NULL,
  "scope" VARCHAR(16) NOT NULL,
  "instanceId" VARCHAR(191),
  "resource" VARCHAR(100) NOT NULL,
  "mode" VARCHAR(20) NOT NULL,
  "status" VARCHAR(20) NOT NULL,
  "requested" INTEGER NOT NULL DEFAULT 0,
  "removed" INTEGER NOT NULL DEFAULT 0,
  "skipped" INTEGER NOT NULL DEFAULT 0,
  "failed" INTEGER NOT NULL DEFAULT 0,
  "freedBytes" BIGINT NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP,
  CONSTRAINT "StorageCleanupExecution_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StorageCleanupExecution_createdAt_idx" ON "StorageCleanupExecution"("createdAt");
CREATE INDEX "StorageCleanupExecution_resource_createdAt_idx" ON "StorageCleanupExecution"("resource", "createdAt");
