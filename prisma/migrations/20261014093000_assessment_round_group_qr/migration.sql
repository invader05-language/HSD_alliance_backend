-- AlterTable
ALTER TABLE "uploads" ADD COLUMN     "group_code_batch_id" UUID,
ADD COLUMN     "group_code_round" INTEGER,
ADD COLUMN     "purpose" TEXT;

-- AlterTable
ALTER TABLE "media_assets" ADD COLUMN     "purpose" TEXT;

-- CreateTable
CREATE TABLE "recruitment_round_group_codes" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "center_id" UUID NOT NULL,
    "round" INTEGER NOT NULL,
    "asset_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recruitment_round_group_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recruitment_round_publications" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "round" INTEGER NOT NULL,
    "assessment_version_at_publication" INTEGER NOT NULL,
    "preview_fingerprint" TEXT NOT NULL,
    "published_by" UUID NOT NULL,
    "published_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "total_count" INTEGER NOT NULL,
    "passed_count" INTEGER NOT NULL,
    "failed_count" INTEGER NOT NULL,

    CONSTRAINT "recruitment_round_publications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recruitment_round_publication_items" (
    "id" UUID NOT NULL,
    "publication_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "center_id_at_publication" UUID NOT NULL,
    "source_round_result_id" UUID NOT NULL,
    "outcome" "RecruitmentRoundOutcome" NOT NULL,

    CONSTRAINT "recruitment_round_publication_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "recruitment_round_group_codes_batch_id_center_id_round_key" ON "recruitment_round_group_codes"("batch_id", "center_id", "round");

-- CreateIndex
CREATE UNIQUE INDEX "recruitment_round_publications_batch_id_round_key" ON "recruitment_round_publications"("batch_id", "round");

-- CreateIndex
CREATE INDEX "recruitment_round_publication_items_person_id_publication_i_idx" ON "recruitment_round_publication_items"("person_id", "publication_id");

-- CreateIndex
CREATE UNIQUE INDEX "recruitment_round_publication_items_publication_id_applicat_key" ON "recruitment_round_publication_items"("publication_id", "application_id");

-- AddForeignKey
ALTER TABLE "recruitment_round_group_codes" ADD CONSTRAINT "recruitment_round_group_codes_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "recruitment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_round_group_codes" ADD CONSTRAINT "recruitment_round_group_codes_center_id_fkey" FOREIGN KEY ("center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_round_group_codes" ADD CONSTRAINT "recruitment_round_group_codes_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_round_group_codes" ADD CONSTRAINT "recruitment_round_group_codes_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_round_publications" ADD CONSTRAINT "recruitment_round_publications_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "recruitment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_round_publications" ADD CONSTRAINT "recruitment_round_publications_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_round_publication_items" ADD CONSTRAINT "recruitment_round_publication_items_publication_id_fkey" FOREIGN KEY ("publication_id") REFERENCES "recruitment_round_publications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_round_publication_items" ADD CONSTRAINT "recruitment_round_publication_items_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "recruitment_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_round_publication_items" ADD CONSTRAINT "recruitment_round_publication_items_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_round_publication_items" ADD CONSTRAINT "recruitment_round_publication_items_center_id_at_publicati_fkey" FOREIGN KEY ("center_id_at_publication") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_round_publication_items" ADD CONSTRAINT "recruitment_round_publication_items_source_round_result_id_fkey" FOREIGN KEY ("source_round_result_id") REFERENCES "recruitment_round_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Domain bounds and explicit private-upload context; existing generic uploads remain unchanged.
ALTER TABLE "recruitment_round_group_codes" ADD CONSTRAINT "group_code_round_bounds" CHECK (round BETWEEN 1 AND 3 AND version >= 1);
ALTER TABLE "recruitment_round_publications" ADD CONSTRAINT "round_publication_counts" CHECK (round BETWEEN 1 AND 3 AND total_count = passed_count + failed_count AND passed_count >= 0 AND failed_count >= 0);
ALTER TABLE "uploads" ADD CONSTRAINT "group_code_upload_context" CHECK (purpose IS DISTINCT FROM 'ASSESSMENT_GROUP_CODE' OR (group_code_batch_id IS NOT NULL AND group_code_round IS NOT NULL AND group_code_round BETWEEN 1 AND 3 AND kind = 'IMAGE' AND declared_byte_size <= 5242880));
ALTER TABLE "uploads" ADD CONSTRAINT "group_code_upload_batch_fk" FOREIGN KEY (group_code_batch_id) REFERENCES recruitment_batches(id) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Keep dedicated media private even if the application is rolled back to a pre-purpose client.
CREATE FUNCTION enforce_group_code_asset_purpose() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM uploads WHERE id = NEW.upload_id AND purpose = 'ASSESSMENT_GROUP_CODE') THEN
    NEW.purpose := 'ASSESSMENT_GROUP_CODE';
    IF NEW.safe_object_key NOT LIKE 'private/verified/%' THEN
      RAISE EXCEPTION 'group code media requires private verified storage' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER enforce_group_code_asset_purpose BEFORE INSERT OR UPDATE ON media_assets
FOR EACH ROW EXECUTE FUNCTION enforce_group_code_asset_purpose();

CREATE FUNCTION forbid_group_code_public_binding() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE candidate_asset uuid;
BEGIN
  IF TG_TABLE_NAME = 'people' THEN candidate_asset := NEW.avatar_asset_id;
  ELSE candidate_asset := NEW.asset_id;
  END IF;
  IF candidate_asset IS NOT NULL AND EXISTS (SELECT 1 FROM media_assets WHERE id = candidate_asset AND purpose = 'ASSESSMENT_GROUP_CODE') THEN
    RAISE EXCEPTION 'group code media cannot be bound as public content or avatar' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER forbid_group_code_attachment BEFORE INSERT OR UPDATE OF asset_id ON media_attachments
FOR EACH ROW EXECUTE FUNCTION forbid_group_code_public_binding();
CREATE TRIGGER forbid_group_code_avatar BEFORE INSERT OR UPDATE OF avatar_asset_id ON people
FOR EACH ROW EXECUTE FUNCTION forbid_group_code_public_binding();
