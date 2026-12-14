-- CreateTable
CREATE TABLE "AnnotationDeletion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnnotationDeletion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AnnotationDeletion_userId_deletedAt_idx" ON "AnnotationDeletion"("userId", "deletedAt");

-- AddForeignKey
ALTER TABLE "AnnotationDeletion" ADD CONSTRAINT "AnnotationDeletion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
