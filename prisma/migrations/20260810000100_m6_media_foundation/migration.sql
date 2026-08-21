CREATE TYPE "UploadStatus" AS ENUM ('UPLOADING', 'PROCESSING', 'READY', 'FAILED', 'EXPIRED');
CREATE TYPE "MediaKind" AS ENUM ('IMAGE', 'VIDEO');
CREATE TYPE "MediaAssetStatus" AS ENUM ('PROCESSING', 'READY', 'FAILED', 'REVIEW_PENDING');
CREATE TYPE "MediaAttachmentStatus" AS ENUM ('READY', 'FAILED');
CREATE TYPE "MediaOwnerType" AS ENUM ('CONTENT', 'PORTAL_HOME', 'PORTAL_JOIN', 'PROJECT', 'ACTIVITY', 'GALLERY', 'RESOURCE');
CREATE TYPE "MediaRole" AS ENUM ('COVER', 'DETAIL', 'VISUAL');
CREATE TYPE "MediaAspect" AS ENUM ('LANDSCAPE', 'PORTRAIT', 'WIDE');

ALTER TABLE "content_revisions" ADD COLUMN "published_blocks" JSONB;
ALTER TABLE "portal_configuration_revisions" ADD COLUMN "visuals" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "portal_configuration_revisions" ADD COLUMN "published_visuals" JSONB;

CREATE TABLE "uploads" (
  "id" UUID NOT NULL,
  "center_id" UUID NOT NULL,
  "created_by_account_id" UUID NOT NULL,
  "file_name" TEXT NOT NULL,
  "declared_mime_type" TEXT NOT NULL,
  "declared_byte_size" INTEGER NOT NULL,
  "checksum_sha256" TEXT NOT NULL,
  "kind" "MediaKind" NOT NULL,
  "status" "UploadStatus" NOT NULL DEFAULT 'UPLOADING',
  "version" INTEGER NOT NULL DEFAULT 1,
  "object_key" TEXT NOT NULL,
  "storage_upload_id" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "failure_code" TEXT,
  "completed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "uploads_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "media_assets" (
  "id" UUID NOT NULL,
  "public_token" TEXT NOT NULL,
  "upload_id" UUID NOT NULL,
  "center_id" UUID NOT NULL,
  "kind" "MediaKind" NOT NULL,
  "mime_type" TEXT NOT NULL,
  "byte_size" INTEGER NOT NULL,
  "checksum_sha256" TEXT NOT NULL,
  "object_key" TEXT NOT NULL,
  "safe_object_key" TEXT NOT NULL,
  "thumbnail_object_key" TEXT,
  "status" "MediaAssetStatus" NOT NULL DEFAULT 'PROCESSING',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "media_attachments" (
  "id" UUID NOT NULL,
  "upload_id" UUID NOT NULL,
  "asset_id" UUID NOT NULL,
  "center_id" UUID NOT NULL,
  "owner_type" "MediaOwnerType" NOT NULL,
  "owner_id" TEXT NOT NULL,
  "role" "MediaRole" NOT NULL,
  "kind" "MediaKind" NOT NULL,
  "title" TEXT NOT NULL,
  "caption" TEXT NOT NULL,
  "alt" TEXT NOT NULL,
  "aspect" "MediaAspect" NOT NULL,
  "sort_order" INTEGER NOT NULL,
  "status" "MediaAttachmentStatus" NOT NULL DEFAULT 'READY',
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "media_attachments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uploads_object_key_key" ON "uploads"("object_key");
CREATE UNIQUE INDEX "uploads_storage_upload_id_key" ON "uploads"("storage_upload_id");
CREATE INDEX "uploads_center_id_status_created_at_idx" ON "uploads"("center_id", "status", "created_at");
CREATE INDEX "uploads_created_by_account_id_status_created_at_idx" ON "uploads"("created_by_account_id", "status", "created_at");
CREATE UNIQUE INDEX "media_assets_public_token_key" ON "media_assets"("public_token");
CREATE UNIQUE INDEX "media_assets_upload_id_key" ON "media_assets"("upload_id");
CREATE UNIQUE INDEX "media_assets_object_key_key" ON "media_assets"("object_key");
CREATE UNIQUE INDEX "media_assets_safe_object_key_key" ON "media_assets"("safe_object_key");
CREATE UNIQUE INDEX "media_assets_thumbnail_object_key_key" ON "media_assets"("thumbnail_object_key");
CREATE INDEX "media_assets_center_id_status_created_at_idx" ON "media_assets"("center_id", "status", "created_at");
CREATE UNIQUE INDEX "media_attachments_upload_id_key" ON "media_attachments"("upload_id");
CREATE UNIQUE INDEX "media_attachments_asset_id_key" ON "media_attachments"("asset_id");
CREATE UNIQUE INDEX "media_attachments_owner_type_owner_id_role_sort_order_key" ON "media_attachments"("owner_type", "owner_id", "role", "sort_order");
CREATE INDEX "media_attachments_center_id_owner_type_owner_id_idx" ON "media_attachments"("center_id", "owner_type", "owner_id");

ALTER TABLE "uploads" ADD CONSTRAINT "uploads_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_created_by_account_id_fkey" FOREIGN KEY ("created_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_upload_id_fkey" FOREIGN KEY ("upload_id") REFERENCES "uploads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "media_attachments" ADD CONSTRAINT "media_attachments_upload_id_fkey" FOREIGN KEY ("upload_id") REFERENCES "uploads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "media_attachments" ADD CONSTRAINT "media_attachments_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "media_attachments" ADD CONSTRAINT "media_attachments_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
