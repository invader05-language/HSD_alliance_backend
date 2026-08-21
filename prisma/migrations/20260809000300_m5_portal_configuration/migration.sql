CREATE TYPE "PortalConfigurationSlot" AS ENUM ('FLASH', 'NEWS');

CREATE TABLE "portal_configuration_documents" (
  "key" TEXT NOT NULL DEFAULT 'global',
  "version" INTEGER NOT NULL DEFAULT 1,
  "working_revision_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "portal_configuration_documents_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "portal_configuration_documents_global_key_check" CHECK ("key" = 'global'),
  CONSTRAINT "portal_configuration_documents_version_check" CHECK ("version" > 0)
);

CREATE TABLE "portal_configuration_revisions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "document_id" TEXT NOT NULL,
  "revision_number" INTEGER NOT NULL,
  "created_by_account_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "portal_configuration_revisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "portal_configuration_revisions_number_check" CHECK ("revision_number" > 0),
  CONSTRAINT "portal_configuration_revisions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "portal_configuration_documents"("key") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "portal_configuration_entries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "revision_id" UUID NOT NULL,
  "slot" "PortalConfigurationSlot" NOT NULL,
  "position" INTEGER NOT NULL,
  "content_document_id" UUID NOT NULL,
  CONSTRAINT "portal_configuration_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "portal_configuration_entries_position_check" CHECK (
    ("slot" = 'FLASH' AND "position" = 1) OR
    ("slot" = 'NEWS' AND "position" BETWEEN 1 AND 3)
  ),
  CONSTRAINT "portal_configuration_entries_revision_id_fkey" FOREIGN KEY ("revision_id") REFERENCES "portal_configuration_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "portal_configuration_entries_content_document_id_fkey" FOREIGN KEY ("content_document_id") REFERENCES "content_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "portal_publications" (
  "key" TEXT NOT NULL DEFAULT 'global',
  "revision_id" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "published_by_account_id" UUID NOT NULL,
  "published_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "portal_publications_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "portal_publications_global_key_check" CHECK ("key" = 'global'),
  CONSTRAINT "portal_publications_version_check" CHECK ("version" > 0),
  CONSTRAINT "portal_publications_revision_id_fkey" FOREIGN KEY ("revision_id") REFERENCES "portal_configuration_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "portal_configuration_documents_working_revision_id_key" ON "portal_configuration_documents"("working_revision_id");
CREATE UNIQUE INDEX "portal_configuration_revisions_document_id_revision_number_key" ON "portal_configuration_revisions"("document_id", "revision_number");
CREATE INDEX "portal_configuration_revisions_document_id_created_at_idx" ON "portal_configuration_revisions"("document_id", "created_at");
CREATE UNIQUE INDEX "portal_configuration_entries_revision_id_slot_position_key" ON "portal_configuration_entries"("revision_id", "slot", "position");
CREATE UNIQUE INDEX "portal_configuration_entries_revision_id_content_document_id_key" ON "portal_configuration_entries"("revision_id", "content_document_id");
CREATE INDEX "portal_configuration_entries_content_document_id_idx" ON "portal_configuration_entries"("content_document_id");
CREATE UNIQUE INDEX "portal_publications_revision_id_key" ON "portal_publications"("revision_id");

ALTER TABLE "portal_configuration_documents" ADD CONSTRAINT "portal_configuration_documents_working_revision_id_fkey"
  FOREIGN KEY ("working_revision_id") REFERENCES "portal_configuration_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
