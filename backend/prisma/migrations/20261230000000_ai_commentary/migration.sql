CREATE TABLE "DeliveryCommentary" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "text" VARCHAR(320) NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    "provider" VARCHAR(48) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryCommentary_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeliveryCommentary_deliveryId_key" ON "DeliveryCommentary"("deliveryId");
CREATE UNIQUE INDEX "DeliveryCommentary_matchId_sequence_key" ON "DeliveryCommentary"("matchId", "sequence");
CREATE INDEX "DeliveryCommentary_matchId_sequence_idx" ON "DeliveryCommentary"("matchId", "sequence");

ALTER TABLE "DeliveryCommentary" ADD CONSTRAINT "DeliveryCommentary_deliveryId_fkey"
FOREIGN KEY ("deliveryId") REFERENCES "Delivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;
