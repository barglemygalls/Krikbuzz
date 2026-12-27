ALTER TYPE "PredictionStatus" RENAME VALUE 'SETTLED' TO 'SCORED';
ALTER TYPE "PredictionStatus" ADD VALUE 'COMPLETED';
ALTER TYPE "PredictionStatus" ADD VALUE 'ABANDONED';

CREATE TABLE "RealtimeEventOutbox" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "event" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" VARCHAR(500),
    CONSTRAINT "RealtimeEventOutbox_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RealtimeEventOutbox_eventId_key" ON "RealtimeEventOutbox"("eventId");
CREATE INDEX "RealtimeEventOutbox_publishedAt_createdAt_idx" ON "RealtimeEventOutbox"("publishedAt", "createdAt");
CREATE INDEX "RealtimeEventOutbox_matchId_createdAt_idx" ON "RealtimeEventOutbox"("matchId", "createdAt");
ALTER TABLE "RealtimeEventOutbox" ADD CONSTRAINT "RealtimeEventOutbox_matchId_fkey"
FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PredictionWindow" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "inningsId" TEXT NOT NULL,
    "inningsNumber" INTEGER NOT NULL,
    "overNumber" INTEGER NOT NULL,
    "status" "PredictionStatus" NOT NULL DEFAULT 'OPEN',
    "actualRuns" INTEGER,
    "actualBucket" "PredictionBucket",
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "scoredAt" TIMESTAMP(3),
    CONSTRAINT "PredictionWindow_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PredictionWindow_matchId_inningsNumber_overNumber_key" ON "PredictionWindow"("matchId", "inningsNumber", "overNumber");
CREATE INDEX "PredictionWindow_matchId_status_inningsNumber_overNumber_idx" ON "PredictionWindow"("matchId", "status", "inningsNumber", "overNumber");
ALTER TABLE "PredictionWindow" ADD CONSTRAINT "PredictionWindow_matchId_fkey"
FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PredictionWindow" ADD CONSTRAINT "PredictionWindow_inningsId_matchId_fkey"
FOREIGN KEY ("inningsId", "matchId") REFERENCES "Innings"("id", "matchId") ON DELETE RESTRICT ON UPDATE CASCADE;
