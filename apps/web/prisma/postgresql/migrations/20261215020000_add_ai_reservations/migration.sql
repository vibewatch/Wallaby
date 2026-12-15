-- CreateTable
CREATE TABLE "AiReservation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiReservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiReservation_userId_expiresAt_idx" ON "AiReservation"("userId", "expiresAt");

-- AddForeignKey
ALTER TABLE "AiReservation" ADD CONSTRAINT "AiReservation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

