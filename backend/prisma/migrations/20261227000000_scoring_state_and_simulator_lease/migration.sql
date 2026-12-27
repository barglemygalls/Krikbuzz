ALTER TABLE "Match" ADD COLUMN "maxOvers" INTEGER NOT NULL DEFAULT 20;
ALTER TABLE "Player" ADD COLUMN "battingOrder" INTEGER;
ALTER TABLE "Innings" ADD COLUMN "target" INTEGER;
ALTER TABLE "Innings" ADD COLUMN "scoreState" JSONB;
ALTER TABLE "Innings" ADD COLUMN "completionReason" VARCHAR(24);
ALTER TABLE "Delivery" ADD COLUMN "event" JSONB;

CREATE TABLE "SimulatorLease" (
    "matchId" TEXT NOT NULL,
    "ownerId" VARCHAR(100) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SimulatorLease_pkey" PRIMARY KEY ("matchId")
);

ALTER TABLE "SimulatorLease" ADD CONSTRAINT "SimulatorLease_matchId_fkey"
FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;
