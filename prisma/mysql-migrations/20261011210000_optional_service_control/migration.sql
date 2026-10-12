-- Additive migration. Existing broker and tracking settings remain unchanged.
CREATE TABLE IF NOT EXISTS `ManagerOptionalServiceSetting` (
  `service` VARCHAR(32) NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT false,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` TIMESTAMP(3) NOT NULL,
  PRIMARY KEY (`service`)
);
