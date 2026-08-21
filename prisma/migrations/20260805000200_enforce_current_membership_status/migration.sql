-- Enforce that only formal people can hold a current (non-ended) membership.
CREATE FUNCTION "enforce_current_membership_person_status"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    person_status "PersonStatus";
BEGIN
    IF NEW."ended_at" IS NULL THEN
        SELECT "status"
        INTO person_status
        FROM "people"
        WHERE "id" = NEW."person_id"
        FOR SHARE;

        IF person_status IS DISTINCT FROM 'FORMAL_MEMBER'::"PersonStatus" THEN
            RAISE EXCEPTION 'Current center memberships require a FORMAL_MEMBER person'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "center_memberships_require_formal_person"
BEFORE INSERT OR UPDATE OF "person_id", "ended_at" ON "center_memberships"
FOR EACH ROW
EXECUTE FUNCTION "enforce_current_membership_person_status"();

-- Prevent a person with a current membership from becoming non-formal.
CREATE FUNCTION "enforce_current_membership_status_transition"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."status" <> 'FORMAL_MEMBER'::"PersonStatus" AND EXISTS (
        SELECT 1
        FROM "center_memberships"
        WHERE "person_id" = NEW."id"
          AND "ended_at" IS NULL
    ) THEN
        RAISE EXCEPTION 'Current center memberships require a FORMAL_MEMBER person'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "people_current_memberships_require_formal_status"
BEFORE UPDATE OF "status" ON "people"
FOR EACH ROW
EXECUTE FUNCTION "enforce_current_membership_status_transition"();
