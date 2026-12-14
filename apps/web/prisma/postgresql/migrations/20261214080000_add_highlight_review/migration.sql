-- AlterTable
ALTER TABLE "Annotation" ADD COLUMN     "reviewDueAt" TIMESTAMP(3),
ADD COLUMN     "reviewInterval" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reviewedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "UserPreference" ADD COLUMN     "reviewEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "reviewInBriefing" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reviewPerDay" INTEGER NOT NULL DEFAULT 5;

-- CreateIndex
CREATE INDEX "Annotation_userId_reviewDueAt_idx" ON "Annotation"("userId", "reviewDueAt");
