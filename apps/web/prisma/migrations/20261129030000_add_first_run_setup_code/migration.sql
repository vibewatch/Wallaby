-- AlterTable
ALTER TABLE "InstanceConfiguration" ADD COLUMN "setupCodeHash" TEXT;
ALTER TABLE "InstanceConfiguration" ADD COLUMN "setupCodeExpiresAt" DATETIME;
