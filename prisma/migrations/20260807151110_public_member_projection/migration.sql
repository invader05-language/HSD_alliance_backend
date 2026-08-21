-- CreateTable
CREATE TABLE "public_member_projections" (
    "id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "recruitment_final_result_id" UUID,
    "center_id" UUID NOT NULL,
    "published_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "public_member_projections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "public_member_projections_person_id_key" ON "public_member_projections"("person_id");

-- CreateIndex
CREATE UNIQUE INDEX "public_member_projections_membership_id_key" ON "public_member_projections"("membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "public_member_projections_recruitment_final_result_id_key" ON "public_member_projections"("recruitment_final_result_id");

-- CreateIndex
CREATE INDEX "public_member_projections_center_id_published_at_idx" ON "public_member_projections"("center_id", "published_at");

-- AddForeignKey
ALTER TABLE "public_member_projections" ADD CONSTRAINT "public_member_projections_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public_member_projections" ADD CONSTRAINT "public_member_projections_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "center_memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public_member_projections" ADD CONSTRAINT "public_member_projections_recruitment_final_result_id_fkey" FOREIGN KEY ("recruitment_final_result_id") REFERENCES "recruitment_final_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public_member_projections" ADD CONSTRAINT "public_member_projections_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Existing current formal members remain eligible to opt into the public directory.
-- This migration deliberately does not set public_profile_enabled: profile consent stays self-only.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

INSERT INTO "public_member_projections" (
    "id",
    "person_id",
    "membership_id",
    "center_id",
    "published_at"
)
SELECT
    gen_random_uuid(),
    membership."person_id",
    membership."id",
    membership."center_id",
    membership."joined_at"
FROM "center_memberships" AS membership
INNER JOIN "people" AS person ON person."id" = membership."person_id"
WHERE person."status" = 'FORMAL_MEMBER'
  AND membership."ended_at" IS NULL
ON CONFLICT ("person_id") DO NOTHING;
