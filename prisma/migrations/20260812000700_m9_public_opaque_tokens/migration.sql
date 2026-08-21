CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE "public_member_projections"
  ADD COLUMN "public_token" TEXT;

UPDATE "public_member_projections"
SET "public_token" = encode(gen_random_bytes(16), 'hex')
WHERE "public_token" IS NULL;

ALTER TABLE "public_member_projections"
  ALTER COLUMN "public_token" SET DEFAULT encode(gen_random_bytes(16), 'hex'),
  ALTER COLUMN "public_token" SET NOT NULL;

ALTER TABLE "public_member_projections"
  ADD CONSTRAINT "public_member_projections_public_token_format_check"
  CHECK ("public_token" ~ '^[0-9a-f]{32}$');

CREATE UNIQUE INDEX "public_member_projections_public_token_key"
  ON "public_member_projections"("public_token");

ALTER TABLE "recruitment_batches"
  ADD COLUMN "public_token" TEXT;

UPDATE "recruitment_batches"
SET "public_token" = encode(gen_random_bytes(16), 'hex')
WHERE "public_token" IS NULL;

ALTER TABLE "recruitment_batches"
  ALTER COLUMN "public_token" SET DEFAULT encode(gen_random_bytes(16), 'hex'),
  ALTER COLUMN "public_token" SET NOT NULL;

ALTER TABLE "recruitment_batches"
  ADD CONSTRAINT "recruitment_batches_public_token_format_check"
  CHECK ("public_token" ~ '^[0-9a-f]{32}$');

CREATE UNIQUE INDEX "recruitment_batches_public_token_key"
  ON "recruitment_batches"("public_token");
