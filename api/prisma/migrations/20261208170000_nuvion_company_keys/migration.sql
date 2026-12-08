ALTER TABLE "nuvion_recipients" ADD COLUMN "owner" TEXT NOT NULL DEFAULT '';
DROP INDEX "nuvion_recipients_bank_code_account_number_key";
CREATE UNIQUE INDEX "nuvion_recipients_owner_bank_code_account_number_key" ON "nuvion_recipients"("owner", "bank_code", "account_number");

CREATE TABLE "nuvion_connections" (
    "workspace_id" TEXT NOT NULL,
    "api_key_enc" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "webhook_id" TEXT,
    "webhook_secret_enc" TEXT,
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "nuvion_connections_pkey" PRIMARY KEY ("workspace_id")
);
CREATE UNIQUE INDEX "nuvion_connections_account_id_key" ON "nuvion_connections"("account_id");
ALTER TABLE "nuvion_connections" ADD CONSTRAINT "nuvion_connections_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
