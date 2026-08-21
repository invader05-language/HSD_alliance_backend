CREATE TABLE "galleries" (
  "id" UUID NOT NULL,
  "center_id" UUID NOT NULL,
  "slug" TEXT NOT NULL,
  "status" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 1,
  "working_revision_id" UUID,
  "published_revision_id" UUID,
  "created_by_account_id" UUID NOT NULL,
  "published_at" TIMESTAMPTZ(3),
  "offline_at" TIMESTAMPTZ(3),
  "offline_reason" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "galleries_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "gallery_revisions" (
  "id" UUID NOT NULL,
  "gallery_id" UUID NOT NULL,
  "revision_number" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "team" TEXT,
  "detail_attachment_ids" JSONB NOT NULL DEFAULT '[]',
  "public_snapshot" JSONB,
  "created_by_account_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "gallery_revisions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "galleries_slug_key" ON "galleries"("slug");
CREATE UNIQUE INDEX "galleries_working_revision_id_key" ON "galleries"("working_revision_id");
CREATE UNIQUE INDEX "galleries_published_revision_id_key" ON "galleries"("published_revision_id");
CREATE UNIQUE INDEX "gallery_revisions_gallery_id_revision_number_key" ON "gallery_revisions"("gallery_id", "revision_number");
CREATE INDEX "galleries_center_id_status_published_at_idx" ON "galleries"("center_id", "status", "published_at");
CREATE INDEX "gallery_revisions_gallery_id_created_at_idx" ON "gallery_revisions"("gallery_id", "created_at");
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_working_revision_id_fkey" FOREIGN KEY ("working_revision_id") REFERENCES "gallery_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_published_revision_id_fkey" FOREIGN KEY ("published_revision_id") REFERENCES "gallery_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "gallery_revisions" ADD CONSTRAINT "gallery_revisions_gallery_id_fkey" FOREIGN KEY ("gallery_id") REFERENCES "galleries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
