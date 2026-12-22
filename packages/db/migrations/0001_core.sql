CREATE TYPE drive_item_kind AS ENUM ('folder', 'file');

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE,
    display_name text NOT NULL,
    password_hash text NOT NULL,
    quota_bytes bigint NOT NULL,
    used_bytes bigint NOT NULL DEFAULT 0,
    reserved_bytes bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT users_normalized_email CHECK (email <> '' AND email = lower(btrim(email))),
    CONSTRAINT users_display_name CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 120),
    CONSTRAINT users_quota CHECK (
        quota_bytes >= 0 AND used_bytes >= 0 AND reserved_bytes >= 0
        AND used_bytes <= quota_bytes AND reserved_bytes <= quota_bytes - used_bytes
    )
);

CREATE TABLE drive_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    parent_id uuid,
    kind drive_item_kind NOT NULL,
    parent_kind drive_item_kind GENERATED ALWAYS AS ('folder'::drive_item_kind) STORED,
    name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    trashed_at timestamptz,
    CONSTRAINT drive_items_parent_target UNIQUE (owner_id, id, kind),
    CONSTRAINT drive_items_parent_folder FOREIGN KEY (owner_id, parent_id, parent_kind)
        REFERENCES drive_items (owner_id, id, kind) ON DELETE RESTRICT,
    CONSTRAINT drive_items_parent_not_self CHECK (parent_id IS DISTINCT FROM id),
    CONSTRAINT drive_items_name CHECK (char_length(btrim(name)) > 0 AND octet_length(name) <= 255)
);

CREATE INDEX drive_items_owner_parent_idx ON drive_items (owner_id, parent_id, parent_kind);
CREATE INDEX drive_items_live_children_idx ON drive_items (owner_id, parent_id, id)
    WHERE trashed_at IS NULL;
