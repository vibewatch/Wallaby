-- DropIndex
DROP INDEX "OAuthClient_publicId_key";

-- DropIndex
DROP INDEX "OAuthClient_userId_createdAt_idx";

-- DropIndex
DROP INDEX "OAuthAccessToken_tokenHash_key";

-- DropIndex
DROP INDEX "OAuthAccessToken_clientId_idx";

-- DropIndex
DROP INDEX "OAuthAccessToken_userId_idx";

-- DropIndex
DROP INDEX "OAuthAccessToken_expiresAt_idx";

-- DropIndex
DROP INDEX "OAuthRefreshToken_tokenHash_key";

-- DropIndex
DROP INDEX "OAuthRefreshToken_clientId_idx";

-- DropIndex
DROP INDEX "OAuthRefreshToken_userId_idx";

-- DropIndex
DROP INDEX "OAuthRefreshToken_expiresAt_idx";

-- DropIndex
DROP INDEX "OAuthAuthorizationCode_codeHash_key";

-- DropIndex
DROP INDEX "OAuthAuthorizationCode_clientId_idx";

-- DropIndex
DROP INDEX "OAuthAuthorizationCode_userId_idx";

-- DropIndex
DROP INDEX "OAuthAuthorizationCode_expiresAt_idx";

-- DropIndex
DROP INDEX "PocketAuthorization_userId_key";

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "OAuthClient";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "OAuthAccessToken";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "OAuthRefreshToken";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "OAuthAuthorizationCode";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "PocketAuthorization";
PRAGMA foreign_keys=on;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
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
    CONSTRAINT "UserPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_UserPreference" ("actionMarkAsRead", "afterArchive", "customCss", "displayThumbnails", "feedLimit", "feedToken", "font", "fontSize", "id", "itemsPerPage", "language", "libraryLayout", "lineHeight", "listMode", "maxWidth", "readingSpeed", "theme", "userId") SELECT "actionMarkAsRead", "afterArchive", "customCss", "displayThumbnails", "feedLimit", "feedToken", "font", "fontSize", "id", "itemsPerPage", "language", "libraryLayout", "lineHeight", "listMode", "maxWidth", "readingSpeed", "theme", "userId" FROM "UserPreference";
DROP TABLE "UserPreference";
ALTER TABLE "new_UserPreference" RENAME TO "UserPreference";
CREATE UNIQUE INDEX "UserPreference_userId_key" ON "UserPreference"("userId");
CREATE UNIQUE INDEX "UserPreference_feedToken_key" ON "UserPreference"("feedToken");
CREATE TABLE "new_ImportJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "total" INTEGER NOT NULL DEFAULT 0,
    "imported" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" DATETIME,
    "heartbeatAt" DATETIME,
    "workerId" TEXT,
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ImportJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ImportJob" ("attempts", "availableAt", "completedAt", "createdAt", "error", "failed", "heartbeatAt", "id", "imported", "lockedAt", "skipped", "source", "startedAt", "status", "total", "updatedAt", "userId", "workerId") SELECT "attempts", "availableAt", "completedAt", "createdAt", "error", "failed", "heartbeatAt", "id", "imported", "lockedAt", "skipped", "source", "startedAt", "status", "total", "updatedAt", "userId", "workerId" FROM "ImportJob";
DROP TABLE "ImportJob";
ALTER TABLE "new_ImportJob" RENAME TO "ImportJob";
CREATE INDEX "ImportJob_userId_createdAt_idx" ON "ImportJob"("userId", "createdAt");
CREATE INDEX "ImportJob_status_availableAt_idx" ON "ImportJob"("status", "availableAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

