CREATE TABLE "pif_cards" (
    "workspace_id" TEXT NOT NULL,
    "authorization_code" TEXT,
    "email" TEXT,
    "card_last4" TEXT,
    "card_brand" TEXT,
    "auto_renew" BOOLEAN NOT NULL DEFAULT false,
    "pending_reference" TEXT,
    "last_attempt_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pif_cards_pkey" PRIMARY KEY ("workspace_id")
);

ALTER TABLE "pif_cards" ADD CONSTRAINT "pif_cards_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
