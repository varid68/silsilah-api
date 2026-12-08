BEGIN;

ALTER TABLE silsilah_memory.photo
    -- Set once the face worker has looked at the photo, also when it has no faces.
    ADD COLUMN faces_processed_at timestamptz,
    ADD COLUMN face_attempts integer NOT NULL DEFAULT 0;

-- Faces that look like the same person. A member is chosen when someone names it.
CREATE TABLE silsilah_memory.face_group (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    member_id text REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- The small picture of a face is stored in object storage under a key derived from the id.
CREATE TABLE silsilah_memory.face (
    id uuid PRIMARY KEY,
    photo_id uuid NOT NULL REFERENCES silsilah_memory.photo(id) ON DELETE CASCADE,
    group_id uuid NOT NULL REFERENCES silsilah_memory.face_group(id),
    -- Position in the upright photo, as shares of its width and height.
    box_x real NOT NULL,
    box_y real NOT NULL,
    box_width real NOT NULL,
    box_height real NOT NULL,
    detection_score real NOT NULL,
    -- Embeddings of different models cannot be compared.
    model text NOT NULL,
    embedding real[] NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX face_photo_idx ON silsilah_memory.face (photo_id);
CREATE INDEX face_group_idx ON silsilah_memory.face (group_id);

-- The worker gets only what it needs. An admin gives it a password and LOGIN.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_face_worker') THEN
        CREATE ROLE silsilah_face_worker NOLOGIN;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'silsilah_reader') THEN
        GRANT SELECT ON silsilah_memory.face_group, silsilah_memory.face TO silsilah_reader;
        GRANT UPDATE (member_id) ON silsilah_memory.face_group TO silsilah_reader;
    END IF;
END;
$$;

GRANT USAGE ON SCHEMA silsilah_memory TO silsilah_face_worker;
GRANT SELECT ON silsilah_memory.photo TO silsilah_face_worker;
GRANT UPDATE (faces_processed_at, face_attempts) ON silsilah_memory.photo TO silsilah_face_worker;
GRANT SELECT, INSERT ON silsilah_memory.face_group, silsilah_memory.face TO silsilah_face_worker;

COMMIT;
