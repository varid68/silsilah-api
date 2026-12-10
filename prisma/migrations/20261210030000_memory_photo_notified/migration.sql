BEGIN;

-- When the family was told about the photo. Empty means the face worker still has to.
ALTER TABLE silsilah_memory.photo ADD COLUMN notified_at timestamptz;

-- Photos that are already there are not news.
UPDATE silsilah_memory.photo SET notified_at = now() WHERE uploaded_at IS NOT NULL;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_face_worker') THEN
        GRANT UPDATE (notified_at) ON silsilah_memory.photo TO silsilah_face_worker;
    END IF;
END;
$$;

COMMIT;
