CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

ALTER TABLE drive_items
    ADD COLUMN mime_type text,
    ADD COLUMN size_bytes bigint,
    ADD COLUMN starred_at timestamptz,
    ADD COLUMN category text COLLATE "C" GENERATED ALWAYS AS (
        CASE
            WHEN kind = 'folder' THEN 'folder'
            WHEN mime_type LIKE 'image/%' THEN 'image'
            WHEN mime_type LIKE 'video/%' THEN 'video'
            WHEN mime_type LIKE 'audio/%' THEN 'audio'
            WHEN mime_type LIKE 'text/%'
                OR mime_type IN ('application/pdf', 'application/json', 'application/xml', 'application/msword',
                    'application/vnd.ms-excel', 'application/vnd.ms-powerpoint', 'application/rtf')
                OR mime_type LIKE 'application/vnd.openxmlformats-officedocument.%'
                OR mime_type LIKE 'application/vnd.oasis.opendocument.%' THEN 'document'
            WHEN mime_type IN ('application/zip', 'application/gzip', 'application/x-gzip', 'application/x-tar',
                'application/x-7z-compressed', 'application/vnd.rar', 'application/x-rar-compressed',
                'application/x-bzip2', 'application/x-xz', 'application/zstd') THEN 'archive'
            ELSE 'other'
        END
    ) STORED,
    ADD CONSTRAINT drive_items_file_metadata CHECK (
        (kind = 'file' OR (mime_type IS NULL AND size_bytes IS NULL)) AND (size_bytes IS NULL OR size_bytes >= 0)
    );

CREATE INDEX drive_items_live_children_name_idx
    ON drive_items (owner_id, parent_id, (lower(name) COLLATE "C"), id) WHERE trashed_at IS NULL;
CREATE INDEX drive_items_live_children_size_idx
    ON drive_items (owner_id, parent_id, (COALESCE(size_bytes, 0)), id) WHERE trashed_at IS NULL;
CREATE INDEX drive_items_live_children_type_idx
    ON drive_items (owner_id, parent_id, category, id) WHERE trashed_at IS NULL;
CREATE INDEX drive_items_live_children_updated_idx
    ON drive_items (owner_id, parent_id, updated_at, id) WHERE trashed_at IS NULL;
CREATE INDEX drive_items_live_recent_idx
    ON drive_items (owner_id, updated_at, id) WHERE trashed_at IS NULL;
CREATE INDEX drive_items_starred_recent_idx
    ON drive_items (owner_id, updated_at, id) WHERE trashed_at IS NULL AND starred_at IS NOT NULL;
CREATE INDEX drive_items_trash_recent_idx
    ON drive_items (owner_id, updated_at, id) WHERE trashed_at IS NOT NULL;
CREATE INDEX drive_items_live_search_idx
    ON drive_items USING gin (lower(name) public.gin_trgm_ops) WHERE trashed_at IS NULL;

CREATE TABLE drive_activity (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    actor_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    item_id uuid NOT NULL,
    item_name text NOT NULL,
    action text NOT NULL,
    details jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details) = 'object'),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX drive_activity_owner_recent_idx ON drive_activity (owner_id, occurred_at DESC, id DESC);

-- All traversal edges stay within one owner's drive.
CREATE FUNCTION cloudvault_drive_lineage(drive_owner uuid, target uuid)
RETURNS TABLE (id uuid, parent_id uuid, kind drive_item_kind, name text, trashed_at timestamptz, depth integer)
LANGUAGE sql STABLE AS $$
    WITH RECURSIVE lineage AS (
        SELECT d.id, d.parent_id, d.kind, d.name, d.trashed_at, 0 AS depth
        FROM drive_items d
        WHERE d.owner_id = drive_owner AND d.id = target
        UNION ALL
        SELECT p.id, p.parent_id, p.kind, p.name, p.trashed_at, a.depth + 1
        FROM lineage a
        JOIN drive_items p ON p.owner_id = drive_owner AND p.id = a.parent_id
    )
    SELECT a.id, a.parent_id, a.kind, a.name, a.trashed_at, a.depth FROM lineage a
$$;
