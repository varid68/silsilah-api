BEGIN;

-- The haul reminder says "almarhum" or "almarhumah", so the face worker also needs the gender of
-- each deceased member. Replacing the view keeps the grants on it.
CREATE OR REPLACE VIEW silsilah_haul.person_haul AS
SELECT d.person_id, p."datasetId" AS dataset_id, p.name, d.day, d.month, p.gender
FROM silsilah_haul.death_date d
JOIN "Person" p ON p.id = d.person_id
WHERE p.active;

COMMIT;
