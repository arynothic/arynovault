CREATE TYPE drive_role AS ENUM ('viewer', 'editor', 'owner');
CREATE TYPE share_audience AS ENUM ('public', 'private');
CREATE TYPE share_scope AS ENUM ('view', 'download');

CREATE TABLE drive_permissions (
    item_id uuid NOT NULL REFERENCES drive_items (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role drive_role NOT NULL CHECK (role <> 'owner'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (item_id, user_id)
);

CREATE INDEX drive_permissions_recipient_idx ON drive_permissions (user_id, item_id);

CREATE TABLE share_links (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    item_id uuid NOT NULL REFERENCES drive_items (id) ON DELETE CASCADE,
    token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[a-f0-9]{64}$'),
    audience share_audience NOT NULL,
    scope share_scope NOT NULL,
    password_hash text,
    expires_at timestamptz,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX share_links_item_created_idx ON share_links (item_id, created_at DESC, id);

CREATE TABLE drive_stars (
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    item_id uuid NOT NULL REFERENCES drive_items (id) ON DELETE CASCADE,
    starred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (user_id, item_id)
);

CREATE INDEX drive_stars_item_idx ON drive_stars (item_id);
INSERT INTO drive_stars (user_id, item_id, starred_at)
SELECT owner_id, id, starred_at FROM drive_items WHERE starred_at IS NOT NULL;
ALTER TABLE drive_items DROP COLUMN starred_at;

ALTER TABLE upload_sessions ADD COLUMN actor_id uuid REFERENCES users (id) ON DELETE RESTRICT;
UPDATE upload_sessions SET actor_id = owner_id;
ALTER TABLE upload_sessions ALTER COLUMN actor_id SET NOT NULL;
ALTER TABLE upload_sessions DROP CONSTRAINT upload_sessions_owner_id_request_id_key;
ALTER TABLE upload_sessions ADD CONSTRAINT upload_sessions_actor_request UNIQUE (actor_id, request_id);

-- The closest grant chooses the role, while the furthest grant marks the visible breadcrumb root.
CREATE FUNCTION cloudvault_drive_access(actor uuid, target uuid)
RETURNS TABLE (owner_id uuid, role drive_role, root_id uuid)
LANGUAGE sql STABLE AS $$
    SELECT item.owner_id, 'owner'::drive_role, NULL::uuid
    FROM drive_items item
    WHERE item.id = target AND item.owner_id = actor
    UNION ALL
    SELECT item.owner_id, nearest.role, nearest.root_id
    FROM drive_items item
    CROSS JOIN LATERAL (
        SELECT permission.role,
            last_value(ancestor.id) OVER (ORDER BY ancestor.depth
                ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS root_id
        FROM cloudvault_drive_lineage(item.owner_id, item.id) ancestor
        JOIN drive_permissions permission ON permission.item_id = ancestor.id AND permission.user_id = actor
        ORDER BY ancestor.depth LIMIT 1
    ) nearest
    WHERE item.id = target AND item.owner_id <> actor
$$;
