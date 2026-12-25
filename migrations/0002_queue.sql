-- Source-driven queue: every item is consumed once per cycle, then the pool reshuffles
ALTER TABLE items ADD COLUMN consumed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN cycle INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dm_users ADD COLUMN last_item_id INTEGER;
CREATE INDEX IF NOT EXISTS items_consumed_idx ON items(active, consumed);
