BEGIN;

-- Free text about an event, written by an admin in SQL together with its name and year.
ALTER TABLE silsilah_memory.event
    ADD COLUMN description text CHECK (description IS NULL OR length(description) BETWEEN 1 AND 2000);

COMMIT;
