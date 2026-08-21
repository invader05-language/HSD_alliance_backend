-- Keep already-published owned media URLs and strictly static legacy image files.
-- Remove traversal, admin-preview, external and extensionless legacy image URLs.
UPDATE "content_revisions" AS revision
SET "published_blocks" = COALESCE((
  SELECT jsonb_agg(item.value ORDER BY item.ordinality)
  FROM jsonb_array_elements(revision."published_blocks") WITH ORDINALITY AS item(value, ordinality)
  WHERE item.value->>'type' <> 'image'
     OR item.value->>'url' ~ '^/api/v1/public/media/[^/]+(?:/thumbnail)?$'
     OR (
       item.value->>'url' ~* '^/(images|assets)/[A-Za-z0-9._~!$&''()*+,;=:@%/-]+\.(avif|gif|jpe?g|png|webp)$'
       AND item.value->>'url' !~ '(^|/)\.\.(/|$)'
     )
), '[]'::jsonb)
FROM "content_documents" AS document
WHERE document."published_revision_id" = revision."id"
  AND revision."published_blocks" IS NOT NULL;
