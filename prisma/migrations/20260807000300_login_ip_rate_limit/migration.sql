CREATE TABLE "login_rate_limits" (
    "ip_hash" TEXT NOT NULL,
    "window_started_at" TIMESTAMPTZ(3) NOT NULL,
    "failed_login_count" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "login_rate_limits_pkey" PRIMARY KEY ("ip_hash")
);
