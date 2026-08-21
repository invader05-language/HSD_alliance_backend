ALTER TABLE "content_documents" ADD COLUMN "center_id" UUID;

ALTER TABLE "content_documents" ADD CONSTRAINT "content_documents_center_id_fkey"
  FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX "content_documents_status_kind_published_at_idx";
CREATE INDEX "content_documents_center_id_status_kind_published_at_idx"
  ON "content_documents"("center_id", "status", "kind", "published_at");
