-- Which payout wallet a ledger entry moved money in. A company's balance is only what it holds in
-- the shared Monnify wallet; Nuvion payments are listed in the history but do not count against it.
ALTER TABLE "wallet_ledger_entries" ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'monnify';

UPDATE "wallet_ledger_entries" l
SET "provider" = 'nuvion', "balance_before" = NULL, "balance_after" = NULL
FROM "batch_item_payouts" p
WHERE l."source_id" = p."id" AND l."workspace_id" = p."workspace_id" AND p."provider" = 'nuvion';
