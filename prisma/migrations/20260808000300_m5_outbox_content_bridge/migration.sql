-- Compatibility bridge for the immutable 20260809_m5_outbox migration.
-- That migration creates an FK to content_documents before the original
-- content-domain migration creates the table.  The marker makes the later
-- cleanup distinguish this temporary skeleton from a real deployed table.
DO $$
BEGIN
  IF to_regclass('public.content_documents') IS NULL THEN
    CREATE TABLE "content_documents" (
      "id" UUID NOT NULL,
      CONSTRAINT "content_documents_pkey" PRIMARY KEY ("id")
    );

    CREATE TABLE "_m5_outbox_content_bridge" (
      "singleton" BOOLEAN NOT NULL DEFAULT TRUE,
      CONSTRAINT "_m5_outbox_content_bridge_pkey" PRIMARY KEY ("singleton"),
      CONSTRAINT "_m5_outbox_content_bridge_singleton_check" CHECK ("singleton")
    );
    INSERT INTO "_m5_outbox_content_bridge" ("singleton") VALUES (TRUE);
  END IF;
END
$$;
