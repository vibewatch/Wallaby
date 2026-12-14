-- AlterTable
ALTER TABLE "AiArtifact" ADD COLUMN "language" TEXT;

-- AlterTable
ALTER TABLE "UserPreference" ADD COLUMN "translationLanguage" TEXT;

-- AlterTable
ALTER TABLE "AiThread" ADD COLUMN "libraryTag" TEXT;
