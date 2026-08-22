DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "organization_positions"
    WHERE "type" = 'PROJECT_LEAD'::"OrganizationPositionType"
  ) THEN
    RAISE EXCEPTION 'Historical global PROJECT_LEAD records require an explicit position_id to project_id mapping before migration';
  END IF;
END $$;

ALTER TABLE "organization_positions"
  ADD COLUMN "project_id" UUID;

ALTER TABLE "organization_positions"
  ADD CONSTRAINT "organization_positions_project_id_fkey"
  FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "organization_positions"
  ADD CONSTRAINT "organization_positions_type_scope_check"
  CHECK (
    ("type" = 'ALLIANCE_OWNER'::"OrganizationPositionType" AND "center_id" IS NULL AND "project_id" IS NULL)
    OR ("type" = 'CENTER_MINISTER'::"OrganizationPositionType" AND "center_id" IS NOT NULL AND "project_id" IS NULL)
    OR ("type" = 'PROJECT_LEAD'::"OrganizationPositionType" AND "center_id" IS NULL AND "project_id" IS NOT NULL)
  );

DROP INDEX "organization_positions_active_person_type_key";

CREATE UNIQUE INDEX "organization_positions_active_person_scoped_key"
  ON "organization_positions"("person_id", "type")
  WHERE "revoked_at" IS NULL AND "type" <> 'PROJECT_LEAD'::"OrganizationPositionType";

CREATE UNIQUE INDEX "organization_positions_active_project_key"
  ON "organization_positions"("project_id")
  WHERE "revoked_at" IS NULL AND "type" = 'PROJECT_LEAD'::"OrganizationPositionType";

CREATE UNIQUE INDEX "organization_positions_active_person_project_key"
  ON "organization_positions"("person_id", "project_id")
  WHERE "revoked_at" IS NULL AND "type" = 'PROJECT_LEAD'::"OrganizationPositionType";

CREATE INDEX "organization_positions_project_id_type_revoked_at_idx"
  ON "organization_positions"("project_id", "type", "revoked_at");
