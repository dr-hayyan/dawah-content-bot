// Remaining panel sections + the wizard flows (texts, files, admins, source channel)
import {
  all, first, run, getSettings, setSetting, stats, isAdmin, isOwner, addAdmin,
  getSession, setSession, clearSession, log,
} from './db.js';
import * as ui from './ui.js';
import { sendMessage, getChat, getChatMember, sendDocumentData } from './tg.js';
import { addItems, ingestUploadedFile, ingestChannelPost, splitPlainText, batchId } from './content.js';
import { postToTarget, nextRunIso } from './publish.js';
import { clip, nowIso, addMinutesIso, humanInterval, fmtAgo } from './util.js';
import { edit, reply, replyHtml, screenHome, screenContent, screenSched, screenSource, screenDm, screenAdmins, screenDb, screenSettings, screenTargets, screenItemList } from './panel.js';

export async function handleMoreCallbacks(env, cq, ctx) {
  const { userId, chatId, messageId, settings } = ctx;
  const data = cq.data || '';
  const [a, b, c] = data.split(':');

  // ---------- schedule ----------
  if (data === 's:pub') {
    const next = settings.publish_enabled === '1' ? '0' : '1';
    await setSetting(env, 'publish_enabled', next);
    if (next === '1') {
      // resume without breaking the interval: each place keeps its own last-post + interval
      const targets = await all(env, 'SELECT * FROM targets WHERE enabled = 1');
      for (const t of targets) {
        const iv = Number(t.interval_minutes || 0) || Number(settings.interval_minutes || 180);
        await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', nextRunIso(iv, t.last_post_at || null), t.chat_id);
      }
    }
    return screenSched(env, chatId, messageId);
  }
  if (data === 's:int') return edit(env, chatId, messageId, '⏱ الفاصل الافتراضي لكل الأماكن:', ui.intervalKb('si'));
  if (a === 'si') {
    if (b === 'custom') {
      await setSession(env, userId, 'set_default_interval', {});
      return reply(env, chatId, '✏️ اكتب عدد الدقايق (مثال: 150 يعني ساعتين ونص).');
    }
    const minutes = Number(b) || 180;
    await setSetting(env, 'interval_minutes', minutes);
    // applies live to every place that follows the default interval
    const targets = await all(env, 'SELECT * FROM targets WHERE interval_minutes IS NULL');
    for (const t of targets) {
      await run(env, 'UPDATE targets SET next_run_at = ? WHERE chat_id = ?', nextRunIso(minutes, t.last_post_at || null), t.chat_id);
    }
    return screenSched(env, chatId, messageId);
  }
  if (data === 's:quiet') {
    await setSession(env, userId, 'set_quiet', {});
    return replyHtml(env, chatId, [
      '🌙 <b>ساعات الهدوء</b>',
      '',
      'اكتب الفترة اللي مش عايز ينشر فيها، بالشكل: <code>23-6</code>',
      'يعني من 11 بالليل لـ 6 الصبح.',
      'ولو عايز تلغيها اكتب <code>0</code>.',
    ].join('\n'));
  }
  if (data === 's:limit') {
    await setSession(env, userId, 'set_limit', {});
    return replyHtml(env, chatId, '🔢 اكتب أقصى عدد منشورات في اليوم لكل مكان (مثال: 8)، أو <code>0</code> لإلغاء الحد.');
  }
  if (data === 's:testall') {
    const targets = await all(env, 'SELECT * FROM targets WHERE enabled = 1');
    if (!targets.length) return reply(env, chatId, 'مفيش أماكن مسجلة.');
    let ok = 0;
    for (const t of targets) {
      const res = await postToTarget(env, t, settings, { manual: true });
      if (res.ok) ok++;
    }
    return reply(env, chatId, `🚀 اتنشر في ${ok} من ${targets.length} مكان.`);
  }

  // ---------- source channel ----------
  if (data === 'src:set') {
    await setSession(env, userId, 'set_source', {});
    return replyHtml(env, chatId, [
      '🗂 <b>تعيين قناة المصدر</b>',
      '',
      'ابعت يوزر القناة (مثال <code>@mychannel</code>) أو حوّل لي منشور منها.',
      '',
      '⚠️ لازم البوت يكون <b>أدمن في القناة</b> الأول، وإلا مش هيقدر يقرأ منها.',
    ].join('\n'));
  }
  if (a === 'src' && b === 'del') {
    await run(env, 'DELETE FROM source_channels WHERE chat_id = ?', c);
    return screenSource(env, chatId, messageId);
  }
  if (a === 'src' && b === 'tg') {
    await run(env, 'UPDATE source_channels SET enabled = 1 - enabled WHERE chat_id = ?', c);
    return screenSource(env, chatId, messageId);
  }

  // ---------- private messages ----------
  if (data === 'dm:on') {
    await setSetting(env, 'dm_enabled', settings.dm_enabled === '1' ? '0' : '1');
    return screenDm(env, chatId, messageId);
  }
  if (data === 'dm:int') return edit(env, chatId, messageId, '⏱ فاصل رسائل الخاص:', ui.intervalKb('dmi'));
  if (a === 'dmi') {
    if (b === 'custom') {
      await setSession(env, userId, 'set_dm_interval', {});
      return reply(env, chatId, '✏️ اكتب عدد الدقايق بين كل رسالة خاص والتانية.');
    }
    await setSetting(env, 'dm_interval_minutes', Number(b) || 360);
    return screenDm(env, chatId, messageId);
  }
  if (data === 'dm:add') {
    await setSession(env, userId, 'add_dm_text', {});
    return replyHtml(env, chatId, [
      '➕ <b>نصوص الخاص</b>',
      '',
      'ابعت النصوص التحفيزية اللي تتبعت على الخاص — افصل بين كل نص والتاني بـ <code>||</code>',
      'دي منفصلة تمامًا عن محتوى القنوات.',
      '',
      '/تم لما تخلص.',
    ].join('\n'));
  }
  if (data === 'dm:file') {
    await setSession(env, userId, 'add_dm_file', {});
    return reply(env, chatId, '📄 ابعت ملف txt لنصوص الخاص.');
  }
  if (a === 'dm' && b === 'list') return screenDmList(env, chatId, messageId, Number(c || 0));
  if (data === 'dm:users') {
    const users = await all(env, 'SELECT * FROM dm_users ORDER BY joined_at DESC LIMIT 30');
    const lines = [`👥 <b>مشتركين الخاص</b> — ${users.length}`, ''];
    for (const u of users) lines.push(`• ${u.name || 'بدون اسم'}${u.username ? ' @' + u.username : ''}${u.blocked ? ' (قافل البوت)' : ''}`);
    if (!users.length) lines.push('لسه محدش فتح البوت.');
    return reply(env, chatId, lines.join('\n'));
  }
  if (data === 'dm:try') {
    const item = await first(env, 'SELECT * FROM dm_items WHERE active = 1 ORDER BY use_count ASC, RANDOM() LIMIT 1');
    if (!item) return reply(env, chatId, 'مفيش نصوص خاص لسه. ضيفها الأول.');
    await sendMessage(env, chatId, `🧪 تجربة رسالة الخاص:\n\n${item.text}`);
    return reply(env, chatId, '✅ اتبعتت.');
  }
  if (data === 'dm:clear') {
    await run(env, "DELETE FROM dm_items");
    return reply(env, chatId, '🗑 اتمسحت نصوص الخاص.');
  }

  // ---------- admins ----------
  if (data === 'a:add') {
    await setSession(env, userId, 'add_admin', {});
    return replyHtml(env, chatId, [
      '👤 <b>إضافة أدمن</b>',
      '',
      'ابعت الآي دي الرقمي بتاعه (مثال <code>123456789</code>)، أو حوّل لي رسالة منه.',
      'وتقدر تبعت <code>@username</code> لو حسابه عام.',
      '',
      '/cancel للإلغاء.',
    ].join('\n'));
  }
  if (a === 'a' && b === 'del') {
    if (!(await isOwner(env, userId))) return reply(env, chatId, 'إزالة الأدمنز للمالك بس.');
    if (String(c) === String(env.SUPER_ADMIN_ID)) return reply(env, chatId, 'ده المالك، مش هينفع يتمسح.');
    await run(env, 'DELETE FROM admins WHERE user_id = ?', Number(c));
    return screenAdmins(env, chatId, messageId);
  }

  // ---------- database ----------
  if (data === 'db:logs') {
    const rows = await all(env, 'SELECT * FROM logs ORDER BY id DESC LIMIT 15');
    const lines = ['🧾 <b>آخر العمليات</b>', ''];
    for (const r of rows) {
      const t = r.ts ? r.ts.slice(11, 16) : '';
      lines.push(`${t} · ${r.kind || ''} ${r.status || ''} ${r.chat_id ? '· ' + clip(r.chat_id, 16) : ''}${r.detail ? ' · ' + clip(r.detail, 40) : ''}`);
    }
    if (!rows.length) lines.push('مفيش سجلات.');
    return reply(env, chatId, lines.join('\n'));
  }
  if (data === 'db:clean') {
    const res = await run(env, "DELETE FROM logs WHERE ts < ?", new Date(Date.now() - 14 * 86400000).toISOString());
    return reply(env, chatId, `🧹 اتحذف ${res.meta?.changes || 0} سجل أقدم من أسبوعين.`);
  }
  if (data === 'db:export') {
    const dump = {
      exported_at: nowIso(),
      settings: await all(env, 'SELECT key, value FROM settings'),
      admins: await all(env, 'SELECT * FROM admins'),
      targets: await all(env, 'SELECT * FROM targets'),
      items: await all(env, 'SELECT id, kind, text, file_id, source, source_chat, source_msg, active, use_count, created_at FROM items'),
      dm_items: await all(env, 'SELECT id, text, active, use_count FROM dm_items'),
      dm_users: await all(env, 'SELECT user_id, name, username, enabled, blocked FROM dm_users'),
      source_channels: await all(env, 'SELECT * FROM source_channels'),
    };
    const name = `dawah-bot-backup-${new Date().toISOString().slice(0, 10)}.json`;
    await sendDocumentData(env, chatId, JSON.stringify(dump, null, 1), name);
    return reply(env, chatId, '📤 النسخة الاحتياطية اتبعتت فوق.');
  }

  // ---------- settings ----------
  if (data === 'st:mode') return edit(env, chatId, messageId, '🎚 الوضع الافتراضي للأماكن الجديدة:', ui.modeKb('stm'));
  if (a === 'stm') {
    await setSetting(env, 'default_mode', b);
    return screenSettings(env, chatId, messageId);
  }
  if (data === 'st:retry') {
    await setSession(env, userId, 'set_retry', {});
    return reply(env, chatId, '🔁 اكتب عدد المرات اللي البوت يحاول فيها قبل ما يوقف مكان فيه مشكلة (مثال: 3).');
  }
  return null;
}

