ALTER TABLE "people"
ADD COLUMN "avatar_asset_id" TEXT,
ADD COLUMN "avatar_approved" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "public_profile_enabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "people"
ADD CONSTRAINT "people_avatar_approval_requires_asset"
CHECK (NOT "avatar_approved" OR "avatar_asset_id" IS NOT NULL);
