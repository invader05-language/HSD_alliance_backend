ALTER TABLE "media_attachments" ALTER COLUMN "alt" DROP NOT NULL;

UPDATE "media_attachments"
SET "alt" = NULL
WHERE "owner_type" IN ('ACTIVITY', 'GALLERY');

CREATE INDEX "uploads_status_expires_at_idx" ON "uploads" ("status", "expires_at");