async function screenDmList(env, chatId, messageId, page) {
  const per = 6;
  const total = (await first(env, 'SELECT COUNT(*) c FROM dm_items'))?.c || 0;
  const rows = await all(env, 'SELECT * FROM dm_items ORDER BY id DESC LIMIT ? OFFSET ?', per, page * per);
  const lines = [`📋 <b>نصوص الخاص</b> — ${total} نص`, ''];
  for (const r of rows) lines.push(`• ${clip(r.text, 60)}`);
  if (!rows.length) lines.push('مفيش نصوص.');
  const kbRows = [];
  const nav = [];
  if (page > 0) nav.push(ui.btn('⬅️ السابق', `dm:list:${page - 1}`));
  if ((page + 1) * per < total) nav.push(ui.btn('التالي ➡️', `dm:list:${page + 1}`));
  if (nav.length) kbRows.push(nav);
  kbRows.push([ui.btn('⬅️ رجوع', 'm:dm')]);
  return edit(env, chatId, messageId, lines.join('\n'), ui.kb(kbRows));
}

// ---------------- text flows ----------------
export async function handleAdminText(env, msg, session) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = msg.text || '';
  const state = session.state;

  if (state === 'add_text') {
    const items = splitPlainText(text).map((t) => ({ kind: 'text', text: t }));
    const batch = batchId();
    const res = await addItems(env, items, { source: 'manual', batch });
    await setSetting(env, 'last_batch', batch);
    const s = await stats(env);
    return reply(env, chatId, `✅ اتضاف ${res.added} نص${res.dupes ? ` · ${res.dupes} مكرر اتجاهل` : ''}${res.tooLong ? ` · ${res.tooLong} نص طويل زيادة` : ''}.\nإجمالي النصوص: ${s.text}\n\nكمّل أو اكتب /تم.`);
  }
  if (state === 'add_dm_text') {
    const items = splitPlainText(text).map((t) => ({ kind: 'text', text: t }));
    const batch = batchId();
    const res = await addItems(env, items, { batch, table: 'dm_items' });
    return reply(env, chatId, `✅ اتضاف ${res.added} نص للخاص${res.dupes ? ` · ${res.dupes} مكرر` : ''}.\nكمّل أو /تم.`);
  }
  if (state === 'add_admin') {
    let targetId = null;
    let name = null;
    let username = null;
    if (msg.forward_from) {
      targetId = msg.forward_from.id;
      name = [msg.forward_from.first_name, msg.forward_from.last_name].filter(Boolean).join(' ');
      username = msg.forward_from.username;
    } else if (msg.forward_origin?.sender_user) {
      const u = msg.forward_origin.sender_user;
      targetId = u.id;
      name = [u.first_name, u.last_name].filter(Boolean).join(' ');
      username = u.username;
    } else if (/^\d{5,}$/.test(text.trim())) {
      targetId = Number(text.trim());
    } else if (text.trim().startsWith('@')) {
      try {
        const chat = await getChat(env, text.trim());
        targetId = chat.id;
        name = chat.title || chat.first_name;
        username = chat.username;
      } catch (e) {
        return reply(env, chatId, 'مش لاقي الحساب ده. ابعت الآي دي الرقمي أو حوّل رسالة منه.');
      }
    }
    if (!targetId) return reply(env, chatId, 'محتاج الآي دي الرقمي أو تحويل رسالة من الشخص.');
    await addAdmin(env, targetId, username, name, 'admin');
    await clearSession(env, userId);
    await reply(env, chatId, `✅ اتضاف أدمن: ${name || targetId}${username ? ' @' + username : ''}`);
    return screenAdmins(env, chatId, null);
  }
  if (state === 'set_source') {
    let chat = null;
    const origin = msg.forward_origin?.chat || msg.forward_from_chat;
    try {
      if (origin) chat = await getChat(env, origin.id);
      else chat = await getChat(env, text.trim());
    } catch (e) {
      return reply(env, chatId, 'مش لاقي القناة. اتأكد من اليوزر أو حوّل منشور منها.');
    }
    if (chat.type !== 'channel' && chat.type !== 'supergroup' && chat.type !== 'group') {
      return reply(env, chatId, 'ده مش قناة ولا جروب.');
    }
    let member = null;
    try {
      member = await getChatMember(env, chat.id, env.BOT_ID);
    } catch (e) {
      member = null;
    }
    const ok = member && ['administrator', 'creator'].includes(member.status);
    await run(
      env,
      `INSERT INTO source_channels (chat_id, title, username, enabled, transcribe)
       VALUES (?, ?, ?, 1, 1)
       ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title, username = excluded.username, enabled = 1`,
      String(chat.id),
      chat.title || String(chat.id),
      chat.username || null
    );
    await clearSession(env, userId);
    await reply(env, chatId, ok
      ? `✅ اتحددت قناة المصدر: ${chat.title}\nمن دلوقتي أي منشور جديد فيها هيتخزن وينشر بدون اسم القناة.`
      : `⚠️ سجلت القناة (${chat.title}) بس البوت مش أدمن فيها.\nضيفه أدمن هناك عشان يقدر يقرأ المنشورات.`);
    return screenSource(env, chatId, null);
  }
  if (state === 'set_default_interval' || state === 'set_target_interval' || state === 'set_dm_interval' || state === 'set_retry' || state === 'set_limit') {
    const n = Number(text.trim());
    if (!Number.isFinite(n) || n < 0) return reply(env, chatId, 'اكتب رقم صحيح.');
    if (state === 'set_default_interval') {
      await setSetting(env, 'interval_minutes', Math.max(5, n));
      await clearSession(env, userId);
      return screenSched(env, chatId, null);
    }
    if (state === 'set_target_interval') {
      const targetId = session.payload?.chatId;
      await run(env, 'UPDATE targets SET interval_minutes = ?, next_run_at = ? WHERE chat_id = ?', Math.max(5, n), nextRunIso(Math.max(5, n)), String(targetId));
      await clearSession(env, userId);
      return reply(env, chatId, `✅ الفاصل بقى ${humanInterval(n)}.`);
    }
    if (state === 'set_dm_interval') {
      await setSetting(env, 'dm_interval_minutes', Math.max(5, n));
      await clearSession(env, userId);
      return screenDm(env, chatId, null);
    }
    if (state === 'set_retry') {
      await setSetting(env, 'retry_max', Math.max(1, n));
      await clearSession(env, userId);
      return screenSettings(env, chatId, null);
    }
    if (state === 'set_limit') {
      await setSetting(env, 'daily_limit', Math.max(0, n));
      await clearSession(env, userId);
      return screenSched(env, chatId, null);
    }
  }
  if (state === 'set_quiet') {
    const t = text.trim();
    if (t === '0') {
      await setSetting(env, 'quiet_start', '0');
      await setSetting(env, 'quiet_end', '0');
      await clearSession(env, userId);
      return reply(env, chatId, '✅ اتلغت ساعات الهدوء.');
    }
    const m = t.match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
    if (!m) return reply(env, chatId, 'الشكل غلط. اكتب مثلًا: 23-6');
    await setSetting(env, 'quiet_start', Number(m[1]) % 24);
    await setSetting(env, 'quiet_end', Number(m[2]) % 24);
    await clearSession(env, userId);
    return reply(env, chatId, `✅ ساعات الهدوء: من ${Number(m[1]) % 24} لـ ${Number(m[2]) % 24}.`);
  }
  return null;
}

