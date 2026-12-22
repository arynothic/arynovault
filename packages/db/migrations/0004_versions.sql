CREATE TYPE version_processing_state AS ENUM ('pending', 'ready', 'failed');

ALTER TABLE file_versions
    ADD COLUMN restored_from_version_id uuid,
    ADD COLUMN sha256 text CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    ADD COLUMN processing_status version_processing_state NOT NULL DEFAULT 'pending',
    ADD COLUMN thumbnail_key text,
    ADD COLUMN preview_key text,
    ADD CONSTRAINT file_versions_owned_derivatives CHECK (
        (thumbnail_key IS NULL OR starts_with(thumbnail_key, 'derivatives/' || owner_id || '/' || id || '/')) AND
        (preview_key IS NULL OR starts_with(preview_key, 'derivatives/' || owner_id || '/' || id || '/'))
    );

-- A restore uses the reservation and control state machine without granting browser part uploads.
ALTER TABLE upload_sessions
    ADD COLUMN restore_source_id uuid,
    DROP CONSTRAINT upload_sessions_check1,
    ADD CONSTRAINT upload_sessions_multipart_required CHECK (
        state NOT IN ('active', 'completing', 'completed') OR part_count = 0 OR multipart_id IS NOT NULL
        OR (restore_source_id IS NOT NULL AND expected_size <= 5000000000)
    ),
    ADD CONSTRAINT upload_sessions_restore_target CHECK (
        restore_source_id IS NULL OR (existing_file_id IS NOT NULL AND parent_id IS NULL)
    );

CREATE INDEX upload_sessions_restore_source_idx ON upload_sessions (restore_source_id)
    WHERE restore_source_id IS NOT NULL AND state NOT IN ('completed', 'aborted');

-- Retain deletion identities for retries after the version row becomes unreachable.
CREATE TABLE version_deletions (
    version_id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    file_id uuid NOT NULL,
    object_key text NOT NULL,
    thumbnail_key text,
    preview_key text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    purged_at timestamptz
);

CREATE INDEX version_deletions_pending_idx ON version_deletions (created_at, version_id) WHERE purged_at IS NULL;

CREATE OR REPLACE FUNCTION cloudvault_keep_version_payload()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(NEW.id, NEW.owner_id, NEW.file_id, NEW.version_number, NEW.object_key, NEW.size_bytes, NEW.mime_type,
        NEW.etag, NEW.expected_sha256, NEW.uploader_id, NEW.change_note, NEW.created_at, NEW.restored_from_version_id)
        IS DISTINCT FROM ROW(OLD.id, OLD.owner_id, OLD.file_id, OLD.version_number, OLD.object_key, OLD.size_bytes, OLD.mime_type,
        OLD.etag, OLD.expected_sha256, OLD.uploader_id, OLD.change_note, OLD.created_at, OLD.restored_from_version_id) THEN
        RAISE EXCEPTION 'File version payloads are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$$;
