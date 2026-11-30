-- AlterTable
ALTER TABLE "wallet_topups" ADD COLUMN     "settled_at" TIMESTAMP(3),
ADD COLUMN     "settlement_status" TEXT,
ADD COLUMN     "settlement_checked_at" TIMESTAMP(3),
ADD COLUMN     "settlement_response" JSONB;

-- CreateTable
CREATE TABLE "monnify_settlement_events" (
    "id" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "monnify_settlement_events_pkey" PRIMARY KEY ("id")
);