// ---------------- media flows ----------------
export async function handleAdminMedia(env, msg, session) {
  const chatId = msg.chat.id;
  const state = session.state;

  // a post forwarded to the bot by an admin is queued exactly like a source-channel post
  const origin = msg.forward_origin?.chat || msg.forward_from_chat;
  if (origin) {
    const pseudo = {
      chat: { id: chatId },
      message_id: msg.message_id,
      text: msg.text || '',
      caption: msg.caption || '',
      photo: msg.photo,
      video: msg.video,
      document: msg.document,
      audio: msg.audio,
      voice: msg.voice,
      sticker: msg.sticker,
      animation: msg.animation,
    };
    const res = await ingestChannelPost(env, pseudo, true);
    if (!res || !res.added) {
      return reply(env, chatId, `⚠️ مش قادر أضيف المنشور ده${res?.skipped ? ': ' + res.skipped : ''}.`);
    }
    return reply(env, chatId, `✅ اتضاف ${res.added} عنصر للقائمة (${res.kind}).`);
  }

  if (msg.photo || msg.video || msg.document || msg.voice || msg.audio) {
    if (state === 'add_dm_file') {
      const doc = msg.document;
      if (!doc) return reply(env, chatId, 'ابعت ملف txt.');
      const res = await ingestUploadedFile(env, msg, doc);
      if (!res.ok) return reply(env, chatId, `⚠️ ${res.reason}`);
      return reply(env, chatId, `✅ اتضاف ${res.added} نص للخاص${res.dupes ? ` · ${res.dupes} مكرر` : ''}.`);
    }
    if (state === 'add_file' || state === 'add_audio' || state === 'add_media' || !state) {
      if (msg.photo) {
        const best = msg.photo[msg.photo.length - 1];
        const batch = batchId();
        const res = await addItems(env, [{ kind: 'photo', fileId: best.file_id, text: msg.caption || '' }], { source: 'manual', batch });
        await setSetting(env, 'last_batch', batch);
        return reply(env, chatId, res.added ? '✅ اتضافت الصورة.' : 'الصورة دي موجودة قبل كده.');
      }
      if (msg.video) {
        const batch = batchId();
        const res = await addItems(env, [{ kind: 'video', fileId: msg.video.file_id, text: msg.caption || '' }], { source: 'manual', batch });
        await setSetting(env, 'last_batch', batch);
        return reply(env, chatId, res.added ? '✅ اتضاف الفيديو.' : 'الفيديو ده موجود قبل كده.');
      }
      const doc = msg.document || msg.audio || msg.voice;
      if (doc) {
        await reply(env, chatId, '⏳ بستقبل الملف وبحلله…');
        try {
          const res = await ingestUploadedFile(env, msg, doc);
          if (!res.ok) return reply(env, chatId, `⚠️ ${res.reason}`);
          await setSetting(env, 'last_batch', res.batch);
          const extra = res.engine ? `\n(التفريغ: ${res.engine})` : '';
          return reply(env, chatId, `✅ اتضاف ${res.added} نص${res.dupes ? ` · ${res.dupes} مكرر اتجاهل` : ''}${res.tooLong ? ` · ${res.tooLong} طويل` : ''}.${extra}${res.preview ? `\n\nأول نص: ${clip(res.preview, 120)}` : ''}`);
        } catch (e) {
          return reply(env, chatId, `⚠️ مش قادر أقرا الملف: ${e.message}`);
        }
      }
    }
  }
  return null;
}
