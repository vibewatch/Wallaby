-- DropIndex
DROP INDEX "Annotation_userId_idx";

-- AlterTable
ALTER TABLE "Annotation" ADD COLUMN     "anchors" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "color" TEXT NOT NULL DEFAULT 'yellow';

-- AlterTable
ALTER TABLE "UserPreference" ADD COLUMN     "annotationTemplate" TEXT,
ADD COLUMN     "letterSpacing" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "readerTint" TEXT NOT NULL DEFAULT 'none',
ADD COLUMN     "usageMetrics" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "UsageEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entryId" TEXT,
    "feature" TEXT,
    "value" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageDay" (
    "day" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "feature" TEXT NOT NULL DEFAULT '',
    "events" INTEGER NOT NULL,
    "users" INTEGER NOT NULL,
    "entries" INTEGER NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "UsageDay_pkey" PRIMARY KEY ("day","kind","feature")
);

-- CreateIndex
CREATE INDEX "UsageEvent_createdAt_idx" ON "UsageEvent"("createdAt");

-- CreateIndex
CREATE INDEX "UsageEvent_userId_kind_createdAt_idx" ON "UsageEvent"("userId", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "Annotation_userId_updatedAt_idx" ON "Annotation"("userId", "updatedAt");

-- AddForeignKey
ALTER TABLE "UsageEvent" ADD CONSTRAINT "UsageEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

