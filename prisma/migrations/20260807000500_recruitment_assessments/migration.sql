CREATE TYPE "RecruitmentAssessmentStatus" AS ENUM ('ASSESSING', 'READY_TO_PUBLISH', 'PUBLISHED');
CREATE TYPE "RecruitmentRoundOutcome" AS ENUM ('PASSED', 'FAILED');
CREATE TYPE "RecruitmentFinalDecision" AS ENUM ('ADMITTED', 'NOT_ADMITTED');
CREATE TYPE "RecruitmentAdmissionSource" AS ENUM ('FIRST_CHOICE', 'ADJUSTMENT');

CREATE TABLE "recruitment_assessment_batches" (
  "batch_id" UUID NOT NULL,
  "current_round" INTEGER NOT NULL DEFAULT 1,
  "status" "RecruitmentAssessmentStatus" NOT NULL DEFAULT 'ASSESSING',
  "version" INTEGER NOT NULL DEFAULT 1,
  "published_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "recruitment_assessment_batches_pkey" PRIMARY KEY ("batch_id"),
  CONSTRAINT "recruitment_assessment_batches_round_check" CHECK ("current_round" BETWEEN 1 AND 3)
);

CREATE TABLE "recruitment_round_results" (
  "id" UUID NOT NULL,
  "batch_id" UUID NOT NULL,
  "application_id" UUID NOT NULL,
  "round" INTEGER NOT NULL,
  "outcome" "RecruitmentRoundOutcome" NOT NULL,
  "internal_note" TEXT,
  "entered_by_account_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recruitment_round_results_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recruitment_round_results_round_check" CHECK ("round" BETWEEN 1 AND 3)
);

CREATE TABLE "recruitment_adjustment_proposals" (
  "id" UUID NOT NULL,
  "batch_id" UUID NOT NULL,
  "application_id" UUID NOT NULL,
  "target_center_id" UUID NOT NULL,
  "suggested_by_account_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recruitment_adjustment_proposals_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "recruitment_adjustment_decisions" (
  "id" UUID NOT NULL,
  "batch_id" UUID NOT NULL,
  "application_id" UUID NOT NULL,
  "decision" "RecruitmentFinalDecision" NOT NULL,
  "target_center_id" UUID,
  "decided_by_account_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recruitment_adjustment_decisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recruitment_adjustment_decisions_target_check" CHECK (
    ("decision" = 'ADMITTED' AND "target_center_id" IS NOT NULL)
    OR ("decision" = 'NOT_ADMITTED' AND "target_center_id" IS NULL)
  )
);

CREATE TABLE "recruitment_final_results" (
  "id" UUID NOT NULL,
  "batch_id" UUID NOT NULL,
  "application_id" UUID NOT NULL,
  "person_id" UUID NOT NULL,
  "decision" "RecruitmentFinalDecision" NOT NULL,
  "final_center_id" UUID,
  "admission_source" "RecruitmentAdmissionSource",
  "published_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recruitment_final_results_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recruitment_final_results_admission_check" CHECK (
    ("decision" = 'ADMITTED' AND "final_center_id" IS NOT NULL AND "admission_source" IS NOT NULL)
    OR ("decision" = 'NOT_ADMITTED' AND "final_center_id" IS NULL AND "admission_source" IS NULL)
  )
);

CREATE UNIQUE INDEX "recruitment_round_results_application_id_round_key" ON "recruitment_round_results"("application_id", "round");
CREATE INDEX "recruitment_round_results_batch_id_round_idx" ON "recruitment_round_results"("batch_id", "round");
CREATE UNIQUE INDEX "recruitment_adjustment_proposals_application_id_key" ON "recruitment_adjustment_proposals"("application_id");
CREATE INDEX "recruitment_adjustment_proposals_batch_id_idx" ON "recruitment_adjustment_proposals"("batch_id");
CREATE UNIQUE INDEX "recruitment_adjustment_decisions_application_id_key" ON "recruitment_adjustment_decisions"("application_id");
CREATE INDEX "recruitment_adjustment_decisions_batch_id_idx" ON "recruitment_adjustment_decisions"("batch_id");
CREATE UNIQUE INDEX "recruitment_final_results_application_id_key" ON "recruitment_final_results"("application_id");
CREATE INDEX "recruitment_final_results_batch_id_published_at_idx" ON "recruitment_final_results"("batch_id", "published_at");
CREATE INDEX "recruitment_final_results_person_id_published_at_idx" ON "recruitment_final_results"("person_id", "published_at");

ALTER TABLE "recruitment_assessment_batches" ADD CONSTRAINT "recruitment_assessment_batches_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "recruitment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recruitment_round_results" ADD CONSTRAINT "recruitment_round_results_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "recruitment_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recruitment_adjustment_proposals" ADD CONSTRAINT "recruitment_adjustment_proposals_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "recruitment_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recruitment_adjustment_proposals" ADD CONSTRAINT "recruitment_adjustment_proposals_target_center_id_fkey" FOREIGN KEY ("target_center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recruitment_adjustment_decisions" ADD CONSTRAINT "recruitment_adjustment_decisions_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "recruitment_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recruitment_adjustment_decisions" ADD CONSTRAINT "recruitment_adjustment_decisions_target_center_id_fkey" FOREIGN KEY ("target_center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recruitment_final_results" ADD CONSTRAINT "recruitment_final_results_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "recruitment_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recruitment_final_results" ADD CONSTRAINT "recruitment_final_results_final_center_id_fkey" FOREIGN KEY ("final_center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
