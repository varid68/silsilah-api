BEGIN;

-- Private to the API: do not add this schema to Supabase's exposed schemas.
CREATE SCHEMA silsilah_memory;
REVOKE ALL ON SCHEMA silsilah_memory FROM PUBLIC;

-- The image files live in object storage under keys derived from the id.
CREATE TABLE silsilah_memory.photo (
    id uuid PRIMARY KEY,
    uploaded_by uuid NOT NULL REFERENCES silsilah_auth.contact_account(user_id),
    width integer NOT NULL CHECK (width > 0),
    height integer NOT NULL CHECK (height > 0),
    byte_size integer NOT NULL CHECK (byte_size > 0),
    thumbnail_byte_size integer NOT NULL CHECK (thumbnail_byte_size > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    -- Empty until both files are confirmed in storage.
    uploaded_at timestamptz,
    -- Removed photos are only marked here, so a mistake can still be undone.
    deleted_at timestamptz
);

CREATE INDEX photo_gallery_idx ON silsilah_memory.photo (created_at DESC, id DESC)
    WHERE uploaded_at IS NOT NULL AND deleted_at IS NULL;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_reader') THEN
        GRANT USAGE ON SCHEMA silsilah_memory TO silsilah_reader;
        GRANT SELECT, INSERT ON silsilah_memory.photo TO silsilah_reader;
        GRANT UPDATE (uploaded_at, deleted_at) ON silsilah_memory.photo TO silsilah_reader;
    END IF;
END;
$$;

COMMIT;
