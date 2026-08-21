CREATE TYPE "PublicationStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'OFFLINE');
CREATE TYPE "ActivityRegistrationStatus" AS ENUM ('REGISTERED', 'ACCEPTED', 'REJECTED', 'CANCELLED');

CREATE TABLE "projects" (
  "id" UUID NOT NULL, "center_id" UUID NOT NULL, "slug" TEXT NOT NULL,
  "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT', "version" INTEGER NOT NULL DEFAULT 1,
  "working_revision_id" UUID, "published_revision_id" UUID, "created_by_account_id" UUID NOT NULL,
  "published_at" TIMESTAMPTZ(3), "offline_at" TIMESTAMPTZ(3), "offline_reason" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "project_revisions" (
  "id" UUID NOT NULL, "project_id" UUID NOT NULL, "revision_number" INTEGER NOT NULL,
  "title" TEXT NOT NULL, "category" TEXT NOT NULL, "year" TEXT NOT NULL, "description" TEXT NOT NULL,
  "achievement" TEXT NOT NULL, "project_stage" TEXT NOT NULL, "challenge" TEXT NOT NULL, "solution" TEXT NOT NULL,
  "technologies" JSONB NOT NULL, "member_count" INTEGER NOT NULL, "cover_attachment_id" UUID,
  "detail_attachment_ids" JSONB NOT NULL DEFAULT '[]', "public_snapshot" JSONB,
  "created_by_account_id" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_revisions_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "project_published_media_references" (
  "revision_id" UUID NOT NULL, "asset_id" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_published_media_references_pkey" PRIMARY KEY ("revision_id", "asset_id")
);
CREATE TABLE "activities" (
  "id" UUID NOT NULL, "center_id" UUID NOT NULL, "slug" TEXT NOT NULL,
  "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT', "version" INTEGER NOT NULL DEFAULT 1,
  "registration_open" BOOLEAN NOT NULL DEFAULT false, "working_revision_id" UUID, "published_revision_id" UUID,
  "created_by_account_id" UUID NOT NULL, "published_at" TIMESTAMPTZ(3), "offline_at" TIMESTAMPTZ(3), "offline_reason" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "activities_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "activity_revisions" (
  "id" UUID NOT NULL, "activity_id" UUID NOT NULL, "revision_number" INTEGER NOT NULL,
  "title" TEXT NOT NULL, "type" TEXT NOT NULL, "date" TEXT NOT NULL, "time" TEXT NOT NULL,
  "location" TEXT NOT NULL, "summary" TEXT NOT NULL, "content" TEXT NOT NULL, "agenda" JSONB NOT NULL,
  "registration_end_at" TIMESTAMPTZ(3) NOT NULL, "cover_attachment_id" UUID,
  "detail_attachment_ids" JSONB NOT NULL DEFAULT '[]', "public_snapshot" JSONB,
  "created_by_account_id" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "activity_revisions_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "activity_published_media_references" (
  "revision_id" UUID NOT NULL, "asset_id" UUID NOT NULL, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "activity_published_media_references_pkey" PRIMARY KEY ("revision_id", "asset_id")
);
CREATE TABLE "activity_registrations" (
  "id" UUID NOT NULL, "activity_id" UUID NOT NULL, "account_id" UUID NOT NULL,
  "status" "ActivityRegistrationStatus" NOT NULL DEFAULT 'REGISTERED', "version" INTEGER NOT NULL DEFAULT 1,
  "decision_reason" TEXT, "decided_by_account_id" UUID, "decided_at" TIMESTAMPTZ(3), "cancelled_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "activity_registrations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "projects_slug_key" ON "projects"("slug");
CREATE UNIQUE INDEX "projects_working_revision_id_key" ON "projects"("working_revision_id");
CREATE UNIQUE INDEX "projects_published_revision_id_key" ON "projects"("published_revision_id");
CREATE INDEX "projects_center_id_status_published_at_idx" ON "projects"("center_id", "status", "published_at");
CREATE UNIQUE INDEX "project_revisions_project_id_revision_number_key" ON "project_revisions"("project_id", "revision_number");
CREATE INDEX "project_revisions_project_id_created_at_idx" ON "project_revisions"("project_id", "created_at");
CREATE INDEX "project_published_media_references_asset_id_idx" ON "project_published_media_references"("asset_id");
CREATE UNIQUE INDEX "activities_slug_key" ON "activities"("slug");
CREATE UNIQUE INDEX "activities_working_revision_id_key" ON "activities"("working_revision_id");
CREATE UNIQUE INDEX "activities_published_revision_id_key" ON "activities"("published_revision_id");
CREATE INDEX "activities_center_id_status_published_at_idx" ON "activities"("center_id", "status", "published_at");
CREATE UNIQUE INDEX "activity_revisions_activity_id_revision_number_key" ON "activity_revisions"("activity_id", "revision_number");
CREATE INDEX "activity_revisions_activity_id_created_at_idx" ON "activity_revisions"("activity_id", "created_at");
CREATE INDEX "activity_published_media_references_asset_id_idx" ON "activity_published_media_references"("asset_id");
CREATE UNIQUE INDEX "activity_registrations_activity_id_account_id_key" ON "activity_registrations"("activity_id", "account_id");
CREATE INDEX "activity_registrations_activity_id_status_created_at_idx" ON "activity_registrations"("activity_id", "status", "created_at");
CREATE INDEX "activity_registrations_account_id_created_at_idx" ON "activity_registrations"("account_id", "created_at");

ALTER TABLE "projects" ADD CONSTRAINT "projects_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_account_id_fkey" FOREIGN KEY ("created_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "project_revisions" ADD CONSTRAINT "project_revisions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "projects" ADD CONSTRAINT "projects_working_revision_id_fkey" FOREIGN KEY ("working_revision_id") REFERENCES "project_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "projects" ADD CONSTRAINT "projects_published_revision_id_fkey" FOREIGN KEY ("published_revision_id") REFERENCES "project_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "project_published_media_references" ADD CONSTRAINT "project_published_media_references_revision_id_fkey" FOREIGN KEY ("revision_id") REFERENCES "project_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "project_published_media_references" ADD CONSTRAINT "project_published_media_references_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activities" ADD CONSTRAINT "activities_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activities" ADD CONSTRAINT "activities_created_by_account_id_fkey" FOREIGN KEY ("created_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activity_revisions" ADD CONSTRAINT "activity_revisions_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activities" ADD CONSTRAINT "activities_working_revision_id_fkey" FOREIGN KEY ("working_revision_id") REFERENCES "activity_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activities" ADD CONSTRAINT "activities_published_revision_id_fkey" FOREIGN KEY ("published_revision_id") REFERENCES "activity_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activity_published_media_references" ADD CONSTRAINT "activity_published_media_references_revision_id_fkey" FOREIGN KEY ("revision_id") REFERENCES "activity_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activity_published_media_references" ADD CONSTRAINT "activity_published_media_references_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activity_registrations" ADD CONSTRAINT "activity_registrations_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activity_registrations" ADD CONSTRAINT "activity_registrations_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
