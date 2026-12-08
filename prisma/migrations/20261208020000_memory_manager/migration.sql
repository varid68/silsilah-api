BEGIN;

-- A managing account may also delete photos and name or unname faces.
ALTER TABLE silsilah_auth.contact_account ADD COLUMN can_manage boolean NOT NULL DEFAULT false;
UPDATE silsilah_auth.contact_account SET can_manage = true WHERE username = 'keluarga-2';

-- Deleting a photo removes its rows for good. Its face rows go with it.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_reader') THEN
        GRANT DELETE ON silsilah_memory.photo, silsilah_memory.face_group TO silsilah_reader;
    END IF;
END;
$$;

COMMIT;
