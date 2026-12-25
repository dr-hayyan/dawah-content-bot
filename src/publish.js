// Publishing engine: one global queue over the pool, reshuffled when it runs out.
// Every post is a relay (copyMessage) so the source name never appears.
import { all, first, run, getSettings, log } from './db.js';
import { addMinutesIso, nowIso } from './util.js';
import {
  sendMessage, sendPhoto, sendVideo, sendDocument, sendSticker, sendAnimation,
  copyMessage, isChatAdminError, TgError,
} from './tg.js';
import { notifyAdmins } from './notify.js';

export function modeFilter(mode) {
  switch (mode) {
    case 'text':
      return "kind = 'text'";
    case 'media':
      return "kind IN ('photo','video','document','sticker','animation','audio')";
    case 'source':
      return "source = 'channel'";
    default:
      return '1=1';
  }
}

// Take the next item from the queue; when everything was used, reshuffle and start over.
export async function pickItem(env, target) {
  const filter = modeFilter(target.mode || 'mixed');
  let row = await first(
    env,
    `SELECT * FROM items WHERE active = 1 AND consumed = 0 AND ${filter} ORDER BY RANDOM() LIMIT 1`
  );
  if (!row) {
    const left = await first(env, `SELECT COUNT(*) c FROM items WHERE active = 1 AND ${filter}`);
    if (!left || !left.c) return null;
    await run(env, `UPDATE items SET consumed = 0, cycle = cycle + 1 WHERE active = 1 AND ${filter}`);
    row = await first(env, `SELECT * FROM items WHERE active = 1 AND ${filter} ORDER BY RANDOM() LIMIT 1`);
  }
  return row || null;
}

function captionFor(item) {
  const t = (item.text || '').trim();
  if (!t) return undefined;
  return t.length > 1024 ? t.slice(0, 1020) + '…' : t;
}

// Relay an item into a chat. copyMessage keeps the media and drops the source name.
export async function deliver(env, chatId, item) {
  if (item.source_chat && item.source_msg) {
    try {
      return await copyMessage(env, chatId, item.source_chat, item.source_msg);
    } catch (e) {
      if (!item.file_id) throw e;
    }
  }
  const caption = captionFor(item);
  const extra = caption ? { caption } : {};
  switch (item.kind) {
    case 'text':
      return sendMessage(env, chatId, item.text);
    case 'photo':
      return sendPhoto(env, chatId, item.file_id, extra);
    case 'video':
      return sendVideo(env, chatId, item.file_id, extra);
    case 'sticker':
      return sendSticker(env, chatId, item.file_id);
    case 'animation':
      return sendAnimation(env, chatId, item.file_id, extra);
    case 'audio':
      return sendDocument(env, chatId, item.file_id, extra);
    default:
      if (item.file_id) return sendDocument(env, chatId, item.file_id, extra);
      if (item.text) return sendMessage(env, chatId, item.text);
      throw new Error('عنصر غير صالح');
  }
}

export function targetInterval(target, settings) {
  const v = Number(target.interval_minutes || 0);
  if (v > 0) return v;
  const g = Number(settings.interval_minutes || 180);
  return g > 0 ? g : 180;
}

export function nextRunIso(minutes, jitter = true) {
  const delta = jitter ? Math.round(minutes * (Math.random() * 0.2 - 0.1)) : 0;
  return addMinutesIso(nowIso(), Math.max(5, minutes + delta));
}

function inQuietHours(settings) {
  const start = Number(settings.quiet_start || 0);
  const end = Number(settings.quiet_end || 0);
  if (!start && !end) return false;
  if (start === end) return false;
  const hour = new Date(Date.now() + 120 * 60000).getUTCHours();
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

async function dailyCount(env, chatId) {
  const row = await first(
    env,
    `SELECT COUNT(*) c FROM logs WHERE kind='post' AND status='ok' AND chat_id = ? AND ts >= ?`,
    String(chatId),
    new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  );
  return row?.c || 0;
}

export async function postToTarget(env, target, settings, { manual = false } = {}) {
  const item = await pickItem(env, target);
  if (!item) {
    await log(env, 'post', target.chat_id, null, 'empty', 'مفيش محتوى مناسب');
    if (!manual) await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', addMinutesIso(nowIso(), 30), target.chat_id);
    return { ok: false, reason: 'empty' };
  }
  const interval = targetInterval(target, settings);
  try {
    await deliver(env, target.chat_id, item);
    const now = nowIso();
    await run(
      env,
      `UPDATE targets SET last_post_at = ?, last_item_id = ?, next_run_at = ?, fail_count = 0, last_error = NULL WHERE chat_id = ?`,
      now,
      item.id,
      manual ? target.next_run_at || nextRunIso(interval) : nextRunIso(interval),
      target.chat_id
    );
    await run(env, 'UPDATE items SET consumed = 1, use_count = use_count + 1, last_used_at = ? WHERE id = ?', now, item.id);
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
      await notifyAdmins(env, `⚠️ وقفت النشر في «${target.title || target.chat_id}» لأن البوت مش قادر ينشر هناك.\nالسبب: ${desc}\nرجّع البوت أدمن في المكان ده وشغّله من اللوحة.`);
    }
    return { ok: false, reason: 'error', error: desc };
  }
}

