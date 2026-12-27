CREATE TYPE "UserRole" AS ENUM ('FAN', 'ADMIN');
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'DISABLED');
CREATE TYPE "MatchStatus" AS ENUM ('LIVE', 'UPCOMING', 'COMPLETED');
CREATE TYPE "PredictionBucket" AS ENUM ('0-5', '6-10', '11+');
CREATE TYPE "PredictionStatus" AS ENUM ('OPEN', 'LOCKED', 'SETTLED');
CREATE TYPE "ChatModerationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE "User" (
  "id" TEXT NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "email" VARCHAR(254) NOT NULL,
  "passwordHash" VARCHAR(255) NOT NULL,
  "role" "UserRole" NOT NULL DEFAULT 'FAN',
  "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Team" (
  "id" TEXT NOT NULL,
  "name" VARCHAR(100) NOT NULL,
  "shortName" VARCHAR(16),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Match" (
  "id" TEXT NOT NULL,
  "title" VARCHAR(160) NOT NULL,
  "seriesName" VARCHAR(160),
  "format" VARCHAR(32),
  "status" "MatchStatus" NOT NULL DEFAULT 'UPCOMING',
  "isDemo" BOOLEAN NOT NULL DEFAULT false,
  "venue" VARCHAR(160),
  "scheduledAt" TIMESTAMP(3),
  "currentInnings" INTEGER NOT NULL DEFAULT 1,
  "resultText" VARCHAR(240),
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "Match_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MatchTeam" (
  "matchId" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  CONSTRAINT "MatchTeam_pkey" PRIMARY KEY ("matchId", "teamId")
);

CREATE TABLE "Player" (
  "id" TEXT NOT NULL,
  "teamId" TEXT,
  "name" VARCHAR(100) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Player_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Innings" (
  "id" TEXT NOT NULL,
  "matchId" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "battingTeamId" TEXT,
  "status" VARCHAR(24) NOT NULL DEFAULT 'IN_PROGRESS',
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt" TIMESTAMP(3),
  CONSTRAINT "Innings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Delivery" (
  "id" TEXT NOT NULL,
  "matchId" TEXT NOT NULL,
  "inningsId" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "overNumber" INTEGER NOT NULL,
  "ballNumber" INTEGER NOT NULL,
  "batterId" TEXT,
  "bowlerId" TEXT,
  "batterRuns" INTEGER NOT NULL DEFAULT 0,
  "extraRuns" INTEGER NOT NULL DEFAULT 0,
  "totalRuns" INTEGER NOT NULL DEFAULT 0,
  "legal" BOOLEAN NOT NULL DEFAULT true,
  "deliveryType" VARCHAR(32) NOT NULL DEFAULT 'legal',
  "extras" JSONB,
  "wickets" JSONB,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Delivery_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Prediction" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "matchId" TEXT NOT NULL,
  "inningsId" TEXT NOT NULL,
  "inningsNumber" INTEGER NOT NULL,
  "overNumber" INTEGER NOT NULL,
  "bucket" "PredictionBucket" NOT NULL,
  "status" "PredictionStatus" NOT NULL DEFAULT 'OPEN',
  "actualRuns" INTEGER,
  "actualBucket" "PredictionBucket",
  "points" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "settledAt" TIMESTAMP(3),
  CONSTRAINT "Prediction_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ChatMessage" (
  "id" TEXT NOT NULL,
  "matchId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "text" VARCHAR(1000) NOT NULL,
  "moderation" "ChatModerationStatus" NOT NULL DEFAULT 'PENDING',
  "moderationNote" VARCHAR(240),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "moderatedAt" TIMESTAMP(3),
  CONSTRAINT "ChatMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE INDEX "User_status_createdAt_idx" ON "User"("status", "createdAt");
CREATE UNIQUE INDEX "Team_name_key" ON "Team"("name");
CREATE INDEX "Match_isDemo_status_scheduledAt_idx" ON "Match"("isDemo", "status", "scheduledAt");
CREATE INDEX "Match_status_scheduledAt_idx" ON "Match"("status", "scheduledAt");
CREATE UNIQUE INDEX "MatchTeam_matchId_position_key" ON "MatchTeam"("matchId", "position");
CREATE INDEX "MatchTeam_teamId_idx" ON "MatchTeam"("teamId");
CREATE INDEX "Player_teamId_name_idx" ON "Player"("teamId", "name");
CREATE UNIQUE INDEX "Innings_matchId_number_key" ON "Innings"("matchId", "number");
CREATE UNIQUE INDEX "Innings_id_matchId_key" ON "Innings"("id", "matchId");
CREATE INDEX "Innings_matchId_status_idx" ON "Innings"("matchId", "status");
CREATE UNIQUE INDEX "Delivery_matchId_sequence_key" ON "Delivery"("matchId", "sequence");
CREATE INDEX "Delivery_matchId_sequence_idx" ON "Delivery"("matchId", "sequence");
CREATE INDEX "Delivery_inningsId_overNumber_ballNumber_idx" ON "Delivery"("inningsId", "overNumber", "ballNumber");
CREATE INDEX "Delivery_matchId_inningsId_createdAt_idx" ON "Delivery"("matchId", "inningsId", "createdAt");
CREATE UNIQUE INDEX "Prediction_userId_matchId_inningsNumber_overNumber_key" ON "Prediction"("userId", "matchId", "inningsNumber", "overNumber");
CREATE INDEX "Prediction_matchId_inningsNumber_overNumber_status_idx" ON "Prediction"("matchId", "inningsNumber", "overNumber", "status");
CREATE INDEX "Prediction_userId_createdAt_idx" ON "Prediction"("userId", "createdAt");
CREATE INDEX "ChatMessage_matchId_createdAt_idx" ON "ChatMessage"("matchId", "createdAt");
CREATE INDEX "ChatMessage_userId_createdAt_idx" ON "ChatMessage"("userId", "createdAt");
CREATE INDEX "ChatMessage_matchId_moderation_createdAt_idx" ON "ChatMessage"("matchId", "moderation", "createdAt");

ALTER TABLE "MatchTeam" ADD CONSTRAINT "MatchTeam_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MatchTeam" ADD CONSTRAINT "MatchTeam_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Player" ADD CONSTRAINT "Player_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Innings" ADD CONSTRAINT "Innings_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Innings" ADD CONSTRAINT "Innings_battingTeamId_fkey" FOREIGN KEY ("battingTeamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_inningsId_matchId_fkey" FOREIGN KEY ("inningsId", "matchId") REFERENCES "Innings"("id", "matchId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_batterId_fkey" FOREIGN KEY ("batterId") REFERENCES "Player"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_bowlerId_fkey" FOREIGN KEY ("bowlerId") REFERENCES "Player"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Prediction" ADD CONSTRAINT "Prediction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Prediction" ADD CONSTRAINT "Prediction_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Prediction" ADD CONSTRAINT "Prediction_inningsId_matchId_fkey" FOREIGN KEY ("inningsId", "matchId") REFERENCES "Innings"("id", "matchId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
