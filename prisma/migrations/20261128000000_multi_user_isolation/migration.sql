-- Multi-User Isolation Migration (Non-destructive / Lossless)
-- Adds AppUser (owner / member) with email + passwordHash, removes hardcoded 'singleton' defaults
-- for new profiles/integrations, adds AthleteProfile.userId and AiRunLog.athleteProfileId,
-- and ensures existing 'singleton' profile links remain intact for Owner migration.

-- 1. Create UserRole enum and AppUser table
CREATE TYPE "UserRole" AS ENUM ('owner', 'member');

CREATE TABLE "AppUser" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "passwordHash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'member',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppUser_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AppUser_email_key" ON "AppUser"("email");

-- 2. Evolve AthleteProfile to support AppUser relation and remove singleton default
ALTER TABLE "AthleteProfile" ALTER COLUMN "id" DROP DEFAULT;
ALTER TABLE "AthleteProfile" ADD COLUMN "userId" TEXT;

CREATE UNIQUE INDEX "AthleteProfile_userId_key" ON "AthleteProfile"("userId");

ALTER TABLE "AthleteProfile"
  ADD CONSTRAINT "AthleteProfile_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "AppUser"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- 3. Remove singleton defaults on RunningProfile & StravaIntegration and ensure links
ALTER TABLE "RunningProfile" ALTER COLUMN "id" DROP DEFAULT;
ALTER TABLE "StravaIntegration" ALTER COLUMN "id" DROP DEFAULT;

UPDATE "RunningProfile"
SET "athleteProfileId" = 'singleton'
WHERE "athleteProfileId" IS NULL
  AND "id" = 'singleton'
  AND EXISTS (SELECT 1 FROM "AthleteProfile" WHERE "id" = 'singleton');

UPDATE "StravaIntegration"
SET "athleteProfileId" = 'singleton'
WHERE "athleteProfileId" IS NULL
  AND "id" = 'singleton'
  AND EXISTS (SELECT 1 FROM "AthleteProfile" WHERE "id" = 'singleton');

-- 4. Add AiRunLog.athleteProfileId for tenant audit scoping
ALTER TABLE "AiRunLog" ADD COLUMN "athleteProfileId" TEXT;
CREATE INDEX "AiRunLog_athleteProfileId_createdAt_idx" ON "AiRunLog"("athleteProfileId", "createdAt" DESC);
