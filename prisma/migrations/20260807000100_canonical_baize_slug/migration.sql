DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "centers" WHERE "slug" = 'baize')
    AND EXISTS (SELECT 1 FROM "centers" WHERE "slug" = 'baize-development') THEN
    RAISE EXCEPTION 'Cannot canonicalize Baize center: both baize and baize-development exist';
  END IF;

  UPDATE "centers"
  SET "slug" = 'baize-development'
  WHERE "slug" = 'baize';
END $$;
