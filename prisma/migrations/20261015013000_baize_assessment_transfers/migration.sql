-- CreateTable
CREATE TABLE "recruitment_assessment_transfers" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "from_center_id" UUID NOT NULL,
    "to_center_id" UUID NOT NULL,
    "source_round_result_id" UUID NOT NULL,
    "entry_round" INTEGER NOT NULL DEFAULT 2,
    "baize_direction" "BaizeDirection" NOT NULL,
    "confirmed_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recruitment_assessment_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recruitment_assessment_transfer_publication_items" (
    "id" UUID NOT NULL,
    "publication_id" UUID NOT NULL,
    "transfer_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "from_center_id" UUID NOT NULL,
    "to_center_id" UUID NOT NULL,
    "from_center_snapshot" JSONB NOT NULL,
    "to_center_snapshot" JSONB NOT NULL,
    "entry_round" INTEGER NOT NULL,
    "baize_direction" "BaizeDirection" NOT NULL,

    CONSTRAINT "recruitment_assessment_transfer_publication_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "recruitment_assessment_transfers_application_id_key" ON "recruitment_assessment_transfers"("application_id");

-- CreateIndex
CREATE INDEX "recruitment_assessment_transfers_batch_id_to_center_id_idx" ON "recruitment_assessment_transfers"("batch_id", "to_center_id");

-- CreateIndex
CREATE UNIQUE INDEX "recruitment_assessment_transfer_publication_items_transfer__key" ON "recruitment_assessment_transfer_publication_items"("transfer_id");

-- CreateIndex
CREATE INDEX "recruitment_assessment_transfer_publication_items_person_id_idx" ON "recruitment_assessment_transfer_publication_items"("person_id", "publication_id");

-- CreateIndex
CREATE UNIQUE INDEX "recruitment_assessment_transfer_publication_items_publicati_key" ON "recruitment_assessment_transfer_publication_items"("publication_id", "application_id");

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfers" ADD CONSTRAINT "recruitment_assessment_transfers_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "recruitment_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfers" ADD CONSTRAINT "recruitment_assessment_transfers_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "recruitment_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfers" ADD CONSTRAINT "recruitment_assessment_transfers_from_center_id_fkey" FOREIGN KEY ("from_center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfers" ADD CONSTRAINT "recruitment_assessment_transfers_to_center_id_fkey" FOREIGN KEY ("to_center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfers" ADD CONSTRAINT "recruitment_assessment_transfers_source_round_result_id_fkey" FOREIGN KEY ("source_round_result_id") REFERENCES "recruitment_round_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfers" ADD CONSTRAINT "recruitment_assessment_transfers_confirmed_by_account_id_fkey" FOREIGN KEY ("confirmed_by_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfer_publication_items" ADD CONSTRAINT "recruitment_assessment_transfer_publication_items_publicat_fkey" FOREIGN KEY ("publication_id") REFERENCES "recruitment_round_publications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfer_publication_items" ADD CONSTRAINT "recruitment_assessment_transfer_publication_items_transfer_fkey" FOREIGN KEY ("transfer_id") REFERENCES "recruitment_assessment_transfers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfer_publication_items" ADD CONSTRAINT "recruitment_assessment_transfer_publication_items_applicat_fkey" FOREIGN KEY ("application_id") REFERENCES "recruitment_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfer_publication_items" ADD CONSTRAINT "recruitment_assessment_transfer_publication_items_person_i_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfer_publication_items" ADD CONSTRAINT "recruitment_assessment_transfer_publication_items_from_cen_fkey" FOREIGN KEY ("from_center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruitment_assessment_transfer_publication_items" ADD CONSTRAINT "recruitment_assessment_transfer_publication_items_to_cente_fkey" FOREIGN KEY ("to_center_id") REFERENCES "centers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
