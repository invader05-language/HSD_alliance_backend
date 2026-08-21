CREATE TYPE "MediaImportBatchStatus" AS ENUM ('DRY_RUN', 'RUNNING', 'COMPLETED', 'FAILED', 'ROLLED_BACK');
CREATE TYPE "MediaImportItemStatus" AS ENUM ('PENDING', 'UPLOADING', 'ATTACHED', 'CONTENT_CREATED', 'PUBLISHED', 'FAILED', 'ROLLED_BACK');

CREATE TABLE "media_import_batches" (
    "id" UUID NOT NULL,
    "batch_key" TEXT NOT NULL,
    "manifest_sha256" TEXT NOT NULL,
    "status" "MediaImportBatchStatus" NOT NULL DEFAULT 'DRY_RUN',
    "created_by_account_id" UUID NOT NULL,
    "item_count" INTEGER NOT NULL,
    "completed_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "rolled_back_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "media_import_batches_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "media_import_items" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "stable_key" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "directory" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "source_path" TEXT NOT NULL,
    "source_sha256" TEXT NOT NULL,
    "content_stable_key" TEXT,
    "content_id" UUID,
    "attachment_id" UUID,
    "status" "MediaImportItemStatus" NOT NULL DEFAULT 'PENDING',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "error_code" TEXT,
    "error_message" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "media_import_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "media_import_batches_batch_key_key" ON "media_import_batches"("batch_key");
CREATE UNIQUE INDEX "media_import_items_stable_key_key" ON "media_import_items"("stable_key");
CREATE INDEX "media_import_items_batch_id_status_idx" ON "media_import_items"("batch_id", "status");
CREATE INDEX "media_import_items_content_stable_key_idx" ON "media_import_items"("content_stable_key");
ALTER TABLE "media_import_items" ADD CONSTRAINT "media_import_items_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "media_import_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
