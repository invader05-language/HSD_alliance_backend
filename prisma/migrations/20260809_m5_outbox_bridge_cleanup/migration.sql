-- Prisma orders this migration after 20260809_m5_outbox and before
-- 20260809000100_m5_content_domain.  Remove only a bridge table that this
-- migration chain marked and can prove is still the empty one-column skeleton.
DO $$
BEGIN
  IF to_regclass('public._m5_outbox_content_bridge') IS NOT NULL THEN
    IF to_regclass('public.automation_receipts') IS NULL THEN
      RAISE EXCEPTION 'Cannot remove M5 outbox bridge before automation_receipts exists';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'content_documents'
        AND column_name <> 'id'
    ) OR EXISTS (SELECT 1 FROM "content_documents") THEN
      RAISE EXCEPTION 'Refusing to remove a populated or expanded content_documents bridge';
    END IF;

    ALTER TABLE "automation_receipts"
      DROP CONSTRAINT IF EXISTS "automation_receipts_content_document_id_fkey";
    DROP TABLE "content_documents";
    DROP TABLE "_m5_outbox_content_bridge";
  END IF;
END
$$;
