BEGIN;

-- Private to the API: do not add this schema to Supabase's exposed schemas.
CREATE SCHEMA silsilah_haul;
REVOKE ALL ON SCHEMA silsilah_haul FROM PUBLIC;

-- The Hijri date a member died. It is kept apart from "Person" because the family importer
-- rewrites Person rows. The year is optional: some dates are only known as day and month.
-- Rows are written by the administrator (data:death-dates) or by hand in the database.
CREATE TABLE silsilah_haul.death_date (
    person_id text PRIMARY KEY REFERENCES "Person" (id) ON DELETE CASCADE,
    day smallint NOT NULL CHECK (day BETWEEN 1 AND 30),
    month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
    year smallint CHECK (year BETWEEN 1300 AND 1500)
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_reader') THEN
        GRANT USAGE ON SCHEMA silsilah_haul TO silsilah_reader;
        GRANT SELECT ON silsilah_haul.death_date TO silsilah_reader;
    END IF;
END;
$$;

COMMIT;
