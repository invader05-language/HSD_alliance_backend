CREATE TABLE "help_documents" (
  "id" UUID NOT NULL,
  "slug" TEXT NOT NULL,
  "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 1,
  "working_revision_id" UUID,
  "published_revision_id" UUID,
  "created_by_account_id" UUID NOT NULL,
  "published_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "help_documents_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "help_revisions" (
  "id" UUID NOT NULL,
  "document_id" UUID NOT NULL,
  "revision_number" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "created_by_account_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "help_revisions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "help_documents_slug_key" ON "help_documents"("slug");
CREATE UNIQUE INDEX "help_documents_working_revision_id_key" ON "help_documents"("working_revision_id");
CREATE UNIQUE INDEX "help_documents_published_revision_id_key" ON "help_documents"("published_revision_id");
CREATE INDEX "help_documents_status_published_at_idx" ON "help_documents"("status", "published_at");
CREATE UNIQUE INDEX "help_revisions_document_id_revision_number_key" ON "help_revisions"("document_id", "revision_number");
CREATE INDEX "help_revisions_document_id_created_at_idx" ON "help_revisions"("document_id", "created_at");
ALTER TABLE "help_revisions" ADD CONSTRAINT "help_revisions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "help_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "help_documents" ADD CONSTRAINT "help_documents_working_revision_id_fkey" FOREIGN KEY ("working_revision_id") REFERENCES "help_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "help_documents" ADD CONSTRAINT "help_documents_published_revision_id_fkey" FOREIGN KEY ("published_revision_id") REFERENCES "help_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "help_documents" ADD CONSTRAINT "help_documents_created_by_account_id_fkey" FOREIGN KEY ("created_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "help_revisions" ADD CONSTRAINT "help_revisions_created_by_account_id_fkey" FOREIGN KEY ("created_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
