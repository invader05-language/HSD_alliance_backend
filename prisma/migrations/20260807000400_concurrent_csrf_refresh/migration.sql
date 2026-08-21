ALTER TABLE "sessions"
  ADD COLUMN "previous_csrf_token_hash" TEXT,
  ADD COLUMN "csrf_refresh_count" INTEGER NOT NULL DEFAULT 0;
