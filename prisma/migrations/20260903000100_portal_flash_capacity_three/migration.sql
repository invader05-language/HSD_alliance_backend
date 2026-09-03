ALTER TABLE "portal_configuration_entries"
  DROP CONSTRAINT "portal_configuration_entries_position_check",
  ADD CONSTRAINT "portal_configuration_entries_position_check" CHECK (
    ("slot" = 'FLASH' AND "position" BETWEEN 1 AND 3) OR
    ("slot" = 'NEWS' AND "position" BETWEEN 1 AND 3) OR
    ("slot" = 'PROJECTS' AND "position" BETWEEN 1 AND 4) OR
    ("slot" = 'ACTIVITIES' AND "position" BETWEEN 1 AND 3) OR
    ("slot" = 'GALLERY' AND "position" BETWEEN 1 AND 3) OR
    ("slot" = 'RESOURCES' AND "position" BETWEEN 1 AND 3)
  );
