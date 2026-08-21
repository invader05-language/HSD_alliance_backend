DROP INDEX "media_attachments_owner_type_owner_id_role_sort_order_key";
CREATE INDEX "media_attachments_owner_type_owner_id_role_sort_order_idx"
ON "media_attachments"("owner_type", "owner_id", "role", "sort_order");
