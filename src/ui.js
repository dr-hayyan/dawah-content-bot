// Arabic texts and keyboards for the admin panel
import { fmtTime, fmtAgo, humanInterval, clip } from './util.js';

export const btn = (text, data) => ({ text, callback_data: data });
export const kb = (rows) => ({ inline_keyboard: rows });

export const MODES = {
  text: 'نصوص فقط',
  media: 'صور وفيديو',
  source: 'من قناة المصدر',
  mixed: 'مختلط (كل حاجة)',
};

export function homeText(s, settings, extra = {}) {
  const on = settings.publish_enabled === '1';
  const left = extra.queueLeft === undefined ? '—' : extra.queueLeft;
  return [
    '🤖 <b>بوت المحفز الدعوي</b>',
    '',
    `${on ? 'النشر شغال ✅' : 'النشر متوقف ⏸'} — ${humanInterval(Number(settings.interval_minutes))}`,
    `المصدر: ${s.sources ? 'متظبط ✅' : 'لسه مفيش ❌'} · العناصر: <b>${s.total}</b> (فاضل ${left})`,
    `الأماكن: <b>${s.targets_on}</b> من ${s.targets} · الخاص: ${settings.dm_enabled === '1' ? 'شغال' : 'متوقف'}`,
    `آخر نشر: ${s.last_post ? fmtAgo(s.last_post) : 'لسه ما نشرش'}`,
  ].join('\n');
}

export function homeKb(settings) {
  const on = settings.publish_enabled === '1';
  return kb([
    [btn('📢 الأماكن', 'm:targets'), btn('🗂 المصدر', 'm:source')],
    [btn(`⏱ الوقت: ${humanInterval(Number(settings.interval_minutes))}`, 's:int'), btn(on ? '⏸ إيقاف النشر' : '▶️ تشغيل النشر', 's:pub')],
    [btn('🚀 إرسال تجربة', 's:testall'), btn(`💬 الخاص: ${settings.dm_enabled === '1' ? 'شغال' : 'متوقف'}`, 'm:dm')],
    [btn('📊 الأرقام', 'm:stats'), btn('👤 الأدمنز', 'm:admins')],
    [btn('🔄 تحديث', 'm:home')],
  ]);
}

export function statsText(s, settings, extra = {}) {
  return [
    '📊 <b>لوحة المعلومات</b>',
    '',
    `<b>المحتوى</b>`,
    `• نصوص: ${s.text}`,
    `• صور: ${s.photo} · فيديو: ${s.video} · ملفات: ${s.doc}`,
    `• إجمالي العناصر: ${s.total}`,
    `• عناصر اتنشرت قبل كده: ${s.used}`,
    '',
    `<b>النشر</b>`,
    `• أماكن مسجلة: ${s.targets} (شغال منها ${s.targets_on})`,
    `• مرات نشر ناجحة: ${s.posts}`,
    `• آخر نشر: ${s.last_post ? fmtTime(s.last_post) + ' (' + fmtAgo(s.last_post) + ')' : 'لسه ما نشرش'}`,
    `• الحالة: ${settings.publish_enabled === '1' ? 'شغال ✅' : 'متوقف ⏸'}`,
    '',
    `<b>قناة المصدر</b>`,
    `• قنوات: ${s.sources}`,
    `• التفريغ الصوتي: ${settings.transcribe === '1' ? 'شغال' : 'متوقف'}`,
    '',
    `<b>رسائل الخاص</b>`,
    `• نصوص: ${s.dm_items} · مشتركين: ${s.dm_users} · اتبعت: ${s.dm_sent}`,
    '',
    `<b>معلومات</b>`,
    `• البوت: @${settings.bot_username || '—'}`,
    `• التوقيت: القاهرة (UTC+2)`,
    extra.queue ? `• في الطابور دلوقتي: ${extra.queue}` : '',
  ]
    .filter((l) => l !== '')
    .join('\n');
}

export function contentText(s) {
  return [
    '✍️ <b>المحتوى</b>',
    '',
    `📝 نصوص: <b>${s.text}</b>`,
    `🖼 صور: <b>${s.photo}</b> · 🎬 فيديو: <b>${s.video}</b> · 📄 ملفات: <b>${s.doc}</b>`,
    '',
    'طرق الإضافة:',
    '• ابعت النصوص هنا على طول، وافصل بين كل نص والتاني بـ <code>||</code>',
    '• أو ارفع ملف txt / Word / PDF',
    '• أو ابعت صور وفيديو، أو صوت يتحول نص',
    '',
    'كل نص بيتخزن مرة واحدة، والمكرر بيتجاهل تلقائيًا.',
  ].join('\n');
}

