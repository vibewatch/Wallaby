-- Private feed tokens are kept as SHA-256 hashes. Existing plain tokens cannot be converted
-- without exposing them, so they are dropped: readers create a new feed token in Settings.

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_UserPreference" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "itemsPerPage" INTEGER NOT NULL DEFAULT 20,
    "language" TEXT NOT NULL DEFAULT 'en',
    "feedTokenHash" TEXT,
    "feedLimit" INTEGER NOT NULL DEFAULT 50,
    "readingSpeed" REAL NOT NULL DEFAULT 200,
    "actionMarkAsRead" BOOLEAN NOT NULL DEFAULT false,
    "afterArchive" TEXT NOT NULL DEFAULT 'stay',
    "listMode" BOOLEAN NOT NULL DEFAULT false,
    "libraryLayout" TEXT NOT NULL DEFAULT 'list',
    "displayThumbnails" BOOLEAN NOT NULL DEFAULT true,
    "theme" TEXT NOT NULL DEFAULT 'auto',
    "font" TEXT NOT NULL DEFAULT 'sans',
    "fontSize" REAL NOT NULL DEFAULT 1,
    "lineHeight" REAL NOT NULL DEFAULT 1.75,
    "maxWidth" INTEGER NOT NULL DEFAULT 760,
    "customCss" TEXT,
    "letterSpacing" REAL NOT NULL DEFAULT 0,
    "readerTint" TEXT NOT NULL DEFAULT 'none',
    "annotationTemplate" TEXT,
    "usageMetrics" BOOLEAN NOT NULL DEFAULT true,
    "translationLanguage" TEXT,
    "autoArchiveListened" BOOLEAN NOT NULL DEFAULT false,
    "briefingEnabled" BOOLEAN NOT NULL DEFAULT false,
    "briefingTime" TEXT NOT NULL DEFAULT '07:00',
    "briefingTimezone" TEXT NOT NULL DEFAULT 'UTC',
    "briefingSource" JSONB,
    "briefingLength" INTEGER NOT NULL DEFAULT 10,
    "reviewEnabled" BOOLEAN NOT NULL DEFAULT true,
    "reviewPerDay" INTEGER NOT NULL DEFAULT 5,
    "reviewInBriefing" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "UserPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_UserPreference" ("actionMarkAsRead", "afterArchive", "annotationTemplate", "autoArchiveListened", "briefingEnabled", "briefingLength", "briefingSource", "briefingTime", "briefingTimezone", "customCss", "displayThumbnails", "feedLimit", "font", "fontSize", "id", "itemsPerPage", "language", "letterSpacing", "libraryLayout", "lineHeight", "listMode", "maxWidth", "readerTint", "readingSpeed", "reviewEnabled", "reviewInBriefing", "reviewPerDay", "theme", "translationLanguage", "usageMetrics", "userId") SELECT "actionMarkAsRead", "afterArchive", "annotationTemplate", "autoArchiveListened", "briefingEnabled", "briefingLength", "briefingSource", "briefingTime", "briefingTimezone", "customCss", "displayThumbnails", "feedLimit", "font", "fontSize", "id", "itemsPerPage", "language", "letterSpacing", "libraryLayout", "lineHeight", "listMode", "maxWidth", "readerTint", "readingSpeed", "reviewEnabled", "reviewInBriefing", "reviewPerDay", "theme", "translationLanguage", "usageMetrics", "userId" FROM "UserPreference";
DROP TABLE "UserPreference";
ALTER TABLE "new_UserPreference" RENAME TO "UserPreference";
CREATE UNIQUE INDEX "UserPreference_userId_key" ON "UserPreference"("userId");
CREATE UNIQUE INDEX "UserPreference_feedTokenHash_key" ON "UserPreference"("feedTokenHash");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

