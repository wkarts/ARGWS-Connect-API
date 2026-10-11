CREATE TABLE `StorageCleanupPolicy` (
  `id` INTEGER NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT true,
  `statusRetentionHours` INTEGER NOT NULL DEFAULT 24,
  `runEveryHours` INTEGER NOT NULL DEFAULT 24,
  `orphanCleanupEnabled` BOOLEAN NOT NULL DEFAULT false,
  `orphanRetentionHours` INTEGER NOT NULL DEFAULT 24,
  `rules` JSON NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `lastRunAt` TIMESTAMP NULL,
  `nextRunAt` TIMESTAMP NULL,
  `leaseUntil` TIMESTAMP NULL,
  `createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` TIMESTAMP NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
