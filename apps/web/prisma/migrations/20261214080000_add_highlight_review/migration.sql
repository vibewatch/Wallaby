-- AlterTable
ALTER TABLE "Annotation" ADD COLUMN "reviewDueAt" DATETIME;
ALTER TABLE "Annotation" ADD COLUMN "reviewInterval" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Annotation" ADD COLUMN "reviewedAt" DATETIME;

-- AlterTable
ALTER TABLE "UserPreference" ADD COLUMN "reviewEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "UserPreference" ADD COLUMN "reviewPerDay" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "UserPreference" ADD COLUMN "reviewInBriefing" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Annotation_userId_reviewDueAt_idx" ON "Annotation"("userId", "reviewDueAt");
