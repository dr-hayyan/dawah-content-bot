// Publishing engine: picks a different random item for every target and posts it
import { all, first, run, getSettings, log, setSetting } from './db.js';
import { addMinutesIso, nowIso, randomInt, humanInterval, fmtTime } from './util.js';
import { sendMessage, sendPhoto, sendVideo, sendDocument, copyMessage, isChatAdminError, TgError } from './tg.js';
import { notifyAdmins } from './notify.js';

export function modeFilter(mode) {
  switch (mode) {
    case 'text':
      return "kind = 'text'";
    case 'media':
      return "kind IN ('photo','video','document')";
    case 'source':
      return "source = 'channel'";
    default:
      return '1=1';
  }
}

export async function pickItem(env, target) {
  const filter = modeFilter(target.mode || 'mixed');
  const row = await first(
    env,
    `SELECT * FROM items
     WHERE active = 1 AND ${filter} AND id != COALESCE(?, -1)
     ORDER BY use_count ASC, RANDOM() LIMIT 1`,
    target.last_item_id || null
  );
  if (row) return row;
  // nothing left after excluding the last one: allow a repeat
  return await first(env, `SELECT * FROM items WHERE active = 1 AND ${filter} ORDER BY use_count ASC, RANDOM() LIMIT 1`);
}

function captionFor(item) {
  const t = (item.text || '').trim();
  if (!t) return undefined;
  return t.length > 1024 ? t.slice(0, 1020) + '…' : t;
}

export async function deliver(env, chatId, item) {
  const caption = captionFor(item);
  const extra = caption ? { caption } : {};
  if (item.kind === 'text') {
    return sendMessage(env, chatId, item.text);
  }
  // posts pulled from a source channel are copied so the source is never shown
  if (item.source === 'channel' && item.source_chat && item.source_msg) {
    try {
      return await copyMessage(env, chatId, item.source_chat, item.source_msg);
    } catch (e) {
      if (!item.file_id) throw e;
    }
  }
  if (item.kind === 'photo') return sendPhoto(env, chatId, item.file_id, extra);
  if (item.kind === 'video') return sendVideo(env, chatId, item.file_id, extra);
  if (item.kind === 'document') return sendDocument(env, chatId, item.file_id, extra);
  if (item.file_id) return sendDocument(env, chatId, item.file_id, extra);
  throw new Error('عنصر غير صالح');
}

export function targetInterval(target, settings) {
  const v = Number(target.interval_minutes || 0);
  if (v > 0) return v;
  const g = Number(settings.interval_minutes || 180);
  return g > 0 ? g : 180;
}

export function nextRunIso(minutes, jitter = true) {
  const base = minutes;
  const delta = jitter ? Math.round(base * (Math.random() * 0.3 - 0.15)) : 0;
  return addMinutesIso(nowIso(), Math.max(5, base + delta));
}

