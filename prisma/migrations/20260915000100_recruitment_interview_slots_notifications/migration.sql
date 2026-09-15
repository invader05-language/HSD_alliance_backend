-- Recruitment interview scheduling and durable in-site notifications.
-- All timestamps are stored as timestamptz; API validation uses Asia/Shanghai.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE "RecruitmentInterviewSlotStatus" AS ENUM ('ACTIVE', 'RETIRED');

CREATE TYPE "RecruitmentInterviewSelectionStatus" AS ENUM ('CONFIRMED', 'RESELECTION_REQUIRED', 'RELEASED');

CREATE TABLE "recruitment_interview_slots" (
    "id" UUID NOT NULL,
    "public_token" TEXT NOT NULL DEFAULT encode(gen_random_bytes(16), 'hex'),
    "batch_id" UUID NOT NULL,
    "start_at" TIMESTAMPTZ(3) NOT NULL,
    "end_at" TIMESTAMPTZ(3) NOT NULL,
    "capacity" INTEGER,
    "status" "RecruitmentInterviewSlotStatus" NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "replacement_slot_id" UUID,
    "retired_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recruitment_interview_slots_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "recruitment_interview_slots_public_token_key" ON "recruitment_interview_slots"("public_token");
CREATE INDEX "recruitment_interview_slots_batch_id_status_start_at_idx" ON "recruitment_interview_slots"("batch_id", "status", "start_at");
ALTER TABLE "recruitment_interview_slots" ADD CONSTRAINT "recruitment_interview_slots_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "recruitment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recruitment_interview_slots" ADD CONSTRAINT "recruitment_interview_slots_replacement_slot_id_fkey" FOREIGN KEY ("replacement_slot_id") REFERENCES "recruitment_interview_slots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "recruitment_interview_selections" (
    "application_id" UUID NOT NULL,
    "slot_id" UUID NOT NULL,
    "status" "RecruitmentInterviewSelectionStatus" NOT NULL DEFAULT 'CONFIRMED',
    "slot_version_at_selection" INTEGER NOT NULL,
    "start_at_snapshot" TIMESTAMPTZ(3) NOT NULL,
    "end_at_snapshot" TIMESTAMPTZ(3) NOT NULL,
    "timezone_snapshot" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "selected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invalidated_at" TIMESTAMPTZ(3),
    "invalidation_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "recruitment_interview_selections_pkey" PRIMARY KEY ("application_id")
);

CREATE INDEX "recruitment_interview_selections_slot_id_status_idx" ON "recruitment_interview_selections"("slot_id", "status");
ALTER TABLE "recruitment_interview_selections" ADD CONSTRAINT "recruitment_interview_selections_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "recruitment_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "recruitment_interview_selections" ADD CONSTRAINT "recruitment_interview_selections_slot_id_fkey" FOREIGN KEY ("slot_id") REFERENCES "recruitment_interview_slots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "member_notifications" (
    "id" UUID NOT NULL,
    "recipient_account_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "action_path" TEXT,
    "metadata" JSONB,
    "dedupe_key" TEXT NOT NULL,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_notifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "member_notifications_dedupe_key_key" ON "member_notifications"("dedupe_key");
CREATE INDEX "member_notifications_recipient_account_id_read_at_created_at_idx" ON "member_notifications"("recipient_account_id", "read_at", "created_at");
ALTER TABLE "member_notifications" ADD CONSTRAINT "member_notifications_recipient_account_id_fkey" FOREIGN KEY ("recipient_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
