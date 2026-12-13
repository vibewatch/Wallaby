-- DropForeignKey
ALTER TABLE "OAuthClient" DROP CONSTRAINT "OAuthClient_userId_fkey";

-- DropForeignKey
ALTER TABLE "OAuthAccessToken" DROP CONSTRAINT "OAuthAccessToken_clientId_fkey";

-- DropForeignKey
ALTER TABLE "OAuthAccessToken" DROP CONSTRAINT "OAuthAccessToken_userId_fkey";

-- DropForeignKey
ALTER TABLE "OAuthRefreshToken" DROP CONSTRAINT "OAuthRefreshToken_clientId_fkey";

-- DropForeignKey
ALTER TABLE "OAuthRefreshToken" DROP CONSTRAINT "OAuthRefreshToken_userId_fkey";

-- DropForeignKey
ALTER TABLE "OAuthAuthorizationCode" DROP CONSTRAINT "OAuthAuthorizationCode_clientId_fkey";

-- DropForeignKey
ALTER TABLE "OAuthAuthorizationCode" DROP CONSTRAINT "OAuthAuthorizationCode_userId_fkey";

-- DropForeignKey
ALTER TABLE "PocketAuthorization" DROP CONSTRAINT "PocketAuthorization_userId_fkey";

-- AlterTable
ALTER TABLE "UserPreference" DROP COLUMN "pocketConsumerKey";

-- AlterTable
ALTER TABLE "ImportJob" DROP COLUMN "options",
DROP COLUMN "remoteCredential";

-- DropTable
DROP TABLE "OAuthClient";

-- DropTable
DROP TABLE "OAuthAccessToken";

-- DropTable
DROP TABLE "OAuthRefreshToken";

-- DropTable
DROP TABLE "OAuthAuthorizationCode";

-- DropTable
DROP TABLE "PocketAuthorization";

