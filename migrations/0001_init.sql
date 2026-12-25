-- Initial schema for the dawah content bot
CREATE TABLE IF NOT EXISTS admins (
  user_id INTEGER PRIMARY KEY,
  username TEXT,
  name TEXT,
  role TEXT NOT NULL DEFAULT 'admin',
  added_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS targets (
  chat_id TEXT PRIMARY KEY,
  title TEXT,
  type TEXT,
  username TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL DEFAULT 'mixed',
  interval_minutes INTEGER,
  next_run_at TEXT,
  last_post_at TEXT,
  last_item_id INTEGER,
  fail_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  paused_until TEXT,
  added_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  text TEXT,
  file_id TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  source_chat TEXT,
  source_msg INTEGER,
  hash TEXT,
  batch TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  use_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS items_hash_uq ON items(hash);
CREATE INDEX IF NOT EXISTS items_kind_idx ON items(kind, active);

CREATE TABLE IF NOT EXISTS dm_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  hash TEXT,
  batch TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  use_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS dm_items_hash_uq ON dm_items(hash);

CREATE TABLE IF NOT EXISTS dm_users (
  user_id INTEGER PRIMARY KEY,
  name TEXT,
  username TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  blocked INTEGER NOT NULL DEFAULT 0,
  interval_minutes INTEGER,
  next_run_at TEXT,
  last_sent_at TEXT,
  joined_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS source_channels (
  chat_id TEXT PRIMARY KEY,
  title TEXT,
  username TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  transcribe INTEGER NOT NULL DEFAULT 1,
  added_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  kind TEXT,
  chat_id TEXT,
  item_id INTEGER,
  status TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS logs_ts_idx ON logs(ts);

CREATE TABLE IF NOT EXISTS sessions (
  user_id INTEGER PRIMARY KEY,
  state TEXT,
  payload TEXT,
  updated_at TEXT
);
