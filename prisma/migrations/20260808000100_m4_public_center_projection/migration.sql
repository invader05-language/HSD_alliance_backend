ALTER TABLE "public_member_projections"
ADD COLUMN "public_id" UUID NOT NULL DEFAULT gen_random_uuid();

CREATE UNIQUE INDEX "public_member_projections_public_id_key"
ON "public_member_projections"("public_id");
