BEGIN;

-- Private to the API: do not add this schema to Supabase's exposed schemas.
CREATE SCHEMA silsilah_auth;
REVOKE ALL ON SCHEMA silsilah_auth FROM PUBLIC;

CREATE TABLE silsilah_auth.contact_account (
    username text PRIMARY KEY CHECK (username ~ '^[a-z0-9][a-z0-9_-]{2,31}$'),
    user_id uuid NOT NULL UNIQUE,
    email text NOT NULL UNIQUE,
    enabled boolean NOT NULL DEFAULT true
);

CREATE TABLE silsilah_auth.contact_session (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES silsilah_auth.contact_account(user_id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE INDEX contact_session_user_idx ON silsilah_auth.contact_session (user_id);
CREATE INDEX contact_session_expiry_idx ON silsilah_auth.contact_session (expires_at);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_reader') THEN
        GRANT USAGE ON SCHEMA silsilah_auth TO silsilah_reader;
        GRANT SELECT ON silsilah_auth.contact_account TO silsilah_reader;
        GRANT SELECT, INSERT, DELETE ON silsilah_auth.contact_session TO silsilah_reader;
        GRANT UPDATE (expires_at) ON silsilah_auth.contact_session TO silsilah_reader;
    END IF;
END;
$$;

COMMIT;
