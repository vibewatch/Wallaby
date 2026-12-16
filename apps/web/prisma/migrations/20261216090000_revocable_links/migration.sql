-- Signed image links can be cancelled per reader.
ALTER TABLE "User" ADD COLUMN "mediaLinkVersion" INTEGER NOT NULL DEFAULT 0;

-- Public links are no longer stored as they are: existing shares end, and are shared again from the reader.
DROP INDEX "Entry_shareToken_key";
ALTER TABLE "Entry" DROP COLUMN "shareToken";
UPDATE "Entry" SET "sharedAt" = NULL;
ALTER TABLE "Entry" ADD COLUMN "shareNonce" TEXT;
ALTER TABLE "Entry" ADD COLUMN "shareTokenHash" TEXT;
CREATE UNIQUE INDEX "Entry_shareTokenHash_key" ON "Entry"("shareTokenHash");
