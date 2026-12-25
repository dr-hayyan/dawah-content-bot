// Admin panel: inline-button UI and the wizard flows behind it
import {
  all, first, run, getSettings, setSetting, stats, log, isAdmin, isOwner,
  addAdmin, getSession, setSession, clearSession,
} from './db.js';
import * as ui from './ui.js';
import {
  sendMessage, editMessageText, answerCallback, getChat, getChatMember, copyMessage,
} from './tg.js';
import {
  addItems, ingestUploadedFile, splitPlainText, batchId,
} from './content.js';
import { postToTarget, nextRunIso, targetInterval } from './publish.js';
import { clip, fmtTime, fmtAgo, humanInterval, nowIso, addMinutesIso } from './util.js';

const OFFSET = 120;

export async function edit(env, chatId, messageId, text, keyboard) {
  try {
    await editMessageText(env, chatId, messageId, text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
    });
  } catch (e) {
    if (/message is not modified/i.test(e.description || '')) return;
    await sendMessage(env, chatId, text, { parse_mode: 'HTML', reply_markup: keyboard });
  }
}

export async function reply(env, chatId, text, keyboard) {
  return sendMessage(env, chatId, text, { parse_mode: 'HTML', reply_markup: keyboard });
}

// plain HTML reply with no keyboard (never confuse an options object with a keyboard)
export async function replyHtml(env, chatId, text) {
  return sendMessage(env, chatId, text, { parse_mode: 'HTML' });
}

// ---------------- screens ----------------
export async function screenHome(env, chatId, messageId) {
  const s = await stats(env);
  const settings = await getSettings(env);
  const left = await first(env, 'SELECT COUNT(*) c FROM items WHERE active = 1 AND consumed = 0');
  await edit(env, chatId, messageId, ui.homeText(s, settings, { queueLeft: left?.c ?? 0 }), ui.homeKb(settings));
}

export async function screenStats(env, chatId, messageId) {
  const s = await stats(env);
  const settings = await getSettings(env);
  const due = await first(env, 'SELECT COUNT(*) c FROM targets WHERE enabled=1 AND next_run_at <= ?', nowIso());
  await edit(env, chatId, messageId, ui.statsText(s, settings, { queue: due?.c || 0 }), ui.kb([[ui.btn('🔄 تحديث', 'm:stats'), ui.btn('📋 العناصر', 'c:list:0')], [ui.btn('⬅️ رجوع', 'm:home')]]));
}

export async function screenContent(env, chatId, messageId) {
  const s = await stats(env);
  await edit(env, chatId, messageId, ui.contentText(s), ui.contentKb());
}

export async function screenTargets(env, chatId, messageId) {
  const targets = await all(env, 'SELECT * FROM targets ORDER BY added_at DESC');
  await edit(env, chatId, messageId, ui.targetsText(targets), ui.targetsKb(targets));
}

export async function screenTarget(env, chatId, messageId, targetId) {
  const t = await first(env, 'SELECT * FROM targets WHERE chat_id = ?', String(targetId));
  if (!t) return screenTargets(env, chatId, messageId);
  const left = await first(
    env,
    `SELECT COUNT(*) c FROM items i LEFT JOIN target_items ti ON ti.item_id = i.id AND ti.target_chat_id = ?
     WHERE i.active = 1 AND (ti.consumed IS NULL OR ti.consumed = 0)`,
    String(targetId)
  );
  await edit(env, chatId, messageId, ui.targetText(t, { left: left?.c ?? 0 }), ui.targetKb(t));
}

export async function screenSched(env, chatId, messageId) {
  const settings = await getSettings(env);
  await edit(env, chatId, messageId, ui.schedText(settings), ui.schedKb(settings));
}

export async function screenSource(env, chatId, messageId) {
  const settings = await getSettings(env);
  const sources = await all(env, 'SELECT * FROM source_channels ORDER BY added_at DESC');
  const recent = await all(env, "SELECT kind, text FROM items WHERE source='channel' ORDER BY id DESC LIMIT 5");
  await edit(env, chatId, messageId, ui.sourceText(sources, settings, recent), ui.sourceKb(sources));
}

export async function screenDm(env, chatId, messageId) {
  const settings = await getSettings(env);
  const s = await stats(env);
  await edit(env, chatId, messageId, ui.dmText(s, settings), ui.dmKb(settings));
}

