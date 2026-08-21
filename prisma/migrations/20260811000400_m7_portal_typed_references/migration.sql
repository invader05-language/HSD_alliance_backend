CREATE TYPE "PortalConfigurationEntityType" AS ENUM ('FLASH', 'ARTICLE', 'NOTICE', 'PROJECT', 'ACTIVITY', 'GALLERY', 'RESOURCE');

ALTER TABLE "portal_configuration_entries"
  ADD COLUMN "entity_type" "PortalConfigurationEntityType",
  ADD COLUMN "source_id" TEXT;

UPDATE "portal_configuration_entries" entry
SET
  "entity_type" = CASE document."kind"
    WHEN 'FLASH' THEN 'FLASH'::"PortalConfigurationEntityType"
    WHEN 'ARTICLE' THEN 'ARTICLE'::"PortalConfigurationEntityType"
    WHEN 'NOTICE' THEN 'NOTICE'::"PortalConfigurationEntityType"
  END,
  "source_id" = entry."content_document_id"::TEXT
FROM "content_documents" document
WHERE document."id" = entry."content_document_id";

ALTER TABLE "portal_configuration_entries"
  ALTER COLUMN "entity_type" SET NOT NULL,
  ALTER COLUMN "source_id" SET NOT NULL,
  DROP CONSTRAINT "portal_configuration_entries_content_document_id_fkey",
  DROP CONSTRAINT "portal_configuration_entries_position_check",
  DROP COLUMN "content_document_id",
  ADD CONSTRAINT "portal_configuration_entries_position_check" CHECK (
    ("slot" = 'FLASH' AND "position" = 1) OR
    ("slot" = 'NEWS' AND "position" BETWEEN 1 AND 3) OR
    ("slot" = 'PROJECTS' AND "position" BETWEEN 1 AND 4) OR
    ("slot" = 'ACTIVITIES' AND "position" BETWEEN 1 AND 3) OR
    ("slot" = 'GALLERY' AND "position" = 1) OR
    ("slot" = 'RESOURCES' AND "position" BETWEEN 1 AND 3)
  );

CREATE UNIQUE INDEX "portal_configuration_entries_revision_id_entity_type_source_id_key"
  ON "portal_configuration_entries"("revision_id", "entity_type", "source_id");
CREATE INDEX "portal_configuration_entries_entity_type_source_id_idx"
  ON "portal_configuration_entries"("entity_type", "source_id");
