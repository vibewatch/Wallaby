-- CreateTable
CREATE TABLE "UsageEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entryId" TEXT,
    "feature" TEXT,
    "value" REAL NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UsageEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "UsageDay" (
    "day" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "feature" TEXT NOT NULL DEFAULT '',
    "events" INTEGER NOT NULL,
    "users" INTEGER NOT NULL,
    "entries" INTEGER NOT NULL,
    "value" REAL NOT NULL,

    PRIMARY KEY ("day", "kind", "feature")
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Annotation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "quote" TEXT NOT NULL,
    "ranges" JSONB NOT NULL,
    "anchors" JSONB NOT NULL DEFAULT '[]',
    "color" TEXT NOT NULL DEFAULT 'yellow',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Annotation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Annotation_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "Entry" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Annotation" ("createdAt", "entryId", "id", "quote", "ranges", "text", "updatedAt", "userId") SELECT "createdAt", "entryId", "id", "quote", "ranges", "text", "updatedAt", "userId" FROM "Annotation";
DROP TABLE "Annotation";
ALTER TABLE "new_Annotation" RENAME TO "Annotation";
CREATE INDEX "Annotation_entryId_idx" ON "Annotation"("entryId");
CREATE INDEX "Annotation_userId_updatedAt_idx" ON "Annotation"("userId", "updatedAt");
CREATE TABLE "new_UserPreference" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "itemsPerPage" INTEGER NOT NULL DEFAULT 20,
    "language" TEXT NOT NULL DEFAULT 'en',
    "feedToken" TEXT,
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
    CONSTRAINT "UserPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_UserPreference" ("actionMarkAsRead", "afterArchive", "customCss", "displayThumbnails", "feedLimit", "feedToken", "font", "fontSize", "id", "itemsPerPage", "language", "libraryLayout", "lineHeight", "listMode", "maxWidth", "readingSpeed", "theme", "userId") SELECT "actionMarkAsRead", "afterArchive", "customCss", "displayThumbnails", "feedLimit", "feedToken", "font", "fontSize", "id", "itemsPerPage", "language", "libraryLayout", "lineHeight", "listMode", "maxWidth", "readingSpeed", "theme", "userId" FROM "UserPreference";
DROP TABLE "UserPreference";
ALTER TABLE "new_UserPreference" RENAME TO "UserPreference";
CREATE UNIQUE INDEX "UserPreference_userId_key" ON "UserPreference"("userId");
CREATE UNIQUE INDEX "UserPreference_feedToken_key" ON "UserPreference"("feedToken");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "UsageEvent_createdAt_idx" ON "UsageEvent"("createdAt");

-- CreateIndex
CREATE INDEX "UsageEvent_userId_kind_createdAt_idx" ON "UsageEvent"("userId", "kind", "createdAt");