export async function screenAdmins(env, chatId, messageId) {
  const rows = await all(env, 'SELECT * FROM admins ORDER BY added_at');
  const lines = ['👤 <b>الأدمنز</b>', '', `المالك: <code>${env.SUPER_ADMIN_ID || '—'}</code> (كل الصلاحيات)`];
  if (rows.length) {
    lines.push('');
    for (const r of rows) lines.push(`• ${r.name || 'بدون اسم'}${r.username ? ' @' + r.username : ''} — <code>${r.user_id}</code>${r.role === 'owner' ? ' (مالك)' : ''}`);
  } else {
    lines.push('', 'مفيش أدمنز تانيين لسه.');
  }
  lines.push('', 'ضيف أي حد بالأيدي بتاعته أو بتحويل رسالة منه.');
  const kbRows = [[ui.btn('➕ إضافة أدمن', 'a:add')]];
  for (const r of rows) kbRows.push([ui.btn(`🗑 إزالة ${r.name || r.user_id}`, `a:del:${r.user_id}`)]);
  kbRows.push([ui.btn('⬅️ رجوع', 'm:home')]);
  await edit(env, chatId, messageId, lines.join('\n'), ui.kb(kbRows));
}

export async function screenDb(env, chatId, messageId) {
  const s = await stats(env);
  const logsCount = (await first(env, 'SELECT COUNT(*) c FROM logs'))?.c || 0;
  const text = [
    '🗄 <b>قاعدة البيانات</b>',
    '',
    `العناصر: ${s.total} (نصوص ${s.text} · صور ${s.photo} · فيديو ${s.video} · ملفات ${s.doc})`,
    `الأماكن: ${s.targets} · قنوات المصدر: ${s.sources}`,
    `نصوص الخاص: ${s.dm_items} · مشتركين: ${s.dm_users}`,
    `السجلات: ${logsCount}`,
    '',
    'النسخة الاحتياطية بتتبعت لك كملف JSON فيه كل حاجة عدا التوكن.',
  ].join('\n');
  await edit(env, chatId, messageId, text, ui.dbKb());
}

export async function screenSettings(env, chatId, messageId) {
  const settings = await getSettings(env);
  await edit(env, chatId, messageId, ui.settingsText(settings), ui.settingsKb(settings));
}

export async function screenHelp(env, chatId, messageId) {
  await edit(env, chatId, messageId, ui.HELP_TEXT, ui.kb([[ui.btn('⬅️ رجوع', 'm:home')]]));
}

// ---------------- content lists ----------------
export async function screenItemList(env, chatId, messageId, page = 0, kind = 'all') {
  const per = 6;
  const where = kind === 'text' ? "WHERE active = 1 AND kind = 'text'" : kind === 'media' ? "WHERE active = 1 AND kind IN ('photo','video','document')" : 'WHERE active = 1';
  const total = (await first(env, `SELECT COUNT(*) c FROM items ${where}`))?.c || 0;
  const rows = await all(env, `SELECT * FROM items ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, per, page * per);
  const lines = [`📋 <b>المحتوى</b> — ${total} عنصر`, ''];
  if (!rows.length) lines.push('مفيش عناصر في الصفحة دي.');
  const kbRows = [];
  for (const r of rows) {
    const icon = r.kind === 'text' ? '📝' : r.kind === 'photo' ? '🖼' : r.kind === 'video' ? '🎬' : '📄';
    const label = `${icon} ${clip(r.text || '(وسائط)', 34)}`;
    kbRows.push([ui.btn(label, `it:${r.id}`), ui.btn('🗑', `idel:${r.id}`)]);
  }
  const nav = [];
  if (page > 0) nav.push(ui.btn('⬅️ السابق', `c:list:${page - 1}`));
  if ((page + 1) * per < total) nav.push(ui.btn('التالي ➡️', `c:list:${page + 1}`));
  if (nav.length) kbRows.push(nav);
  kbRows.push([ui.btn('⬅️ رجوع', 'm:home')]);
  await edit(env, chatId, messageId, lines.join('\n'), ui.kb(kbRows));
}

export async function screenItem(env, chatId, messageId, id) {
  const r = await first(env, 'SELECT * FROM items WHERE id = ?', id);
  if (!r) return screenItemList(env, chatId, messageId, 0);
  const lines = [
    `📄 <b>عنصر #${r.id}</b>`,
    '',
    `النوع: ${r.kind}`,
    `المصدر: ${r.source}`,
    `اتنشر: ${r.use_count} مرة${r.last_used_at ? ' (آخر مرة ' + fmtAgo(r.last_used_at) + ')' : ''}`,
    `الحالة: ${r.active ? 'مفعّل ✅' : 'موقوف ⏸'}`,
    '',
    r.text ? `<blockquote>${clip(r.text, 2500)}</blockquote>` : '(عنصر وسائط بدون نص)',
  ];
  await edit(
    env,
    chatId,
    messageId,
    lines.join('\n'),
    ui.kb([
      [ui.btn(r.active ? '⏸ إيقاف' : '▶️ تشغيل', `itog:${r.id}`)],
      [ui.btn('🗑 حذف', `idel:${r.id}`)],
      [ui.btn('⬅️ رجوع للقائمة', 'c:list:0')],
    ])
  );
}

