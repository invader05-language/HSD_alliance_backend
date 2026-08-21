-- CreateEnum
CREATE TYPE "OrganizationPositionType" AS ENUM ('ALLIANCE_OWNER', 'CENTER_MINISTER', 'PROJECT_LEAD');

-- CreateTable
CREATE TABLE "organization_positions" (
  "id" UUID NOT NULL,
  "person_id" UUID NOT NULL,
  "type" "OrganizationPositionType" NOT NULL,
  "center_id" UUID,
  "version" INTEGER NOT NULL DEFAULT 1,
  "appointed_by_account_id" UUID NOT NULL,
  "appointed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revoked_by_account_id" UUID,
  "revoked_at" TIMESTAMPTZ(3),
  "reason" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "organization_positions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "organization_positions_type_center_check" CHECK (
    ("type" = 'CENTER_MINISTER' AND "center_id" IS NOT NULL)
    OR ("type" <> 'CENTER_MINISTER' AND "center_id" IS NULL)
  ),
  CONSTRAINT "organization_positions_person_id_fkey"
    FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "organization_positions_center_id_fkey"
    FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "organization_positions_appointed_by_account_id_fkey"
    FOREIGN KEY ("appointed_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "organization_positions_revoked_by_account_id_fkey"
    FOREIGN KEY ("revoked_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- A member may hold at most one active position of each type. This also prevents
-- concurrent minister appointments in different centers for the same person.
CREATE UNIQUE INDEX "organization_positions_active_person_type_key"
  ON "organization_positions"("person_id", "type")
  WHERE "revoked_at" IS NULL;

CREATE INDEX "organization_positions_person_id_type_idx"
  ON "organization_positions"("person_id", "type");
CREATE INDEX "organization_positions_center_id_type_revoked_at_idx"
  ON "organization_positions"("center_id", "type", "revoked_at");
CREATE INDEX "organization_positions_revoked_at_idx"
  ON "organization_positions"("revoked_at");
CREATE INDEX "organization_positions_person_id_appointed_at_idx"
  ON "organization_positions"("person_id", "appointed_at");
CREATE INDEX "organization_positions_appointed_by_account_id_appointed_at_idx"
  ON "organization_positions"("appointed_by_account_id", "appointed_at");
CREATE INDEX "organization_positions_revoked_by_account_id_revoked_at_idx"
  ON "organization_positions"("revoked_by_account_id", "revoked_at");