export function contentKb() {
  return kb([
    [btn('➕ إضافة نصوص', 'c:addtext'), btn('📄 رفع ملف', 'c:file')],
    [btn('🖼 إضافة صور/فيديو', 'c:media'), btn('🎧 إضافة صوت', 'c:audio')],
    [btn('📋 عرض المحتوى', 'c:list:0'), btn('↩️ تراجع عن آخر إضافة', 'c:undo')],
    [btn('🧹 حذف المكرر', 'c:dedupe'), btn('🗑 مسح كل النصوص', 'c:cleartext')],
    [btn('⬅️ رجوع', 'm:home')],
  ]);
}

export function targetsText(targets) {
  const lines = ['📢 <b>القنوات والجروبات</b>', ''];
  if (!targets.length) {
    lines.push('مفيش أماكن مسجلة لسه.', '', 'ضيف البوت أدمن في أي قناة أو جروب وهيتسجل هنا تلقائيًا من غير أي إعداد.');
  } else {
    lines.push(`مسجل: ${targets.length} مكان — دوس على أي مكان عشان تتحكم فيه:`);
    for (const t of targets.slice(0, 20)) {
      const state = !t.enabled ? '⏸' : t.last_error ? '⚠️' : '✅';
      const last = t.last_post_at ? fmtAgo(t.last_post_at) : 'لسه';
      lines.push(`${state} ${clip(t.title || t.chat_id, 30)} — ${humanInterval(t.interval_minutes || 0)} — آخر نشر ${last}`);
    }
  }
  return lines.join('\n');
}

export function targetsKb(targets) {
  const rows = [];
  for (const t of targets.slice(0, 20)) {
    const state = !t.enabled ? '⏸' : t.last_error ? '⚠️' : '✅';
    rows.push([btn(`${state} ${clip(t.title || t.chat_id, 26)}`, `tgt:${t.chat_id}`)]);
  }
  rows.push([btn('🔄 تحديث', 'm:targets'), btn('⬅️ رجوع', 'm:home')]);
  return kb(rows);
}

export function targetText(t, extra = {}) {
  const lines = [
    `📢 <b>${clip(t.title || t.chat_id, 60)}</b>`,
    '',
    `النوع: ${t.type === 'channel' ? 'قناة' : t.type === 'private' ? 'خاص' : 'جروب'}`,
    t.username ? `اليوزر: @${t.username}` : '',
    `المعرّف: <code>${t.chat_id}</code>`,
    '',
    `الوضع: <b>${MODES[t.mode] || MODES.mixed}</b>`,
    `الفاصل: <b>${t.interval_minutes ? humanInterval(t.interval_minutes) : 'الافتراضي (' + humanInterval(0) + ')'}</b>`,
    `الحالة: ${t.enabled ? 'شغال ✅' : 'متوقف ⏸'}`,
    `آخر نشر: ${t.last_post_at ? fmtTime(t.last_post_at) + ' (' + fmtAgo(t.last_post_at) + ')' : 'لسه ما نشرش'}`,
    `النشر الجاي: ${t.next_run_at ? fmtTime(t.next_run_at) : '—'}`,
    extra.left === undefined ? '' : `فاضل في قائمة المكان: ${extra.left} عنصر`,
    t.last_kind ? `آخر نوع اتنشر: ${t.last_kind}` : '',
    t.last_error ? `\n⚠️ آخر خطأ: ${clip(t.last_error, 200)}` : '',
  ].filter((l) => l !== '');
  return lines.join('\n');
}

export function targetKb(t) {
  const id = t.chat_id;
  return kb([
    [btn('🚀 إرسال تجربة', `tp:${id}`), btn('🧪 رسالة نصية', `tt:${id}`)],
    [btn('⏱ تغيير الفاصل', `ti:${id}`), btn('🎚 تغيير الوضع', `tm:${id}`)],
    [btn(t.enabled ? '⏸ إيقاف مؤقت' : '▶️ تشغيل', `te:${id}`), btn('🗑 إزالة', `td:${id}`)],
    [btn('⬅️ رجوع', 'm:targets')],
  ]);
}

export function intervalKb(prefix) {
  return kb([
    [btn('كل ساعة', `${prefix}:60`), btn('كل ساعتين', `${prefix}:120`)],
    [btn('كل 3 ساعات', `${prefix}:180`), btn('كل 4 ساعات', `${prefix}:240`)],
    [btn('كل 6 ساعات', `${prefix}:360`), btn('كل 8 ساعات', `${prefix}:480`)],
    [btn('كل 12 ساعة', `${prefix}:720`), btn('كل يوم', `${prefix}:1440`)],
    [btn('✏️ رقم مخصص (دقايق)', `${prefix}:custom`), btn('↩️ الافتراضي', `${prefix}:0`)],
  ]);
}

