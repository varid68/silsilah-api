BEGIN;

-- What the face worker needs to remind the family of a haul: the date and name of each deceased
-- member. A view, so the worker does not need access to the "Person" table itself.
CREATE VIEW silsilah_haul.person_haul AS
SELECT d.person_id, p."datasetId" AS dataset_id, p.name, d.day, d.month
FROM silsilah_haul.death_date d
JOIN "Person" p ON p.id = d.person_id
WHERE p.active;

-- A reminder that has been sent, so it is not sent twice. The Hijri year is the year of the haul
-- that was reminded about, so the same reminder is sent again the next year.
CREATE TABLE silsilah_haul.notice (
    person_id text NOT NULL REFERENCES "Person" (id) ON DELETE CASCADE,
    hijri_year smallint NOT NULL,
    days_before smallint NOT NULL CHECK (days_before > 0),
    sent_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (person_id, hijri_year, days_before)
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_face_worker') THEN
        GRANT USAGE ON SCHEMA silsilah_haul TO silsilah_face_worker;
        GRANT SELECT ON silsilah_haul.person_haul TO silsilah_face_worker;
        GRANT SELECT, INSERT ON silsilah_haul.notice TO silsilah_face_worker;
    END IF;
END;
$$;

COMMIT;
