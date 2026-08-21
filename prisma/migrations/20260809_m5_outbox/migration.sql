CREATE TABLE "outbox_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "source_domain" TEXT NOT NULL,
  "source_id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "source_version" INTEGER NOT NULL,
  "payload" JSONB NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_at" TIMESTAMPTZ(3),
  "locked_by" TEXT,
  "processed_at" TIMESTAMPTZ(3),
  "last_error" TEXT,
  "request_id" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "outbox_events_source_version_check" CHECK ("source_version" > 0),
  CONSTRAINT "outbox_events_attempts_check" CHECK ("attempts" >= 0)
);

CREATE TABLE "automation_receipts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "handler" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "content_document_id" UUID,
  "diagnostic" TEXT,
  "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "automation_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "automation_receipts_outcome_check" CHECK ("outcome" IN ('CREATED', 'SKIPPED')),
  CONSTRAINT "automation_receipts_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "outbox_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "automation_receipts_content_document_id_fkey" FOREIGN KEY ("content_document_id") REFERENCES "content_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "outbox_events_semantic_source_key"
  ON "outbox_events"("source_domain", "source_id", "event_type", "source_version");
CREATE INDEX "outbox_events_claim_idx"
  ON "outbox_events"("processed_at", "available_at", "locked_at");
CREATE UNIQUE INDEX "automation_receipts_event_id_key" ON "automation_receipts"("event_id");
CREATE INDEX "automation_receipts_content_document_id_idx" ON "automation_receipts"("content_document_id");
