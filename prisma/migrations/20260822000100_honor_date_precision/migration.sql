-- Preserve the required awarded date while recording the source precision used
-- for historical imports. The date remains a valid internal sort anchor.
CREATE TYPE "HonorDatePrecision" AS ENUM ('DAY', 'MONTH', 'YEAR', 'UNKNOWN');

ALTER TABLE "honors"
ADD COLUMN "awarded_date_precision" "HonorDatePrecision" NOT NULL DEFAULT 'DAY';

CREATE INDEX "honors_person_id_status_public_consent_awarded_date_precision_idx"
  ON "honors"("person_id", "status", "public_consent", "awarded_date_precision");
