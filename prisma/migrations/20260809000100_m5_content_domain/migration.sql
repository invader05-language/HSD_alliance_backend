CREATE TYPE "ContentKind" AS ENUM ('FLASH', 'ARTICLE', 'NOTICE');
CREATE TYPE "ContentStatus" AS ENUM ('DRAFT', 'REVIEW', 'PENDING_PUBLICATION', 'PUBLISHED', 'OFFLINE');

CREATE TABLE "content_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "slug" TEXT NOT NULL,
  "kind" "ContentKind" NOT NULL,
  "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 1,
  "working_revision_id" UUID,
  "published_revision_id" UUID,
  "created_by_account_id" UUID NOT NULL,
  "review_submitted_at" TIMESTAMPTZ(3),
  "review_submitted_by_id" UUID,
  "rejection_reason" TEXT,
  "approved_at" TIMESTAMPTZ(3),
  "approved_by_account_id" UUID,
  "published_at" TIMESTAMPTZ(3),
  "published_by_account_id" UUID,
  "offline_at" TIMESTAMPTZ(3),
  "offline_by_account_id" UUID,
  "offline_reason" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_documents_version_check" CHECK ("version" > 0)
);

CREATE TABLE "content_revisions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "document_id" UUID NOT NULL,
  "revision_number" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "summary" TEXT,
  "tag" TEXT,
  "internal_target" TEXT,
  "expires_at" TIMESTAMPTZ(3),
  "blocks" JSONB NOT NULL,
  "internal_note" TEXT,
  "reserved" JSONB,
  "created_by_account_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_revisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_revisions_number_check" CHECK ("revision_number" > 0),
  CONSTRAINT "content_revisions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "content_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "content_documents_public_id_key" ON "content_documents"("public_id");
CREATE UNIQUE INDEX "content_documents_slug_key" ON "content_documents"("slug");
CREATE UNIQUE INDEX "content_documents_working_revision_id_key" ON "content_documents"("working_revision_id");
CREATE UNIQUE INDEX "content_documents_published_revision_id_key" ON "content_documents"("published_revision_id");
CREATE INDEX "content_documents_status_kind_published_at_idx" ON "content_documents"("status", "kind", "published_at");
CREATE UNIQUE INDEX "content_revisions_document_id_revision_number_key" ON "content_revisions"("document_id", "revision_number");
CREATE INDEX "content_revisions_document_id_created_at_idx" ON "content_revisions"("document_id", "created_at");

ALTER TABLE "content_documents" ADD CONSTRAINT "content_documents_working_revision_id_fkey"
  FOREIGN KEY ("working_revision_id") REFERENCES "content_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "content_documents" ADD CONSTRAINT "content_documents_published_revision_id_fkey"
  FOREIGN KEY ("published_revision_id") REFERENCES "content_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
