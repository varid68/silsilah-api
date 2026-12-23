BEGIN;

-- Births and marriages that family members report from the app. The family manager reads them
-- in the database, adds the person to the family data by hand, then changes the status.
CREATE TABLE silsilah_feedback.new_member (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'baru' CHECK (status IN ('baru', 'selesai', 'ditolak')),
    kind text NOT NULL CHECK (kind IN ('kelahiran', 'pernikahan')),
    -- The parent of the child, or the member who got married.
    person_id text NOT NULL,
    -- The name at the time of sending, so a row can be read on its own.
    person_name text NOT NULL,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    gender text CHECK (gender IN ('male', 'female')),
    hometown text CHECK (char_length(hometown) BETWEEN 1 AND 80),
    sender_name text NOT NULL CHECK (char_length(sender_name) BETWEEN 1 AND 80),
    -- The gender is asked for a child, the hometown for a husband or wife.
    CHECK ((kind = 'kelahiran') = (gender IS NOT NULL)),
    CHECK (kind = 'pernikahan' OR hometown IS NULL)
);

CREATE INDEX new_member_created_idx ON silsilah_feedback.new_member (created_at);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_reader') THEN
        GRANT SELECT, INSERT ON silsilah_feedback.new_member TO silsilah_reader;
    END IF;
END;
$$;

COMMIT;
