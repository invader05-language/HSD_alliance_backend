ALTER TABLE "project_revisions"
  ADD COLUMN "member_names" JSONB NOT NULL DEFAULT '[]'::jsonb;

UPDATE "project_revisions" AS revision
SET "member_names" = COALESCE((
  SELECT jsonb_agg(person."name" ORDER BY member."sort_order", person."name")
  FROM "project_revision_members" AS member
  JOIN "people" AS person ON person."id" = member."person_id"
  WHERE member."revision_id" = revision."id"
), '[]'::jsonb);
