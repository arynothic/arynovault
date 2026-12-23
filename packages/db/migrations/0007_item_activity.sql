CREATE INDEX drive_activity_item_recent_idx
    ON drive_activity (owner_id, item_id, occurred_at DESC, id DESC);
