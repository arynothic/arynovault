CREATE TYPE upload_state AS ENUM ('initializing', 'active', 'completing', 'completed', 'aborting', 'aborted');

CREATE TABLE file_versions (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    file_id uuid NOT NULL,
    file_kind drive_item_kind GENERATED ALWAYS AS ('file'::drive_item_kind) STORED,
    version_number integer NOT NULL CHECK (version_number > 0),
    object_key text NOT NULL UNIQUE,
    size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
    mime_type text NOT NULL,
    etag text NOT NULL,
    expected_sha256 text CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
    uploader_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    change_note text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (file_id, version_number),
    UNIQUE (file_id, id),
    FOREIGN KEY (owner_id, file_id, file_kind) REFERENCES drive_items (owner_id, id, kind) ON DELETE RESTRICT
);

ALTER TABLE drive_items
    ADD COLUMN current_version_id uuid,
    ADD CONSTRAINT drive_items_current_version FOREIGN KEY (id, current_version_id)
        REFERENCES file_versions (file_id, id) ON DELETE RESTRICT,
    ADD CONSTRAINT drive_items_current_version_file CHECK (current_version_id IS NULL OR kind = 'file');

CREATE TABLE upload_sessions (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    request_id uuid NOT NULL,
    request_fingerprint text NOT NULL,
    parent_id uuid,
    existing_file_id uuid,
    name text NOT NULL,
    mime_type text NOT NULL,
    expected_size bigint NOT NULL CHECK (expected_size BETWEEN 0 AND 5497558138880),
    chunk_size bigint NOT NULL CHECK (chunk_size BETWEEN 5242880 AND 5368709120),
    part_count integer NOT NULL CHECK (part_count BETWEEN 0 AND 10000),
    expected_sha256 text CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
    change_note text,
    object_key text NOT NULL UNIQUE,
    multipart_id text,
    state upload_state NOT NULL DEFAULT 'initializing',
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    file_id uuid,
    version_number integer,
    finished_at timestamptz,
    UNIQUE (owner_id, request_id),
    CHECK (part_count = (expected_size + chunk_size - 1) / chunk_size),
    CHECK (state NOT IN ('active', 'completing', 'completed') OR part_count = 0 OR multipart_id IS NOT NULL),
    CHECK ((state = 'completed') = (file_id IS NOT NULL AND version_number IS NOT NULL)),
    CHECK ((state IN ('aborted', 'completed')) = (finished_at IS NOT NULL))
);

CREATE INDEX upload_sessions_expiry_idx ON upload_sessions (expires_at, id)
    WHERE state NOT IN ('completed', 'aborted');
CREATE INDEX upload_sessions_owner_active_idx ON upload_sessions (owner_id, state)
    WHERE state NOT IN ('completed', 'aborted');

CREATE TABLE upload_parts (
    upload_id uuid NOT NULL REFERENCES upload_sessions (id) ON DELETE CASCADE,
    part_number integer NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
    etag text NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 5368709120),
    claimed_sha256 text CHECK (claimed_sha256 ~ '^[a-f0-9]{64}$'),
    verified_at timestamptz,
    PRIMARY KEY (upload_id, part_number)
);

CREATE TABLE upload_outbox (
    version_id uuid PRIMARY KEY REFERENCES file_versions (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    dispatched_at timestamptz
);

CREATE INDEX upload_outbox_pending_idx ON upload_outbox (created_at, version_id) WHERE dispatched_at IS NULL;

CREATE FUNCTION cloudvault_keep_version_payload()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(NEW.id, NEW.owner_id, NEW.file_id, NEW.version_number, NEW.object_key, NEW.size_bytes, NEW.mime_type,
        NEW.etag, NEW.expected_sha256, NEW.uploader_id, NEW.change_note, NEW.created_at)
        IS DISTINCT FROM ROW(OLD.id, OLD.owner_id, OLD.file_id, OLD.version_number, OLD.object_key, OLD.size_bytes, OLD.mime_type,
        OLD.etag, OLD.expected_sha256, OLD.uploader_id, OLD.change_note, OLD.created_at) THEN
        RAISE EXCEPTION 'File version payloads are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER file_versions_keep_payload BEFORE UPDATE ON file_versions
    FOR EACH ROW EXECUTE FUNCTION cloudvault_keep_version_payload();
