BEGIN;

-- Events are added by an admin in SQL, since there are only a few and they come once a year.
CREATE TABLE silsilah_memory.event (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    year integer NOT NULL CHECK (year BETWEEN 1900 AND 2200),
    created_at timestamptz NOT NULL DEFAULT now()
);

-- A photo is in at most one event. Removing an event only takes its photos out of it.
ALTER TABLE silsilah_memory.photo
    ADD COLUMN event_id uuid REFERENCES silsilah_memory.event(id) ON DELETE SET NULL;

CREATE INDEX photo_event_idx ON silsilah_memory.photo (event_id, created_at DESC, id DESC)
    WHERE event_id IS NOT NULL AND uploaded_at IS NOT NULL AND deleted_at IS NULL;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_reader') THEN
        GRANT SELECT ON silsilah_memory.event TO silsilah_reader;
        GRANT UPDATE (event_id) ON silsilah_memory.photo TO silsilah_reader;
    END IF;
END;
$$;

COMMIT;