export function modeKb(prefix) {
  return kb([
    [btn('نصوص فقط', `${prefix}:text`)],
    [btn('صور وفيديو فقط', `${prefix}:media`)],
    [btn('من قناة المصدر فقط', `${prefix}:source`)],
    [btn('مختلط (كل حاجة)', `${prefix}:mixed`)],
  ]);
}

export function schedText(settings) {
  return [
    '⏰ <b>المواعيد والنشر</b>',
    '',
    `النشر: <b>${settings.publish_enabled === '1' ? 'شغال ✅' : 'متوقف ⏸'}</b>`,
    `الفاصل الافتراضي: <b>${humanInterval(Number(settings.interval_minutes))}</b>`,
    `ساعات الهدوء: ${Number(settings.quiet_start) || Number(settings.quiet_end) ? `من ${settings.quiet_start} لـ ${settings.quiet_end}` : 'مفيش'}`,
    `حد يومي لكل مكان: ${Number(settings.daily_limit) ? settings.daily_limit + ' منشور' : 'مفيش'}`,
    '',
    'كل مكان ليه فاصل خاص بيه من صفحته، والافتراضي بيتطبق على الجديد.',
    'الاختيار عشوائي ومختلف لكل قناة/جروب — مش نفس الرسالة في كل مكان.',
  ].join('\n');
}

export function schedKb(settings) {
  return kb([
    [btn(settings.publish_enabled === '1' ? '⏸ إيقاف النشر' : '▶️ تشغيل النشر', 's:pub')],
    [btn('⏱ الفاصل الافتراضي', 's:int'), btn('🌙 ساعات الهدوء', 's:quiet')],
    [btn('🔢 حد يومي لكل مكان', 's:limit'), btn('🚀 نشر تجريبي في كل الأماكن', 's:testall')],
    [btn('⬅️ رجوع', 'm:home')],
  ]);
}

export function sourceText(sources, settings, recent) {
  const lines = ['🗂 <b>قناة المصدر</b>', ''];
  if (!sources.length) {
    lines.push('مفيش قناة مصدر محددة.');
  } else {
    for (const s of sources) {
      lines.push(`• ${clip(s.title || s.chat_id, 40)} ${s.enabled ? '✅' : '⏸'}${s.transcribe ? ' 🎧' : ''}`);
    }
  }
  lines.push(
    '',
    'حدد قناة أو جروب واحد = المصدر. البوت يسحب منه كل حاجة: نصوص، صور، فيديو، ستيكرز، ملفات PDF وأي ملفات.',
    'البوت لازم يكون <b>أدمن في المصدر</b> عشان يقدر يقرأ منه.',
    'كل منشور جديد بعد إضافته بيتخزن في القائمة، وينشر بالترتيب العشوائي من غير تكرار، ولما يخلص العناصر كلها يبدأ من الأول تاني.',
    'التحويل من غير ما يظهر اسم القناة المصدر خالص.',
    `التفريغ الصوتي: <b>${settings.transcribe === '1' ? 'شغال ✅' : 'متوقف ⏸'}</b> — الصوتيات بتتحول نص وينشر النص.`,
    '',
    recent.length ? 'آخر اللي اتسحب:' : '',
    ...recent.map((r) => `• ${r.kind} — ${clip(r.text || '(بدون نص)', 50)}`),
  );
  return lines.filter((l) => l !== '').join('\n');
}

export function sourceKb(sources) {
  const rows = [];
  for (const s of sources) {
    rows.push([btn(`${s.enabled ? '⏸ إيقاف' : '▶️ تشغيل'} ${clip(s.title || s.chat_id, 22)}`, `src:tg:${s.chat_id}`)]);
  }
  rows.push([btn('➕ تعيين قناة مصدر', 'src:set')]);
  if (sources.length) rows.push([btn('➖ إزالة القناة', `src:del:${sources[0].chat_id}`)]);
  rows.push([btn('🎧 التفريغ الصوتي تشغيل/إيقاف', 'src:tr')]);
  rows.push([btn('⬅️ رجوع', 'm:home')]);
  return kb(rows);
}

