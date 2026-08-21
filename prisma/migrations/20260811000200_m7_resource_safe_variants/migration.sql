ALTER TABLE "resource_versions" ADD COLUMN "attachment_id" UUID;
CREATE INDEX "resource_versions_attachment_id_idx" ON "resource_versions"("attachment_id");
ALTER TABLE "resource_versions" ADD CONSTRAINT "resource_versions_attachment_id_fkey" FOREIGN KEY ("attachment_id") REFERENCES "media_attachments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
