CREATE TYPE "ResourceKind" AS ENUM ('ARTICLE', 'PDF', 'DOCX', 'ARCHIVE', 'EXTERNAL');
CREATE TYPE "ResourceFormat" AS ENUM ('WEB', 'PDF', 'DOCX', 'ZIP', 'EXTERNAL');
CREATE TYPE "ResourceAccess" AS ENUM ('PUBLIC', 'MEMBER');
CREATE TYPE "ResourceAvailability" AS ENUM ('AVAILABLE', 'UNAVAILABLE');

CREATE TABLE "resources" (
  "id" UUID NOT NULL,
  "center_id" UUID NOT NULL,
  "slug" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "kind" "ResourceKind" NOT NULL,
  "format" "ResourceFormat" NOT NULL,
  "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 1,
  "working_version_id" UUID,
  "published_version_id" UUID,
  "created_by_account_id" UUID NOT NULL,
  "published_at" TIMESTAMPTZ(3),
  "offline_at" TIMESTAMPTZ(3),
  "offline_reason" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "resources_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "resource_versions" (
  "id" UUID NOT NULL,
  "resource_id" UUID NOT NULL,
  "revision_number" INTEGER NOT NULL,
  "version_label" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "access" "ResourceAccess" NOT NULL,
  "availability" "ResourceAvailability" NOT NULL,
  "public_snapshot" JSONB,
  "created_by_account_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "resource_versions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "resources_slug_key" ON "resources"("slug");
CREATE UNIQUE INDEX "resources_working_version_id_key" ON "resources"("working_version_id");
CREATE UNIQUE INDEX "resources_published_version_id_key" ON "resources"("published_version_id");
CREATE UNIQUE INDEX "resource_versions_resource_id_revision_number_key" ON "resource_versions"("resource_id", "revision_number");
CREATE UNIQUE INDEX "resource_versions_resource_id_version_label_key" ON "resource_versions"("resource_id", "version_label");
CREATE INDEX "resources_center_id_status_published_at_idx" ON "resources"("center_id", "status", "published_at");
CREATE INDEX "resource_versions_resource_id_created_at_idx" ON "resource_versions"("resource_id", "created_at");

ALTER TABLE "resources" ADD CONSTRAINT "resources_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "resources" ADD CONSTRAINT "resources_created_by_account_id_fkey" FOREIGN KEY ("created_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "resources" ADD CONSTRAINT "resources_working_version_id_fkey" FOREIGN KEY ("working_version_id") REFERENCES "resource_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "resources" ADD CONSTRAINT "resources_published_version_id_fkey" FOREIGN KEY ("published_version_id") REFERENCES "resource_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "resource_versions" ADD CONSTRAINT "resource_versions_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
