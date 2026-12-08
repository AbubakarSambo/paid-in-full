-- Lines imported from Lovable as PARTIAL became PENDING even when only kobo (<= 0.50, the app's paid
-- tolerance) were left unpaid, and their batches kept showing PARTIAL. Mark those lines paid, using the
-- payout ledger as the proof of payment. Safe to run twice; moves no money.
WITH paid_lines AS (
  UPDATE "batch_items" i
  SET "payout_status" = 'SUCCESS', "payout_message" = NULL, "updated_at" = NOW()
  FROM (
    SELECT "batch_item_id", SUM("amount") FILTER (WHERE "status" = 'SUCCESS') AS paid
    FROM "batch_item_payouts"
    GROUP BY "batch_item_id"
    HAVING COUNT(*) FILTER (WHERE "status" IN ('PENDING', 'PROCESSING')) = 0
  ) l
  WHERE l."batch_item_id" = i."id"
    AND i."payout_status" = 'PENDING'
    AND l.paid > 0
    AND l.paid >= i."total" - 0.5
  RETURNING i."id", i."batch_id"
)
-- The batch update cannot see the line update above, so lines just fixed are excluded by id.
UPDATE "batches" b
SET "payout_status" = 'SUCCESS', "updated_at" = NOW()
WHERE b."id" IN (SELECT "batch_id" FROM paid_lines)
  AND b."payout_status" NOT IN ('SUCCESS', 'CANCELLED')
  AND NOT EXISTS (
    SELECT 1 FROM "batch_items" o
    WHERE o."batch_id" = b."id"
      AND o."payout_status" NOT IN ('SUCCESS', 'CANCELLED')
      AND o."id" NOT IN (SELECT "id" FROM paid_lines)
  );
