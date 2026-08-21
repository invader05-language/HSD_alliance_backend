CREATE TYPE "HonorStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE "honors" (
  "id" UUID NOT NULL,
  "public_id" TEXT NOT NULL,
  "person_id" UUID NOT NULL,
  "center_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "awarded_at" DATE NOT NULL,
  "proof_reference" TEXT NOT NULL,
  "public_consent" BOOLEAN NOT NULL DEFAULT false,
  "status" "HonorStatus" NOT NULL DEFAULT 'PENDING',
  "version" INTEGER NOT NULL DEFAULT 1,
  "reviewed_by_account_id" UUID,
  "reviewed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "honors_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "honors_public_id_key" ON "honors"("public_id");
CREATE INDEX "honors_person_id_status_public_consent_awarded_at_idx" ON "honors"("person_id", "status", "public_consent", "awarded_at");
CREATE INDEX "honors_center_id_status_created_at_idx" ON "honors"("center_id", "status", "created_at");
ALTER TABLE "honors" ADD CONSTRAINT "honors_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "honors" ADD CONSTRAINT "honors_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "honors" ADD CONSTRAINT "honors_reviewed_by_account_id_fkey" FOREIGN KEY ("reviewed_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
