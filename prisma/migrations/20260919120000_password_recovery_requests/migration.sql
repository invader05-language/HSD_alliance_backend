CREATE TYPE "PasswordRecoveryRequestStatus" AS ENUM ('PENDING', 'COMPLETED', 'REJECTED');

CREATE TABLE "password_recovery_requests" (
    "id" UUID NOT NULL,
    "target_account_id" UUID NOT NULL,
    "status" "PasswordRecoveryRequestStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_by_account_id" UUID,
    "resolution_reason" TEXT,
    "request_ip_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "password_recovery_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "password_recovery_requests_status_last_requested_at_idx"
ON "password_recovery_requests" ("status", "last_requested_at");

CREATE UNIQUE INDEX "password_recovery_requests_one_pending_per_account"
ON "password_recovery_requests" ("target_account_id")
WHERE "status" = 'PENDING';

ALTER TABLE "password_recovery_requests"
ADD CONSTRAINT "password_recovery_requests_target_account_id_fkey"
FOREIGN KEY ("target_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "password_recovery_requests"
ADD CONSTRAINT "password_recovery_requests_resolved_by_account_id_fkey"
FOREIGN KEY ("resolved_by_account_id") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "password_recovery_rate_limits" (
    "id" UUID NOT NULL,
    "ip_hash" TEXT NOT NULL,
    "window_started_at" TIMESTAMPTZ(3) NOT NULL,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "password_recovery_rate_limits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "password_recovery_rate_limits_ip_hash_window_started_at_key"
ON "password_recovery_rate_limits" ("ip_hash", "window_started_at");
