-- Every place gets its own independent queue, and remembers the last type it posted
CREATE TABLE IF NOT EXISTS target_items (
  target_chat_id TEXT NOT NULL,
  item_id INTEGER NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0,
  cycle INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (target_chat_id, item_id)
);
ALTER TABLE targets ADD COLUMN last_kind TEXT;
