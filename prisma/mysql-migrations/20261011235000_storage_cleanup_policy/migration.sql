CREATE TABLE `StorageCleanupPolicy` (
  `id` INTEGER NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT true,
  `statusRetentionHours` INTEGER NOT NULL DEFAULT 24,
  `runEveryHours` INTEGER NOT NULL DEFAULT 1,
  `orphanCleanupEnabled` BOOLEAN NOT NULL DEFAULT false,
  `orphanRetentionHours` INTEGER NOT NULL DEFAULT 24,
  `rules` JSON NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `lastRunAt` TIMESTAMP(3) NULL,
  `nextRunAt` TIMESTAMP(3) NULL,
  `leaseUntil` TIMESTAMP(3) NULL,
  `createdAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` TIMESTAMP(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `StorageCleanupExecution` (
  `id` VARCHAR(64) NOT NULL,
  `scope` VARCHAR(16) NOT NULL,
  `instanceId` VARCHAR(191) NULL,
  `resource` VARCHAR(100) NOT NULL,
  `mode` VARCHAR(20) NOT NULL,
  `status` VARCHAR(20) NOT NULL,
  `requested` INTEGER NOT NULL DEFAULT 0,
  `removed` INTEGER NOT NULL DEFAULT 0,
  `skipped` INTEGER NOT NULL DEFAULT 0,
  `failed` INTEGER NOT NULL DEFAULT 0,
  `freedBytes` BIGINT NOT NULL DEFAULT 0,
  `createdAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `finishedAt` TIMESTAMP(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `StorageCleanupExecution_createdAt_idx` (`createdAt`),
  INDEX `StorageCleanupExecution_resource_createdAt_idx` (`resource`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
