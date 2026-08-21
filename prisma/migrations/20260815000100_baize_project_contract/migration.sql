CREATE TYPE "ProjectCategory" AS ENUM ('CAMPUS_SERVICE', 'AI_APPLICATION', 'SMART_HARDWARE', 'INDUSTRY_DIGITALIZATION');

ALTER TABLE "projects" ADD COLUMN "display_order" INTEGER;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "project_revisions"
    WHERE "category" NOT IN (
      'CAMPUS_SERVICE', 'AI_APPLICATION', 'SMART_HARDWARE', 'INDUSTRY_DIGITALIZATION',
      'AI', 'Technology', 'HarmonyOS', '软硬件', '校园服务', '行业数字化'
    )
  ) THEN
    RAISE EXCEPTION 'Project category migration requires manual classification for unknown legacy values';
  END IF;
END $$;

ALTER TABLE "project_revisions"
  ALTER COLUMN "category" TYPE "ProjectCategory" USING CASE
    WHEN "category" IN ('CAMPUS_SERVICE', '校园服务') THEN 'CAMPUS_SERVICE'::"ProjectCategory"
    WHEN "category" IN ('AI_APPLICATION', 'AI', 'Technology') THEN 'AI_APPLICATION'::"ProjectCategory"
    WHEN "category" IN ('SMART_HARDWARE', 'HarmonyOS', '软硬件') THEN 'SMART_HARDWARE'::"ProjectCategory"
    WHEN "category" IN ('INDUSTRY_DIGITALIZATION', '行业数字化') THEN 'INDUSTRY_DIGITALIZATION'::"ProjectCategory"
  END;
ALTER TABLE "project_revisions" DROP COLUMN "technologies";
ALTER TABLE "project_revisions" DROP COLUMN "member_count";

CREATE TABLE "project_revision_members" (
  "revision_id" UUID NOT NULL,
  "person_id" UUID NOT NULL,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "project_revision_members_pkey" PRIMARY KEY ("revision_id", "person_id")
);

CREATE UNIQUE INDEX "projects_display_order_key" ON "projects"("display_order");
CREATE INDEX "project_revision_members_person_id_idx" ON "project_revision_members"("person_id");
CREATE INDEX "project_revision_members_revision_id_sort_order_idx" ON "project_revision_members"("revision_id", "sort_order");

ALTER TABLE "project_revision_members"
  ADD CONSTRAINT "project_revision_members_revision_id_fkey"
  FOREIGN KEY ("revision_id") REFERENCES "project_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "project_revision_members"
  ADD CONSTRAINT "project_revision_members_person_id_fkey"
  FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
