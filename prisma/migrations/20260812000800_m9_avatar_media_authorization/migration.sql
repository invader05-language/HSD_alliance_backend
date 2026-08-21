-- Legacy avatar values were synthetic `asset_*` strings, not media-asset IDs.
-- They cannot be proven safe, so fail closed before enforcing the relation.
UPDATE "people" AS person
SET "avatar_asset_id" = NULL,
    "avatar_approved" = FALSE
WHERE person."avatar_asset_id" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "media_assets" AS asset
    WHERE asset."id"::text = person."avatar_asset_id"
  );

ALTER TABLE "people"
  ALTER COLUMN "avatar_asset_id" TYPE UUID
  USING "avatar_asset_id"::uuid;

ALTER TABLE "people"
  ADD CONSTRAINT "people_avatar_asset_id_fkey"
  FOREIGN KEY ("avatar_asset_id") REFERENCES "media_assets"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "people_avatar_asset_id_avatar_approved_idx"
  ON "people"("avatar_asset_id", "avatar_approved")
  WHERE "avatar_asset_id" IS NOT NULL;