export async function runScheduler(env) {
  const settings = await getSettings(env);
  if (settings.publish_enabled !== '1') return { skipped: 'paused' };
  const targets = await all(env, 'SELECT * FROM targets WHERE enabled = 1');
  const srcRows = await all(env, 'SELECT chat_id FROM source_channels');
  const sourceIds = new Set(srcRows.map((r) => String(r.chat_id)));
  const now = nowIso();
  let posted = 0;
  let processed = 0;
  const quiet = inQuietHours(settings);
  for (const t of targets) {
    if (processed >= 20) break;
    if (sourceIds.has(String(t.chat_id))) continue; // the source only feeds, it never gets posts
    if (t.paused_until && t.paused_until > now) continue;
    if (t.next_run_at && t.next_run_at > now) continue;
    processed++;
    if (quiet) {
      await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', addMinutesIso(now, 60), t.chat_id);
      continue;
    }
    const limit = Number(settings.daily_limit || 0);
    if (limit > 0 && (await dailyCount(env, t.chat_id)) >= limit) {
      await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', addMinutesIso(now, 180), t.chat_id);
      continue;
    }
    const res = await postToTarget(env, t, settings);
    if (res.ok) posted++;
  }
  return { posted, processed };
}

// Private motivational messages: one short message, varied, never the same as the last one
export async function runDmScheduler(env) {
  const settings = await getSettings(env);
  if (settings.dm_enabled !== '1') return { skipped: 'paused' };
  const now = nowIso();
  const users = await all(
    env,
    `SELECT * FROM dm_users WHERE enabled = 1 AND blocked = 0 AND (next_run_at IS NULL OR next_run_at <= ?) LIMIT 25`,
    now
  );
  let sent = 0;
  for (const u of users) {
    const dedicated = await first(env, 'SELECT COUNT(*) c FROM dm_items WHERE active = 1');
    const item = dedicated && dedicated.c
      ? await first(env, 'SELECT id, text FROM dm_items WHERE active = 1 ORDER BY use_count ASC, RANDOM() LIMIT 1')
      : await first(
          env,
          `SELECT id, text FROM items WHERE active = 1 AND kind = 'text' AND id != COALESCE(?, -1) ORDER BY use_count ASC, RANDOM() LIMIT 1`,
          u.last_item_id || null
        );
    if (!item || !item.text) {
      await run(env, 'UPDATE dm_users SET next_run_at = ? WHERE user_id = ?', addMinutesIso(now, 60), u.user_id);
      continue;
    }
    const interval = Number(u.interval_minutes || 0) || Number(settings.dm_interval_minutes || 360);
    try {
      await sendMessage(env, u.user_id, item.text);
      if (dedicated && dedicated.c) await run(env, 'UPDATE dm_items SET use_count = use_count + 1, last_used_at = ? WHERE id = ?', now, item.id);
      else await run(env, 'UPDATE items SET use_count = use_count + 1, last_used_at = ? WHERE id = ?', now, item.id);
      await run(env, 'UPDATE dm_users SET last_sent_at = ?, last_item_id = ?, next_run_at = ? WHERE user_id = ?', now, item.id, nextRunIso(interval), u.user_id);
      await log(env, 'dm', String(u.user_id), item.id, 'ok', null);
      sent++;
    } catch (e) {
      const blocked = e instanceof TgError && (e.code === 403 || /blocked|deactivated|not found/i.test(e.description || ''));
      await run(env, 'UPDATE dm_users SET blocked = ?, next_run_at = ? WHERE user_id = ?', blocked ? 1 : 0, addMinutesIso(now, 60), u.user_id);
      await log(env, 'dm', String(u.user_id), item.id, blocked ? 'blocked' : 'error', String(e.message || e));
    }
  }
  return { sent };
}
