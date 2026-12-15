-- Private feed tokens are kept as SHA-256 hashes. Existing plain tokens cannot be converted
-- without exposing them, so they are dropped: readers create a new feed token in Settings.

-- DropIndex
DROP INDEX "UserPreference_feedToken_key";

-- AlterTable
ALTER TABLE "UserPreference" DROP COLUMN "feedToken",
ADD COLUMN     "feedTokenHash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "UserPreference_feedTokenHash_key" ON "UserPreference"("feedTokenHash");

