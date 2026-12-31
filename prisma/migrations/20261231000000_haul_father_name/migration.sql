BEGIN;

-- The reminders name a member with their father ("bin" or "binti"). The worker cannot read the
-- family tables, so the view looks the father up. Replacing the view keeps the grants on it.
CREATE OR REPLACE VIEW silsilah_haul.person_haul AS
SELECT d.person_id, p."datasetId" AS dataset_id, p.name, d.day, d.month, p.gender, d.year,
    (
        SELECT father.name
        FROM "ChildLink" c
        JOIN "FamilyUnion" f ON f.id = c."unionId" AND f.active
        JOIN "UnionPartner" u ON u."unionId" = c."unionId" AND u.active
        JOIN "Person" father ON father.id = u."personId" AND father.active AND father.gender = 'male'
        WHERE c."childId" = p.id AND c.active AND father.id <> p.id
        ORDER BY c.position, u.position
        LIMIT 1
    ) AS father_name
FROM silsilah_haul.death_date d
JOIN "Person" p ON p.id = d.person_id
WHERE p.active;

COMMIT;
