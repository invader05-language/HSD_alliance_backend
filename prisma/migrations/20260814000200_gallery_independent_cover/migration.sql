ALTER TABLE "gallery_revisions"
  ADD COLUMN "category" TEXT NOT NULL DEFAULT 'event_documentary',
  ADD COLUMN "year" TEXT NOT NULL DEFAULT '2025',
  ADD COLUMN "cover_attachment_id" UUID;

UPDATE "gallery_revisions"
SET "cover_attachment_id" = ("detail_attachment_ids"->>0)::uuid
WHERE "cover_attachment_id" IS NULL
  AND jsonb_typeof("detail_attachment_ids") = 'array'
  AND jsonb_array_length("detail_attachment_ids") > 0
  AND ("detail_attachment_ids"->>0) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';

CREATE TABLE "gallery_published_media_references" (
  "revision_id" UUID NOT NULL,
  "asset_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "gallery_published_media_references_pkey" PRIMARY KEY ("revision_id", "asset_id")
);

CREATE INDEX "gallery_published_media_references_asset_id_idx"
  ON "gallery_published_media_references"("asset_id");

ALTER TABLE "gallery_published_media_references"
  ADD CONSTRAINT "gallery_published_media_references_revision_id_fkey"
  FOREIGN KEY ("revision_id") REFERENCES "gallery_revisions"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "gallery_published_media_references"
  ADD CONSTRAINT "gallery_published_media_references_asset_id_fkey"
  FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
