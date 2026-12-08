-- Which rail each payout leg was sent on, so status checks always ask the right provider.
ALTER TABLE "batch_item_payouts" ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'monnify';

-- Nuvion needs a counterparty and a payment detail per destination account; they are created once.
CREATE TABLE "nuvion_recipients" (
    "id" TEXT NOT NULL,
    "bank_code" TEXT NOT NULL,
    "account_number" TEXT NOT NULL,
    "counterparty_id" TEXT NOT NULL,
    "payment_detail_id" TEXT NOT NULL,
    "account_holder_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nuvion_recipients_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "nuvion_recipients_bank_code_account_number_key" ON "nuvion_recipients"("bank_code", "account_number");