// ---------------- callbacks ----------------
export async function handleCallback(env, cq) {
  const userId = cq.from?.id;
  const chatId = cq.message?.chat?.id;
  const messageId = cq.message?.message_id;
  const data = cq.data || '';
  const settings = await getSettings(env);

  if (!(await isAdmin(env, userId))) {
    await answerCallback(env, cq.id, 'الأزرار دي للأدمنز بس.', true);
    return;
  }
  await answerCallback(env, cq.id, '');

  const [a, b, c] = data.split(':');

  if (data === 'm:home') return screenHome(env, chatId, messageId);
  if (data === 'm:stats') return screenStats(env, chatId, messageId);
  if (data === 'm:content') return screenContent(env, chatId, messageId);
  if (data === 'm:targets') return screenTargets(env, chatId, messageId);
  if (data === 'm:sched') return screenSched(env, chatId, messageId);
  if (data === 'm:source') return screenSource(env, chatId, messageId);
  if (data === 'm:dm') return screenDm(env, chatId, messageId);
  if (data === 'm:admins') return screenAdmins(env, chatId, messageId);
  if (data === 'm:db') return screenDb(env, chatId, messageId);
  if (data === 'm:settings') return screenSettings(env, chatId, messageId);
  if (data === 'm:help') return screenHelp(env, chatId, messageId);

  // ---- content ----
  if (data === 'c:addtext') {
    await setSession(env, userId, 'add_text', {});
    return edit(env, chatId, messageId, [
      '➕ <b>إضافة نصوص</b>',
      '',
      'ابعت النصوص دلوقتي — رسالة واحدة أو كذا رسالة.',
      'افصل بين كل نص والتاني بـ <code>||</code>',
      '',
      'مثال:',
      '<blockquote>اتق الله حيثما كنت || الكلمة الطيبة صدقة || من لا يشكر الناس لا يشكر الله</blockquote>',
      '',
      'كل نص بيتحفظ لوحده، والمكرر بيتجاهل.',
      'لما تخلص اكتب /تم — أو /cancel للإلغاء.',
    ].join('\n'), ui.kb([[ui.btn('✅ تم', 'c:done')], [ui.btn('⬅️ رجوع', 'm:content')]]));
  }
  if (data === 'c:file') {
    await setSession(env, userId, 'add_file', {});
    return edit(env, chatId, messageId, [
      '📄 <b>رفع ملف</b>',
      '',
      'ابعت الملف دلوقتي: txt أو Word (docx) أو PDF.',
      'لو النص فيه الفاصل <code>||</code> هستخدمه، ولو مفيش:',
      '• ملف txt: كل سطر = نص',
      '• Word/PDF: كل فقرة = نص',
      '',
      '/cancel للإلغاء.',
    ].join('\n'), ui.kb([[ui.btn('⬅️ رجوع', 'm:content')]]));
  }
  if (data === 'c:media') {
    await setSession(env, userId, 'add_media', {});
    return edit(env, chatId, messageId, [
      '🖼 <b>إضافة صور وفيديو</b>',
      '',
      'ابعت الصور أو الفيديوهات دلوقتي (واحد أو مجموعة).',
      'أي نص تكتبه في الكابشن هيتحفظ مع الصورة.',
      '',
      '/تم لما تخلص.',
    ].join('\n'), ui.kb([[ui.btn('✅ تم', 'c:done')], [ui.btn('⬅️ رجوع', 'm:content')]]));
  }
  if (data === 'c:audio') {
    await setSession(env, userId, 'add_audio', {});
    return edit(env, chatId, messageId, [
      '🎧 <b>إضافة صوت</b>',
      '',
      'ابعت رسالة صوتية أو ملف صوتي، وهحوّله نص وأنشر النص.',
      '',
      '/تم لما تخلص.',
    ].join('\n'), ui.kb([[ui.btn('✅ تم', 'c:done')], [ui.btn('⬅️ رجوع', 'm:content')]]));
  }
  if (data === 'c:done') {
    await clearSession(env, userId);
    return screenContent(env, chatId, messageId);
  }
  if (a === 'c' && b === 'list') return screenItemList(env, chatId, messageId, Number(c || 0));
  if (data === 'c:undo') {
    const batch = await first(env, "SELECT value FROM settings WHERE key='last_batch'");
    if (!batch) return reply(env, chatId, 'مفيش إضافة حديثة أرجع عنها.');
    const res = await run(env, 'DELETE FROM items WHERE batch = ?', batch.value);
    await run(env, "DELETE FROM settings WHERE key='last_batch'");
    return reply(env, chatId, `↩️ اتحذف ${res.meta?.changes || 0} عنصر من آخر إضافة.`);
  }
  if (data === 'c:dedupe') {
    const before = (await first(env, 'SELECT COUNT(*) c FROM items'))?.c || 0;
    await run(env, `DELETE FROM items WHERE id NOT IN (SELECT MIN(id) FROM items GROUP BY kind, COALESCE(text, file_id))`);
    const after = (await first(env, 'SELECT COUNT(*) c FROM items'))?.c || 0;
    return reply(env, chatId, `🧹 اتحذف ${before - after} عنصر مكرر.`);
  }
  if (data === 'c:cleartext') {
    return edit(env, chatId, messageId, 'متأكد إنك عايز تمسح <b>كل النصوص</b>؟ الصور والفيديو مش هيتأثروا.', ui.kb([
      [ui.btn('✅ أيوه امسح', 'c:cleartext2')],
      [ui.btn('⬅️ رجوع', 'm:content')],
    ]));
  }
  if (data === 'c:cleartext2') {
    const res = await run(env, "DELETE FROM items WHERE kind = 'text'");
    await reply(env, chatId, `🗑 اتحذف ${res.meta?.changes || 0} نص.`);
    return screenContent(env, chatId, messageId);
  }
  if (a === 'it') return screenItem(env, chatId, messageId, Number(b));
  if (a === 'idel') {
    await run(env, 'DELETE FROM items WHERE id = ?', Number(b));
    return screenItemList(env, chatId, messageId, 0);
  }
  if (a === 'itog') {
    await run(env, 'UPDATE items SET active = 1 - active WHERE id = ?', Number(b));
    return screenItem(env, chatId, messageId, Number(b));
  }

  // ---- targets ----
  if (a === 'tgt') return screenTarget(env, chatId, messageId, b);
  if (a === 'ti') {
    return edit(env, chatId, messageId, '⏱ اختار الفاصل لهذا المكان:', ui.intervalKb(`tiset:${b}`));
  }
  if (a === 'tiset') {
    const chatIdTarget = b;
    const val = c;
    if (val === 'custom') {
      await setSession(env, userId, 'set_target_interval', { chatId: chatIdTarget });
      return reply(env, chatId, '✏️ اكتب عدد الدقايق بين كل نشر والتاني (مثال: 150).');
    }
    const minutes = Number(val);
    await run(env, 'UPDATE targets SET interval_minutes = ?, next_run_at = ? WHERE chat_id = ?', minutes || null, nextRunIso(minutes || 180), chatIdTarget);
    return screenTarget(env, chatId, messageId, chatIdTarget);
  }
  if (a === 'tm') return edit(env, chatId, messageId, '🎚 اختار الوضع:', ui.modeKb(`tmm:${b}`));
  if (a === 'tmm') {
    await run(env, 'UPDATE targets SET mode = ? WHERE chat_id = ?', c, b);
    return screenTarget(env, chatId, messageId, b);
  }
  if (a === 'tp') {
    const t = await first(env, 'SELECT * FROM targets WHERE chat_id = ?', b);
    if (!t) return reply(env, chatId, 'المكان ده مش موجود.');
    const res = await postToTarget(env, t, settings, { manual: true });
    return reply(env, chatId, res.ok ? `✅ اتنشر في «${t.title || t.chat_id}».` : `⚠️ مش قادر أنشر: ${res.reason}${res.error ? ' — ' + res.error : ''}`);
  }
  if (a === 'tt') {
    const t = await first(env, 'SELECT * FROM targets WHERE chat_id = ?', b);
    try {
      await sendMessage(env, b, `🧪 رسالة تجربة من بوت المحتوى الدعوي.\nالمكان: ${t?.title || b}`);
      return reply(env, chatId, '✅ رسالة التجربة وصلت.');
    } catch (e) {
      return reply(env, chatId, `⚠️ مش قادر أبعت: ${e.description || e.message}`);
    }
  }
  if (a === 'te') {
    await run(env, 'UPDATE targets SET enabled = 1 - enabled WHERE chat_id = ?', b);
    return screenTarget(env, chatId, messageId, b);
  }
  if (a === 'td') {
    await run(env, 'DELETE FROM targets WHERE chat_id = ?', b);
    return screenTargets(env, chatId, messageId);
  }
  return null;
}
