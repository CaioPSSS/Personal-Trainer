-- Training Gaps, Pauses & Deterministic Return Ramp Migration (Non-destructive / Lossless)
-- Adds 'excused' to ScheduleStatus enum and creates TrainingGap table + enums.

-- 1. Extend ScheduleStatus with 'excused' (do not use 'excused' as literal/default in same migration)
ALTER TYPE "ScheduleStatus" ADD VALUE IF NOT EXISTS 'excused';

-- 2. Create TrainingGap enums
CREATE TYPE "TrainingGapSeverity" AS ENUM ('mild', 'moderate_severe');
CREATE TYPE "TrainingGapStatus" AS ENUM ('active_pause', 'returning', 'completed', 'cancelled');

-- 3. Create TrainingGap table
CREATE TABLE "TrainingGap" (
    "id" TEXT NOT NULL,
    "athleteProfileId" TEXT NOT NULL,
    "startDate" TEXT NOT NULL,
    "endDate" TEXT NOT NULL,
    "reasons" JSONB NOT NULL,
    "severity" "TrainingGapSeverity",
    "symptomFreeConfirmed" BOOLEAN NOT NULL DEFAULT true,
    "returnWeightKg" DOUBLE PRECISION,
    "notes" TEXT,
    "status" "TrainingGapStatus" NOT NULL DEFAULT 'returning',
    "returnStartedAt" TEXT,
    "rampRequiredSessions" INTEGER NOT NULL DEFAULT 0,
    "excusedEventsCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrainingGap_pkey" PRIMARY KEY ("id")
);

-- 4. Indexes and foreign key
CREATE INDEX "TrainingGap_athleteProfileId_startDate_idx" ON "TrainingGap"("athleteProfileId", "startDate" DESC);
CREATE INDEX "TrainingGap_athleteProfileId_status_idx" ON "TrainingGap"("athleteProfileId", "status");

ALTER TABLE "TrainingGap"
  ADD CONSTRAINT "TrainingGap_athleteProfileId_fkey"
  FOREIGN KEY ("athleteProfileId") REFERENCES "AthleteProfile"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
