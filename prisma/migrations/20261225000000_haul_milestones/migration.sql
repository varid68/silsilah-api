BEGIN;

-- The 40th and 100th day after a death are counted from the full date, so the face worker also
-- needs the year. Replacing the view keeps the grants on it.
CREATE OR REPLACE VIEW silsilah_haul.person_haul AS
SELECT d.person_id, p."datasetId" AS dataset_id, p.name, d.day, d.month, p.gender, d.year
FROM silsilah_haul.death_date d
JOIN "Person" p ON p.id = d.person_id
WHERE p.active;

-- A 40th or 100th day reminder that has been sent. Each happens once, so no year is needed.
CREATE TABLE silsilah_haul.milestone_notice (
    person_id text NOT NULL REFERENCES "Person" (id) ON DELETE CASCADE,
    day_count smallint NOT NULL CHECK (day_count IN (40, 100)),
    days_before smallint NOT NULL CHECK (days_before > 0),
    sent_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (person_id, day_count, days_before)
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_face_worker') THEN
        GRANT SELECT, INSERT ON silsilah_haul.milestone_notice TO silsilah_face_worker;
    END IF;
END;
$$;

COMMIT;
