// Publishing engine: one global queue over the pool, reshuffled when it runs out.
// Every post is a relay (copyMessage) so the source name never appears.
import { all, first, run, getSettings, log } from './db.js';
import { addMinutesIso, nowIso } from './util.js';
import {
  sendMessage, sendPhoto, sendVideo, sendDocument, sendSticker, sendAnimation, sendAudio,
  copyMessage, isChatAdminError, TgError,
} from './tg.js';
import { notifyAdmins } from './notify.js';

export function modeFilter(mode, alias = 'i') {
  switch (mode) {
    case 'text':
      return `${alias}.kind = 'text'`;
    case 'media':
      return `${alias}.kind IN ('photo','video','document','sticker','animation','audio')`;
    case 'source':
      return `${alias}.source = 'channel'`;
    default:
      return '1=1';
  }
}

// Every place has its own queue over the WHOLE source pool: an item is used once per place per cycle,
// then everything reshuffles. Types rotate hard: the next post never repeats the previous type
// unless that is literally the only type available.
export async function pickItem(env, target) {
  const filter = modeFilter(target.mode || 'mixed', 'i');
  const t = String(target.chat_id);
  const last = target.last_kind || '';
  const unconsumed = '(ti.consumed IS NULL OR ti.consumed = 0)';
  const sql = (cond, order = 'RANDOM()') =>
    `SELECT i.* FROM items i
       LEFT JOIN target_items ti ON ti.item_id = i.id AND ti.target_chat_id = ?
     WHERE i.active = 1 AND ${cond} AND ${filter}
     ORDER BY ${order} LIMIT 1`;

  // 1) next item in the queue whose type differs from the last one posted here
  let row = await first(env, sql(`${unconsumed} AND i.kind != ?`), t, last);
  // 2) a different type is still better than repeating a type, even if that item was used this cycle
  if (!row) row = await first(env, sql('i.kind != ?', 'i.use_count ASC, RANDOM()'), t, last);
  // 3) nothing of another type exists: fall back to the queue
  if (!row) row = await first(env, sql(unconsumed), t);

  if (!row) {
    const left = await first(env, `SELECT COUNT(*) c FROM items i WHERE i.active = 1 AND ${filter}`);
    if (!left || !left.c) return null;
    // the place finished the whole pool: reshuffle its queue and start again
    await run(env, 'UPDATE target_items SET consumed = 0, cycle = cycle + 1 WHERE target_chat_id = ?', t);
    row = await first(env, sql(`${unconsumed} AND i.kind != ?`), t, last);
    if (!row) row = await first(env, sql(unconsumed), t);
    if (!row) row = await first(env, sql('1=1'), t);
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
  // a text item is published as its own message, one quote at a time
  if (item.kind === 'text') {
    let text = (item.text || '').trim();
    if (text.includes('||')) text = text.split('||')[0].trim(); // never publish a bundle of quotes
    if (!text) throw new Error('نص فاضي');
    return sendMessage(env, chatId, text);
  }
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
      return sendAudio(env, chatId, item.file_id, extra);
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

// The chosen interval is a hard MINIMUM. The only randomness is extra delay (0..+30 minutes,
// a quarter of shorter intervals), so a place can post later than the interval, never earlier.
export function nextRunIso(minutes, fromIso = null, jitter = true) {
  const base = Number(minutes) || 180;
  const spread = Math.min(30, Math.max(5, Math.round(base * 0.25)));
  const extra = jitter ? Math.round(Math.random() * spread) : 0;
  const anchor = fromIso ? new Date(fromIso).getTime() : Date.now();
  // interval counted from the last real post; never in the past; randomness only adds delay
  const earliest = Math.max(Date.now(), anchor + base * 60000) + extra * 60000;
  return new Date(earliest).toISOString();
}

// Atomically take a due place. D1 serialises writes, so when several cron invocations race,
// exactly one of them wins the claim and only that one posts.
export async function claimTarget(env, target, provisionalNextIso) {
  try {
    const res = await run(
      env,
      'UPDATE targets SET next_run_at = ? WHERE chat_id = ? AND (next_run_at IS NULL OR next_run_at <= ?)',
      provisionalNextIso,
      target.chat_id,
      nowIso()
    );
    return (res?.meta?.changes || 0) === 1;
  } catch (e) {
    // D1 write limit reached or transient error: skip this place, never crash the tick
    return false;
  }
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

// keep two days of logs: one small delete per day instead of unbounded growth
async function pruneLogs(env) {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const last = await first(env, "SELECT value FROM settings WHERE key = 'last_prune'");
    if (last && last.value === today) return;
    await run(env, 'DELETE FROM logs WHERE ts < ?', new Date(Date.now() - 2 * 86400000).toISOString());
    await run(env, "INSERT INTO settings (key, value) VALUES ('last_prune', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", today);
  } catch (_) { /* never break publishing over housekeeping */ }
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
    // nothing to publish: no log row (writes are precious), just look again later
    if (!manual) await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', addMinutesIso(nowIso(), 30), target.chat_id);
    return { ok: false, reason: 'empty' };
  }
  const interval = targetInterval(target, settings);
  try {
    const sent = await deliver(env, target.chat_id, item);
    const now = nowIso();
    const nextIso = manual ? target.next_run_at || nextRunIso(interval, now) : nextRunIso(interval, now);
    // one merged write for the place (schedule + cursor + type + health), one for the item, one for its queue row
    await run(
      env,
      `UPDATE targets SET last_post_at = ?, last_item_id = ?, next_run_at = ?, last_kind = ?, fail_count = 0, last_error = NULL
       WHERE chat_id = ?`,
      now,
      item.id,
      nextIso,
      item.kind,
      target.chat_id
    );
    await run(env, 'UPDATE items SET consumed = 1, use_count = use_count + 1, last_used_at = ? WHERE id = ?', now, item.id);
    await run(
      env,
      `INSERT INTO target_items (target_chat_id, item_id, consumed, cycle) VALUES (?, ?, 1, 0)
       ON CONFLICT(target_chat_id, item_id) DO UPDATE SET consumed = 1`,
      String(target.chat_id),
      item.id
    );
    await log(env, 'post', target.chat_id, item.id, 'ok', `${item.kind}#${sent?.message_id || ''}`);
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

export async function runScheduler(env, opts = {}) {
  const settings = await getSettings(env);
  if (!opts.dry) await pruneLogs(env);
  if (settings.publish_enabled !== '1') return { skipped: 'paused' };
  const targets = await all(env, 'SELECT * FROM targets WHERE enabled = 1');
  const srcRows = await all(env, 'SELECT chat_id FROM source_channels');
  const sourceIds = new Set(srcRows.map((r) => String(r.chat_id)));
  const now = nowIso();
  let posted = 0;
  let processed = 0;
  let postedThisTick = 0;
  const plan = [];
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
    // one post per cron tick: the rest of the due places move a few minutes later,
    // so no two places ever publish in the same minute
    if (postedThisTick > 0) {
      await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', addMinutesIso(now, 1 + Math.floor(Math.random() * 6)), t.chat_id);
      continue;
    }
    const interval = targetInterval(t, settings);
    const lastMs = t.last_post_at ? new Date(t.last_post_at).getTime() : 0;
    if (opts.dry) {
      const item = await pickItem(env, t);
      plan.push({ chat_id: t.chat_id, title: t.title, interval, last_post_at: t.last_post_at, next_run_at: t.next_run_at, would_post: item ? `${item.id}:${item.kind}` : null, blocked_by_interval: !!(lastMs && Date.now() - lastMs < interval * 60000) });
      continue;
    }
    // hard rule: never post before the full interval has passed since the last real post
    if (lastMs && Date.now() - lastMs < interval * 60000) {
      await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', nextRunIso(interval, t.last_post_at), t.chat_id);
      continue;
    }
    // claim the place so a second cron invocation cannot post it at the same time
    if (!(await claimTarget(env, t, nextRunIso(interval)))) continue;
    const res = await postToTarget(env, t, settings);
    if (res.ok) { posted++; postedThisTick++; }
  }
  return opts.dry ? { plan } : { posted, processed };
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
