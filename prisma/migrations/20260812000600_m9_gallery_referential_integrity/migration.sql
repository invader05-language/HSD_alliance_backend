-- Fail closed before installing the missing Gallery ownership constraints.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "galleries" AS gallery
    LEFT JOIN "centers" AS center ON center."id" = gallery."center_id"
    WHERE center."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot add galleries.center_id FK: orphaned center reference exists';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "galleries" AS gallery
    LEFT JOIN "accounts" AS account ON account."id" = gallery."created_by_account_id"
    WHERE account."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot add galleries.created_by_account_id FK: orphaned account reference exists';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "gallery_revisions" AS revision
    LEFT JOIN "accounts" AS account ON account."id" = revision."created_by_account_id"
    WHERE account."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot add gallery_revisions.created_by_account_id FK: orphaned account reference exists';
  END IF;
END
$$;

ALTER TABLE "galleries"
  ADD CONSTRAINT "galleries_center_id_fkey"
  FOREIGN KEY ("center_id") REFERENCES "centers"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "galleries"
  VALIDATE CONSTRAINT "galleries_center_id_fkey";

ALTER TABLE "galleries"
  ADD CONSTRAINT "galleries_created_by_account_id_fkey"
  FOREIGN KEY ("created_by_account_id") REFERENCES "accounts"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "galleries"
  VALIDATE CONSTRAINT "galleries_created_by_account_id_fkey";

ALTER TABLE "gallery_revisions"
  ADD CONSTRAINT "gallery_revisions_created_by_account_id_fkey"
  FOREIGN KEY ("created_by_account_id") REFERENCES "accounts"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "gallery_revisions"
  VALIDATE CONSTRAINT "gallery_revisions_created_by_account_id_fkey";
