-- CreateEnum
CREATE TYPE "RecruitmentBatchLifecycleStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "RecruitmentBatchManualOverride" AS ENUM ('NONE', 'FORCE_OPEN', 'PAUSED', 'FORCE_CLOSED');

-- CreateEnum
CREATE TYPE "RecruitmentApplicationStatus" AS ENUM ('SUBMITTED', 'WITHDRAWN', 'PROCESSING', 'COMPLETED');

-- CreateEnum
CREATE TYPE "RecruitmentPreferenceRank" AS ENUM ('FIRST', 'SECOND', 'THIRD');

-- CreateEnum
CREATE TYPE "BaizeDirection" AS ENUM ('HARMONYOS_DEVELOPMENT', 'BACKEND_ARCHITECTURE', 'AIGC_LARGE_MODEL', 'UI_UX_DESIGN', 'EMBEDDED_DEVELOPMENT');

-- CreateTable
CREATE TABLE "recruitment_batches" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "start_at" TIMESTAMPTZ(3) NOT NULL,
    "end_at" TIMESTAMPTZ(3) NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "lifecycle_status" "RecruitmentBatchLifecycleStatus" NOT NULL DEFAULT 'DRAFT',
    "manual_override" "RecruitmentBatchManualOverride" NOT NULL DEFAULT 'NONE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "published_at" TIMESTAMPTZ(3),
    "actual_opened_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recruitment_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recruitment_applications" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "contact" TEXT NOT NULL,
    "baize_direction" "BaizeDirection",
    "accepts_adjustment" BOOLEAN NOT NULL,
    "status" "RecruitmentApplicationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "batch_name_snapshot" TEXT NOT NULL,
    "batch_version_at_submission" INTEGER NOT NULL,
    "applicant_profile_snapshot" JSONB NOT NULL,
    "center_configuration_snapshot" JSONB NOT NULL,
    "submitted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawn_at" TIMESTAMPTZ(3),
    "processing_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recruitment_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recruitment_batch_open_centers" (
    "batch_id" UUID NOT NULL,
    "center_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recruitment_batch_open_centers_pkey" PRIMARY KEY ("batch_id", "center_id")
);

-- CreateTable
CREATE TABLE "recruitment_batch_responsible_accounts" (
    "batch_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recruitment_batch_responsible_accounts_pkey" PRIMARY KEY ("batch_id", "account_id")
);

-- CreateTable
CREATE TABLE "recruitment_application_preferences" (
    "id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "rank" "RecruitmentPreferenceRank" NOT NULL,
    "center_id" UUID NOT NULL,
    "center_snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recruitment_application_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recruitment_batches_lifecycle_status_start_at_end_at_idx" ON "recruitment_batches"("lifecycle_status", "start_at", "end_at");

-- CreateIndex
CREATE UNIQUE INDEX "recruitment_applications_batch_id_person_id_key" ON "recruitment_applications"("batch_id", "person_id");

-- CreateIndex
CREATE INDEX "recruitment_applications_batch_id_status_idx" ON "recruitment_applications"("batch_id", "status");

-- CreateIndex
CREATE INDEX "recruitment_applications_person_id_submitted_at_idx" ON "recruitment_applications"("person_id", "submitted_at");

-- CreateIndex
CREATE INDEX "recruitment_batch_open_centers_center_id_idx" ON "recruitment_batch_open_centers"("center_id");

-- CreateIndex
CREATE INDEX "recruitment_batch_responsible_accounts_account_id_idx" ON "recruitment_batch_responsible_accounts"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "recruitment_application_preferences_application_id_rank_key" ON "recruitment_application_preferences"("application_id", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "recruitment_application_preferences_application_id_center_i_key" ON "recruitment_application_preferences"("application_id", "center_id");

-- CreateIndex
CREATE INDEX "recruitment_application_preferences_center_application_idx" ON "recruitment_application_preferences"("center_id", "application_id");

-- AddForeignKey
ALTER TABLE "recruitment_applications" ADD CONSTRAINT "recruitment_applications_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "recruitment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_applications" ADD CONSTRAINT "recruitment_applications_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_batch_open_centers" ADD CONSTRAINT "recruitment_batch_open_centers_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "recruitment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_batch_open_centers" ADD CONSTRAINT "recruitment_batch_open_centers_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_batch_responsible_accounts" ADD CONSTRAINT "recruitment_batch_responsible_accounts_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "recruitment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_batch_responsible_accounts" ADD CONSTRAINT "recruitment_batch_responsible_accounts_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_application_preferences" ADD CONSTRAINT "recruitment_application_preferences_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "recruitment_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_application_preferences" ADD CONSTRAINT "recruitment_application_preferences_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE recruitment_batches
  ADD CONSTRAINT recruitment_batches_valid_window
  CHECK (end_at > start_at);
ALTER TABLE recruitment_batches
  ADD CONSTRAINT recruitment_batches_published_windows_do_not_overlap
  EXCLUDE USING gist (
    tstzrange(start_at, end_at, '[)') WITH &&
  ) WHERE (lifecycle_status = 'PUBLISHED');