function inQuietHours(settings) {
  const start = Number(settings.quiet_start || 0);
  const end = Number(settings.quiet_end || 0);
  if (!start && !end) return false;
  const offset = Number(env_offset());
  const hour = new Date(Date.now() + offset * 60000).getUTCHours();
  if (start === end) return false;
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

function env_offset() {
  return 120; // Africa/Cairo (UTC+2)
}

async function dailyCount(env, chatId) {
  const row = await first(
    env,
    `SELECT COUNT(*) c FROM logs
     WHERE kind='post' AND status='ok' AND chat_id = ? AND ts >= ?`,
    String(chatId),
    new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  );
  return row?.c || 0;
}

// Post one item to one target, then reschedule it
export async function postToTarget(env, target, settings, { manual = false } = {}) {
  const item = await pickItem(env, target);
  if (!item) {
    await log(env, 'post', target.chat_id, null, 'empty', 'مفيش محتوى مناسب');
    if (!manual) {
      await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', addMinutesIso(nowIso(), 30), target.chat_id);
    }
    return { ok: false, reason: 'empty' };
  }
  const interval = targetInterval(target, settings);
  try {
    await deliver(env, target.chat_id, item);
    const now = nowIso();
    await run(
      env,
      `UPDATE targets SET last_post_at = ?, last_item_id = ?, next_run_at = ?, fail_count = 0, last_error = NULL
       WHERE chat_id = ?`,
      now,
      item.id,
      manual ? target.next_run_at || nextRunIso(interval) : nextRunIso(interval),
      target.chat_id
    );
    await run(env, 'UPDATE items SET use_count = use_count + 1, last_used_at = ? WHERE id = ?', now, item.id);
    await log(env, 'post', target.chat_id, item.id, 'ok', item.kind);
    return { ok: true, item };
  } catch (e) {
    const now = nowIso();
    const desc = e instanceof TgError ? `${e.code} ${e.description}` : String(e.message || e);
    if (e instanceof TgError && e.code === 429) {
      const waitMin = Math.max(1, Math.ceil((e.retryAfter || 30) / 60));
      await run(env, 'UPDATE targets SET paused_until = ? WHERE chat_id = ?', addMinutesIso(now, waitMin), target.chat_id);
      await log(env, 'post', target.chat_id, item.id, 'rate_limit', desc);
      return { ok: false, reason: 'rate_limit' };
    }
    const fail = (target.fail_count || 0) + 1;
    const dead = isChatAdminError(e) && fail >= 3;
    await run(
      env,
      'UPDATE targets SET fail_count = ?, last_error = ?, enabled = ?, next_run_at = ? WHERE chat_id = ?',
      fail,
      desc,
      dead ? 0 : target.enabled,
      addMinutesIso(now, 10),
      target.chat_id
    );
    await log(env, 'post', target.chat_id, item.id, dead ? 'disabled' : 'error', desc);
    if (dead) {
      await notifyAdmins(
        env,
        `⚠️ وقفت النشر في «${target.title || target.chat_id}» لأن البوت مش قادر ينشر هناك.\nالسبب: ${desc}\nرجّع البوت أدمن في المكان ده وبعدين شغّله من اللوحة.`
      );
    }
    return { ok: false, reason: 'error', error: desc };
  }
}

// Cron entry point: everything that is due right now
export async function runScheduler(env) {
  const settings = await getSettings(env);
  if (settings.publish_enabled !== '1') return { skipped: 'paused' };
  const targets = await all(env, 'SELECT * FROM targets WHERE enabled = 1');
  const now = nowIso();
  let posted = 0;
  let processed = 0;
  const quiet = inQuietHours(settings);
  for (const t of targets) {
    if (processed >= 20) break;
    if (t.paused_until && t.paused_until > now) continue;
    if (t.next_run_at && t.next_run_at > now) continue;
    processed++;
    if (quiet) {
      await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', addMinutesIso(now, 60), t.chat_id);
      continue;
    }
    const limit = Number(settings.daily_limit || 0);
    if (limit > 0) {
      const c = await dailyCount(env, t.chat_id);
      if (c >= limit) {
        await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', addMinutesIso(now, 180), t.chat_id);
        continue;
      }
    }
    const res = await postToTarget(env, t, settings);
    if (res.ok) posted++;
  }
  return { posted, processed };
}

export async function runDmScheduler(env) {
  const settings = await getSettings(env);
  if (settings.dm_enabled !== '1') return { skipped: 'paused' };
  const now = nowIso();
  const users = await all(
    env,
    `SELECT * FROM dm_users
     WHERE enabled = 1 AND blocked = 0 AND (next_run_at IS NULL OR next_run_at <= ?) LIMIT 25`,
    now
  );
  let sent = 0;
  for (const u of users) {
    const item = await first(
      env,
      'SELECT * FROM dm_items WHERE active = 1 ORDER BY use_count ASC, RANDOM() LIMIT 1'
    );
    if (!item) {
      await run(env, 'UPDATE dm_users SET next_run_at = ? WHERE user_id = ?', addMinutesIso(now, 60), u.user_id);
      continue;
    }
    const interval = Number(u.interval_minutes || 0) || Number(settings.dm_interval_minutes || 360);
    try {
      await sendMessage(env, u.user_id, item.text);
      await run(env, 'UPDATE dm_items SET use_count = use_count + 1, last_used_at = ? WHERE id = ?', now, item.id);
      await run(env, 'UPDATE dm_users SET last_sent_at = ?, next_run_at = ? WHERE user_id = ?', now, nextRunIso(interval), u.user_id);
      await log(env, 'dm', String(u.user_id), item.id, 'ok', null);
      sent++;
    } catch (e) {
      const blocked = e instanceof TgError && (e.code === 403 || /blocked|deactivated|not found/i.test(e.description || ''));
      await run(
        env,
        'UPDATE dm_users SET blocked = ?, next_run_at = ? WHERE user_id = ?',
        blocked ? 1 : 0,
        addMinutesIso(now, 60),
        u.user_id
      );
      await log(env, 'dm', String(u.user_id), item.id, blocked ? 'blocked' : 'error', String(e.message || e));
    }
  }
  return { sent };
}
