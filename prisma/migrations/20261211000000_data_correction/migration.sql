BEGIN;

-- Private to the API: do not add this schema to Supabase's exposed schemas.
CREATE SCHEMA silsilah_feedback;
REVOKE ALL ON SCHEMA silsilah_feedback FROM PUBLIC;

-- Corrections that family members send from the app. The family manager reads them in the
-- database, fixes the family data by hand, then changes the status.
CREATE TABLE silsilah_feedback.correction (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'baru' CHECK (status IN ('baru', 'selesai', 'ditolak')),
    person_id text NOT NULL,
    -- The name at the time of sending, so a row can be read on its own.
    person_name text NOT NULL,
    topic text NOT NULL CHECK (topic IN ('nama', 'hubungan', 'domisili', 'nomor_hp', 'wafat', 'lainnya')),
    message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 500),
    sender_name text NOT NULL CHECK (char_length(sender_name) BETWEEN 1 AND 80),
    sender_phone text CHECK (char_length(sender_phone) <= 20)
);

CREATE INDEX correction_created_idx ON silsilah_feedback.correction (created_at);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_reader') THEN
        GRANT USAGE ON SCHEMA silsilah_feedback TO silsilah_reader;
        GRANT SELECT, INSERT ON silsilah_feedback.correction TO silsilah_reader;
    END IF;
END;
$$;

COMMIT;
