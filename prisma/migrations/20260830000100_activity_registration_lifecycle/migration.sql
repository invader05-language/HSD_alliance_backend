ALTER TABLE "activities"
  ADD COLUMN "registration_override" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "activity_revisions"
  ALTER COLUMN "registration_end_at" DROP NOT NULL;
