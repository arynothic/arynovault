ALTER TABLE file_versions
    ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
    ADD COLUMN processing_error text CHECK (processing_error IN ('integrity_mismatch', 'processing_failed'));

-- Retention jobs have no signed-in actor. The owner remains the subject of the audit event.
ALTER TABLE drive_activity ALTER COLUMN actor_id DROP NOT NULL;

CREATE INDEX drive_items_trash_expiry_idx ON drive_items (trashed_at, id) WHERE trashed_at IS NOT NULL;
CREATE INDEX upload_outbox_dispatched_idx ON upload_outbox (dispatched_at, version_id) WHERE dispatched_at IS NOT NULL;
