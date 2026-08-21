CREATE TABLE "growth_records" (
  "id" UUID NOT NULL,
  "person_id" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "reflection" TEXT NOT NULL,
  "occurred_on" DATE NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "growth_records_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "growth_records_person_id_occurred_on_created_at_idx" ON "growth_records"("person_id", "occurred_on", "created_at");
ALTER TABLE "growth_records" ADD CONSTRAINT "growth_records_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
