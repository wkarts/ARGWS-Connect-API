-- Additive and reversible service preferences. Existing optional integrations are
-- not switched off by this migration: only an explicit administrator action
-- creates a setting for a service.
CREATE TABLE IF NOT EXISTS "ManagerOptionalServiceSetting" (
  "service" VARCHAR(32) NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ManagerOptionalServiceSetting_pkey" PRIMARY KEY ("service")
);
