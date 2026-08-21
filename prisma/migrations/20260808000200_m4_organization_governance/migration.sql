ALTER TABLE "center_memberships"
ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "core_member_relations"
ADD COLUMN "role_title" TEXT NOT NULL DEFAULT '核心成员',
ADD COLUMN "sort_order" INTEGER NOT NULL DEFAULT 100,
ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "retired_at" TIMESTAMP(3),
ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "core_member_relations_retired_at_sort_order_idx"
ON "core_member_relations"("retired_at", "sort_order");
