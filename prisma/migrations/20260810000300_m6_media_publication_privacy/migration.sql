-- Snapshot only safe same-origin legacy images for already-published revisions.
-- Editable legacy URL blocks remain invalid and can never be republished.
UPDATE "content_revisions" AS revision
SET "published_blocks" = COALESCE((
  SELECT jsonb_agg(item.value ORDER BY item.ordinality)
  FROM jsonb_array_elements(revision."blocks") WITH ORDINALITY AS item(value, ordinality)
  WHERE item.value->>'type' <> 'image'
     OR (
       item.value->>'type' = 'image'
       AND item.value ? 'url'
       AND item.value->>'url' ~ '^/(images|assets)/[A-Za-z0-9._~!$&''()*+,;=:@%/-]+$'
     )
), '[]'::jsonb)
FROM "content_documents" AS document
WHERE document."published_revision_id" = revision."id"
  AND revision."published_blocks" IS NULL;

CREATE TABLE "content_published_media_references" (
  "revision_id" UUID NOT NULL,
  "asset_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_published_media_references_pkey" PRIMARY KEY ("revision_id", "asset_id")
);

CREATE TABLE "portal_published_media_references" (
  "revision_id" UUID NOT NULL,
  "asset_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "portal_published_media_references_pkey" PRIMARY KEY ("revision_id", "asset_id")
);

CREATE INDEX "content_published_media_references_asset_id_idx"
  ON "content_published_media_references"("asset_id");
CREATE INDEX "portal_published_media_references_asset_id_idx"
  ON "portal_published_media_references"("asset_id");

ALTER TABLE "content_published_media_references"
  ADD CONSTRAINT "content_published_media_references_revision_id_fkey"
  FOREIGN KEY ("revision_id") REFERENCES "content_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "content_published_media_references"
  ADD CONSTRAINT "content_published_media_references_asset_id_fkey"
  FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "portal_published_media_references"
  ADD CONSTRAINT "portal_published_media_references_revision_id_fkey"
  FOREIGN KEY ("revision_id") REFERENCES "portal_configuration_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "portal_published_media_references"
  ADD CONSTRAINT "portal_published_media_references_asset_id_fkey"
  FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill publication references created by the first Task 6 implementation.
INSERT INTO "content_published_media_references" ("revision_id", "asset_id")
SELECT DISTINCT revision."id", asset."id"
FROM "content_documents" AS document
JOIN "content_revisions" AS revision ON revision."id" = document."published_revision_id"
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(revision."published_blocks", '[]'::jsonb)) AS block(value)
JOIN "media_assets" AS asset
  ON asset."public_token" = regexp_replace(block.value->>'url', '^/api/v1/public/media/([^/]+)$', '\1')
WHERE block.value->>'type' = 'image'
  AND block.value->>'url' ~ '^/api/v1/public/media/[^/]+$'
ON CONFLICT DO NOTHING;

INSERT INTO "portal_published_media_references" ("revision_id", "asset_id")
SELECT DISTINCT revision."id", asset."id"
FROM "portal_publications" AS publication
JOIN "portal_configuration_revisions" AS revision ON revision."id" = publication."revision_id"
CROSS JOIN LATERAL jsonb_each(COALESCE(revision."published_visuals", '{}'::jsonb)) AS visual(slot, value)
JOIN "media_assets" AS asset
  ON asset."public_token" = regexp_replace(visual.value->>'url', '^/api/v1/public/media/([^/]+)$', '\1')
WHERE visual.value->>'url' ~ '^/api/v1/public/media/[^/]+$'
ON CONFLICT DO NOTHING;
