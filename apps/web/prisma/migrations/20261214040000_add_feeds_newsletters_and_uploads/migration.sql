-- AlterTable
ALTER TABLE "Entry" ADD COLUMN "originalName" TEXT;
ALTER TABLE "Entry" ADD COLUMN "originalPath" TEXT;

-- CreateTable
CREATE TABLE "FeedSubscription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "siteUrl" TEXT,
    "title" TEXT NOT NULL,
    "tags" JSONB NOT NULL,
    "etag" TEXT,
    "lastModified" TEXT,
    "lastCheckedAt" DATETIME,
    "nextCheckAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "FeedSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FeedItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "subscriptionId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FeedItem_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "FeedSubscription" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "NewsletterInbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL DEFAULT 993,
    "tls" BOOLEAN NOT NULL DEFAULT true,
    "username" TEXT NOT NULL,
    "encryptedPassword" TEXT NOT NULL,
    "importedFolder" TEXT NOT NULL DEFAULT 'Imported',
    "allowedSenders" JSONB NOT NULL,
    "tags" JSONB NOT NULL,
    "lastCheckedAt" DATETIME,
    "nextCheckAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "NewsletterInbox_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "FeedSubscription_nextCheckAt_idx" ON "FeedSubscription"("nextCheckAt");

-- CreateIndex
CREATE UNIQUE INDEX "FeedSubscription_userId_url_key" ON "FeedSubscription"("userId", "url");

-- CreateIndex
CREATE UNIQUE INDEX "FeedItem_subscriptionId_key_key" ON "FeedItem"("subscriptionId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "NewsletterInbox_userId_key" ON "NewsletterInbox"("userId");

-- CreateIndex
CREATE INDEX "NewsletterInbox_nextCheckAt_idx" ON "NewsletterInbox"("nextCheckAt");

