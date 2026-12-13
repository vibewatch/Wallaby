-- AlterTable
ALTER TABLE "InstanceConfiguration" ADD COLUMN "setupCodeHash" TEXT,
ADD COLUMN "setupCodeExpiresAt" TIMESTAMP(3);
