-- Additive login policy state. Existing account, session and recovery tables are unchanged.
CREATE TABLE "login_policy_states" (
    "scope" VARCHAR(8) NOT NULL,
    "identifier" CHAR(64) NOT NULL,
    "source_ref" VARCHAR(64) NOT NULL,
    "window_started_at" TIMESTAMPTZ(3) NOT NULL,
    "failure_count" INTEGER NOT NULL DEFAULT 0,
    "cooldown_until" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "login_policy_states_pkey" PRIMARY KEY ("scope", "identifier", "source_ref"),
    CONSTRAINT "login_policy_states_scope_check" CHECK ("scope" IN ('account', 'combo')),
    CONSTRAINT "login_policy_states_source_check" CHECK (("scope" = 'account' AND "source_ref" = '') OR ("scope" = 'combo' AND "source_ref" <> '')),
    CONSTRAINT "login_policy_states_failure_count_check" CHECK ("failure_count" >= 0)
);

CREATE INDEX "login_policy_states_expires_at_idx" ON "login_policy_states"("expires_at");
