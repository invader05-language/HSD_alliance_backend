ALTER TABLE "honors"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(3),
  ADD COLUMN "deleted_by_account_id" UUID;

ALTER TABLE "honors"
  ADD CONSTRAINT "honors_deleted_by_account_id_fkey"
  FOREIGN KEY ("deleted_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "honors_deleted_at_center_id_idx" ON "honors"("deleted_at", "center_id");
