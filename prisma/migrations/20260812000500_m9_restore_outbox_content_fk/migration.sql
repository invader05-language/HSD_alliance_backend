-- Restore the FK against the complete content-domain table.  This is also safe
-- on databases where the immutable outbox migration previously created it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.automation_receipts'::regclass
      AND conname = 'automation_receipts_content_document_id_fkey'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM "automation_receipts" AS receipt
      LEFT JOIN "content_documents" AS document
        ON document."id" = receipt."content_document_id"
      WHERE receipt."content_document_id" IS NOT NULL
        AND document."id" IS NULL
    ) THEN
      RAISE EXCEPTION 'Cannot restore automation receipt FK: orphaned content_document_id exists';
    END IF;

    ALTER TABLE "automation_receipts"
      ADD CONSTRAINT "automation_receipts_content_document_id_fkey"
      FOREIGN KEY ("content_document_id") REFERENCES "content_documents"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
    ALTER TABLE "automation_receipts"
      VALIDATE CONSTRAINT "automation_receipts_content_document_id_fkey";
  END IF;
END
$$;
