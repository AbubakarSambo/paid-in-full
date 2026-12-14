CREATE TABLE "monnify_connections" (
    "workspace_id" TEXT NOT NULL,
    "api_key_enc" TEXT NOT NULL,
    "secret_key_enc" TEXT NOT NULL,
    "source_account_number" TEXT NOT NULL,
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "monnify_connections_pkey" PRIMARY KEY ("workspace_id")
);
CREATE UNIQUE INDEX "monnify_connections_source_account_number_key" ON "monnify_connections"("source_account_number");
ALTER TABLE "monnify_connections" ADD CONSTRAINT "monnify_connections_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