export function dmText(s, settings) {
  return [
    '💬 <b>رسائل الخاص</b>',
    '',
    `الحالة: <b>${settings.dm_enabled === '1' ? 'شغالة ✅' : 'متوقفة ⏸'}</b>`,
    `الفاصل: <b>${humanInterval(Number(settings.dm_interval_minutes))}</b>`,
    `نصوص الخاص: <b>${s.dm_items}</b> · مشتركين: <b>${s.dm_users}</b> · اتبعت: <b>${s.dm_sent}</b>`,
    '',
    'أي حد يفتح البوت ويدوس /start بيتسجل تلقائيًا، وبيوصله نص تحفيزي على الخاص مختلف عن اللي بينزل في القنوات.',
    'النصوص دي منفصلة تمامًا عن محتوى القنوات.',
  ].join('\n');
}

export function dmKb(settings) {
  return kb([
    [btn(settings.dm_enabled === '1' ? '⏸ إيقاف رسائل الخاص' : '▶️ تشغيل رسائل الخاص', 'dm:on')],
    [btn('⏱ الفاصل', 'dm:int'), btn('➕ إضافة نصوص خاص', 'dm:add')],
    [btn('📄 رفع ملف نصوص خاص', 'dm:file'), btn('📋 عرض النصوص', 'dm:list:0')],
    [btn('👥 المشتركين', 'dm:users'), btn('🧪 ابعتلي تجربة', 'dm:try')],
    [btn('🗑 مسح نصوص الخاص', 'dm:clear'), btn('⬅️ رجوع', 'm:home')],
  ]);
}

export function dbKb() {
  return kb([
    [btn('📤 تصدير نسخة احتياطية (JSON)', 'db:export')],
    [btn('🧾 آخر العمليات', 'db:logs'), btn('🧹 تنظيف السجلات', 'db:clean')],
    [btn('🧹 حذف المكرر', 'c:dedupe'), btn('⬅️ رجوع', 'm:home')],
  ]);
}

export function settingsText(settings) {
  return [
    '⚙️ <b>الإعدادات</b>',
    '',
    `الوضع الافتراضي للأماكن الجديدة: <b>${MODES[settings.default_mode] || MODES.mixed}</b>`,
    `الفاصل الافتراضي: <b>${humanInterval(Number(settings.interval_minutes))}</b>`,
    `التفريغ الصوتي: <b>${settings.transcribe === '1' ? 'شغال' : 'متوقف'}</b>`,
    `عدد المحاولات قبل الإيقاف: <b>${settings.retry_max}</b>`,
    '',
    'التوقيت المستخدم في العرض: القاهرة (UTC+2).',
  ].join('\n');
}

export function settingsKb(settings) {
  return kb([
    [btn('🎚 الوضع الافتراضي', 'st:mode'), btn('⏱ الفاصل الافتراضي', 's:int')],
    [btn('🎧 التفريغ الصوتي', 'st:transcribe'), btn('🔁 عدد المحاولات', 'st:retry')],
    [btn('⬅️ رجوع', 'm:home')],
  ]);
}

export const HELP_TEXT = [
  '❓ <b>طريقة الاستخدام</b>',
  '',
  '<b>1) النشر في القنوات والجروبات</b>',
  'ضيف البوت أدمن في أي قناة أو جروب. هيتسجل تلقائيًا ويبدأ ينشر من غير أي إعداد.',
  'كل مكان بياخد نص/صورة عشوائية مختلفة عن التاني.',
  '',
  '<b>2) المحتوى</b>',
  'ابعت النصوص هنا، وافصل بين كل نص والتاني بـ <code>||</code>.',
  'أو ارفع ملف txt / Word / PDF، أو ابعت صور وفيديو، أو صوت يتحول نص.',
  '',
  '<b>3) المواعيد</b>',
  'من «المواعيد والنشر» ظبط الفاصل: كل ساعتين أو 3 أو 4 أو أي رقم تحبه.',
  'وتقدر توقف وتشغل النشر في أي وقت.',
  '',
  '<b>4) قناة المصدر</b>',
  'حدد قناة تليجرام، والبوت يسحب منها الجديد (نصوص/صور/فيديو/صوتيات) وينشره عشوائي.',
  'لازم البوت يكون أدمن في القناة دي كمان. الصوتيات بتتحول نص، واسم القناة مش بيظهر.',
  '',
  '<b>5) رسائل الخاص</b>',
  'أي حد يفتح البوت ويدوس /start هيوصله نص تحفيزي على الخاص كل فترة.',
  '',
  '<b>أوامر سريعة</b>',
  '/start — اللوحة',
  '/panel — اللوحة',
  '/stats — أرقام سريعة',
  '/id — يعرض الآي دي بتاعك',
  '/add — إضافة نصوص',
  '/cancel — إلغاء أي خطوة',
].join('\n');
