// D1 helpers
import { nowIso } from './util.js';

export async function all(env, sql, ...args) {
  const { results } = await env.DB.prepare(sql).bind(...args).all();
  return results || [];
}
export async function first(env, sql, ...args) {
  return await env.DB.prepare(sql).bind(...args).first();
}
export async function run(env, sql, ...args) {
  return await env.DB.prepare(sql).bind(...args).run();
}

export const DEFAULT_SETTINGS = {
  publish_enabled: '1',
  dm_enabled: '1',
  interval_minutes: '180',
  dm_interval_minutes: '360',
  default_mode: 'mixed',
  transcribe: '1',
  quiet_start: '0',
  quiet_end: '0',
  daily_limit: '0',
  retry_max: '3',
  bot_username: '',
  setup_done: '0',
  pending_admins: '',
  bot_id: '',
};

export async function getSettings(env) {
  const rows = await all(env, 'SELECT key, value FROM settings');
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function getSetting(env, key) {
  const row = await first(env, 'SELECT value FROM settings WHERE key = ?', key);
  if (row) return row.value;
  return DEFAULT_SETTINGS[key] ?? null;
}

export async function setSetting(env, key, value) {
  await run(
    env,
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    String(value)
  );
}

export async function log(env, kind, chat_id, item_id, status, detail) {
  try {
    await run(
      env,
      'INSERT INTO logs (ts, kind, chat_id, item_id, status, detail) VALUES (?, ?, ?, ?, ?, ?)',
      nowIso(),
      kind || null,
      chat_id ? String(chat_id) : null,
      item_id || null,
      status || null,
      detail ? String(detail).slice(0, 500) : null
    );
  } catch (_) { /* logging must never break work */ }
}

export async function isAdmin(env, userId) {
  if (!userId) return false;
  if (String(userId) === String(env.SUPER_ADMIN_ID || '')) return true;
  const row = await first(env, 'SELECT user_id, role FROM admins WHERE user_id = ?', userId);
  return !!row;
}

export async function isOwner(env, userId) {
  if (!userId) return false;
  if (String(userId) === String(env.SUPER_ADMIN_ID || '')) return true;
  const row = await first(env, 'SELECT role FROM admins WHERE user_id = ?', userId);
  return !!row && row.role === 'owner';
}

export async function addAdmin(env, userId, username, name, role = 'admin') {
  await run(
    env,
    `INSERT INTO admins (user_id, username, name, role) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, name = excluded.name, role = excluded.role`,
    userId,
    username || null,
    name || null,
    role
  );
}

export async function getSession(env, userId) {
  const row = await first(env, 'SELECT state, payload FROM sessions WHERE user_id = ?', userId);
  if (!row) return { state: null, payload: {} };
  let payload = {};
  try { payload = JSON.parse(row.payload || '{}'); } catch (_) { payload = {}; }
  return { state: row.state, payload };
}

export async function setSession(env, userId, state, payload = {}) {
  await run(
    env,
    `INSERT INTO sessions (user_id, state, payload, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET state = excluded.state, payload = excluded.payload, updated_at = excluded.updated_at`,
    userId,
    state,
    JSON.stringify(payload),
    nowIso()
  );
}

export async function clearSession(env, userId) {
  await run(env, 'DELETE FROM sessions WHERE user_id = ?', userId);
}

export async function stats(env) {
  const s = {};
  s.text = (await first(env, "SELECT COUNT(*) c FROM items WHERE active=1 AND kind='text'"))?.c || 0;
  s.photo = (await first(env, "SELECT COUNT(*) c FROM items WHERE active=1 AND kind='photo'"))?.c || 0;
  s.video = (await first(env, "SELECT COUNT(*) c FROM items WHERE active=1 AND kind='video'"))?.c || 0;
  s.doc = (await first(env, "SELECT COUNT(*) c FROM items WHERE active=1 AND kind='document'"))?.c || 0;
  s.media = s.photo + s.video + s.doc;
  s.total = (await first(env, 'SELECT COUNT(*) c FROM items WHERE active=1'))?.c || 0;
  s.used = (await first(env, 'SELECT COUNT(*) c FROM items WHERE use_count > 0'))?.c || 0;
  s.targets = (await first(env, 'SELECT COUNT(*) c FROM targets'))?.c || 0;
  s.targets_on = (await first(env, 'SELECT COUNT(*) c FROM targets WHERE enabled=1'))?.c || 0;
  s.sources = (await first(env, 'SELECT COUNT(*) c FROM source_channels'))?.c || 0;
  s.dm_items = (await first(env, 'SELECT COUNT(*) c FROM dm_items WHERE active=1'))?.c || 0;
  s.dm_users = (await first(env, 'SELECT COUNT(*) c FROM dm_users WHERE blocked=0'))?.c || 0;
  s.admins = (await first(env, 'SELECT COUNT(*) c FROM admins'))?.c || 0;
  s.posts = (await first(env, "SELECT COUNT(*) c FROM logs WHERE kind='post' AND status='ok'"))?.c || 0;
  s.dm_sent = (await first(env, "SELECT COUNT(*) c FROM logs WHERE kind='dm' AND status='ok'"))?.c || 0;
  s.last_post = (await first(env, "SELECT ts FROM logs WHERE kind='post' AND status='ok' ORDER BY id DESC LIMIT 1"))?.ts || null;
  return s;
}
