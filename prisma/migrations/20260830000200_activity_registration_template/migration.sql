CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE "activity_registration_templates" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "key" TEXT NOT NULL DEFAULT 'global',
  "version" INTEGER NOT NULL DEFAULT 1,
  "working_revision_id" UUID,
  "published_revision_id" UUID,
  "created_by_account_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "activity_registration_templates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "activity_registration_templates_key_key" ON "activity_registration_templates"("key");
CREATE UNIQUE INDEX "activity_registration_templates_working_revision_id_key" ON "activity_registration_templates"("working_revision_id");
CREATE UNIQUE INDEX "activity_registration_templates_published_revision_id_key" ON "activity_registration_templates"("published_revision_id");

CREATE TABLE "activity_registration_template_revisions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "template_id" UUID NOT NULL,
  "revision_number" INTEGER NOT NULL,
  "fields" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "created_by_account_id" UUID,
  "published_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "activity_registration_template_revisions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "activity_registration_template_revisions_template_id_revision_number_key" ON "activity_registration_template_revisions"("template_id", "revision_number");
CREATE INDEX "activity_registration_template_revisions_template_id_created_at_idx" ON "activity_registration_template_revisions"("template_id", "created_at");

ALTER TABLE "activity_registration_template_revisions" ADD CONSTRAINT "activity_registration_template_revisions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "activity_registration_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activity_registration_template_revisions" ADD CONSTRAINT "activity_registration_template_revisions_created_by_account_id_fkey" FOREIGN KEY ("created_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activity_registration_templates" ADD CONSTRAINT "activity_registration_templates_created_by_account_id_fkey" FOREIGN KEY ("created_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "activities" ADD COLUMN "registration_template_revision_id" UUID;
ALTER TABLE "activity_registrations" ADD COLUMN "template_revision_id" UUID;
ALTER TABLE "activity_registrations" ADD COLUMN "answers" JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "activity_registrations" ADD COLUMN "member_name_snapshot" TEXT;
ALTER TABLE "activity_registrations" ADD COLUMN "student_id_snapshot" TEXT;

INSERT INTO "activity_registration_templates" ("key", "version", "updated_at")
VALUES ('global', 1, CURRENT_TIMESTAMP);

WITH template AS (
  SELECT "id" FROM "activity_registration_templates" WHERE "key" = 'global'
), revision AS (
  INSERT INTO "activity_registration_template_revisions" ("template_id", "revision_number", "fields", "published_at")
  SELECT "id", 1, '[]'::jsonb, CURRENT_TIMESTAMP FROM template
  RETURNING "id", "template_id"
)
UPDATE "activity_registration_templates" AS t
SET "working_revision_id" = revision."id", "published_revision_id" = revision."id"
FROM revision
WHERE t."id" = revision."template_id";

ALTER TABLE "activity_registration_templates"
  ADD CONSTRAINT "activity_registration_templates_working_revision_id_fkey"
  FOREIGN KEY ("working_revision_id") REFERENCES "activity_registration_template_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activity_registration_templates"
  ADD CONSTRAINT "activity_registration_templates_published_revision_id_fkey"
  FOREIGN KEY ("published_revision_id") REFERENCES "activity_registration_template_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

UPDATE "activities"
SET "registration_template_revision_id" = (
  SELECT "id" FROM "activity_registration_template_revisions"
  WHERE "template_id" = (SELECT "id" FROM "activity_registration_templates" WHERE "key" = 'global')
    AND "revision_number" = 1
  )
WHERE "registration_open" = TRUE
   OR EXISTS (SELECT 1 FROM "activity_registrations" r WHERE r."activity_id" = "activities"."id");

UPDATE "activity_registrations" AS registration
SET
  "template_revision_id" = COALESCE(activity."registration_template_revision_id", (
    SELECT "id" FROM "activity_registration_template_revisions"
    WHERE "template_id" = (SELECT "id" FROM "activity_registration_templates" WHERE "key" = 'global')
      AND "revision_number" = 1
  )),
  "member_name_snapshot" = person."name",
  "student_id_snapshot" = person."student_id"
FROM "activities" AS activity
JOIN "accounts" AS account ON account."id" = registration."account_id"
JOIN "people" AS person ON person."id" = account."person_id"
WHERE activity."id" = registration."activity_id";

ALTER TABLE "activity_registrations" ALTER COLUMN "template_revision_id" SET NOT NULL;
ALTER TABLE "activity_registrations" ALTER COLUMN "member_name_snapshot" SET NOT NULL;
ALTER TABLE "activity_registrations" ALTER COLUMN "student_id_snapshot" SET NOT NULL;

ALTER TABLE "activities" ADD CONSTRAINT "activities_registration_template_revision_id_fkey" FOREIGN KEY ("registration_template_revision_id") REFERENCES "activity_registration_template_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activity_registrations" ADD CONSTRAINT "activity_registrations_template_revision_id_fkey" FOREIGN KEY ("template_revision_id") REFERENCES "activity_registration_template_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "activities_registration_template_revision_id_idx" ON "activities"("registration_template_revision_id");
CREATE INDEX "activity_registrations_template_revision_id_idx" ON "activity_registrations"("template_revision_id");
