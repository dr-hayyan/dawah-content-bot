// Entry point: Telegram webhook + cron publishing
import { sendMessage, answerCallback, setWebhook, getMe } from './tg.js';
import { all, first, run, getSettings, setSetting, stats, log, isAdmin, getSession, setSession, clearSession, addAdmin } from './db.js';
import { handleCallback, screenHome, screenContent, reply, edit } from './panel.js';
import { handleMoreCallbacks, handleAdminText, handleAdminMedia } from './panel2.js';
import { runScheduler, runDmScheduler, nextRunIso } from './publish.js';
import { ingestChannelPost, transcribe } from './content.js';
import { notifyAdmins } from './notify.js';
import { nowIso, addMinutesIso, clip } from './util.js';

const WELCOME = [
  'أهلاً بيك 👋',
  '',
  'هبعتلك من وقت للتاني رسالة قصيرة تفكّر وتشد القلب.',
  'لو مش عايزها اكتب /stop في أي وقت.',
].join('\n');

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // guarded diagnostics: proves the AI binding works without going through Telegram
    if (url.pathname === `/diag/${env.WEBHOOK_SECRET}`) {
      const out = { tts: false, whisper: false, text: null, error: null, steps: [] };
      try {
        const prompt = 'اتق الله حيثما كنت وأتبع السيئة الحسنة تمحها وخالق الناس بخلق حسن';
        // 1) make real Arabic speech with Gemini TTS (key already in the worker)
        const gres = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${env.GEMINI_API_KEY}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
            }),
          }
        );
        const gd = await gres.json().catch(() => null);
        const b64 = gd?.candidates?.[0]?.content?.parts?.find((x) => x.inlineData)?.inlineData?.data;
        out.steps.push(`gemini:${gres.status}:${b64 ? 'audio' : 'no-audio'}`);
        if (!b64) { out.error = JSON.stringify(gd?.error || gd).slice(0, 300); }
        if (b64) {
          out.tts = true;
          const pcm = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          // wrap raw PCM (24kHz, 16-bit mono) in a WAV header so Whisper accepts it
          const hdr = new ArrayBuffer(44);
          const dv = new DataView(hdr);
          const w = (o, str) => { for (let i = 0; i < str.length; i++) dv.setUint8(o + i, str.charCodeAt(i)); };
          w(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length, true); w(8, 'WAVE'); w(12, 'fmt ');
          dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
          dv.setUint32(24, 24000, true); dv.setUint32(28, 48000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
          w(36, 'data'); dv.setUint32(40, pcm.length, true);
          const wav = new Uint8Array(44 + pcm.length);
          wav.set(new Uint8Array(hdr), 0); wav.set(pcm, 44);
          const tr = await transcribe(env, wav.buffer, 'diag.wav');
          out.engine = tr.engine;
          out.whisper = !!tr.engine;
          out.text = tr.text;
          if (!tr.engine) {
            const dres = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${env.GEMINI_API_KEY}`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ contents: [{ parts: [
                  { inline_data: { mime_type: 'audio/wav', data: btoa(Array.from(wav, (b) => String.fromCharCode(b)).join('')) } },
                  { text: 'فرّغ الصوت ده نص عربي.' },
                ] }] }),
              }
            );
            const dd = await dres.json().catch(() => null);
            out.debug = { status: dres.status, body: JSON.stringify(dd).slice(0, 400) };
          }
        }
      } catch (e) {
        out.error = String(e?.message || e);
      }
      return new Response(JSON.stringify(out, null, 2), {
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }

    if (request.method === 'GET') {
      const info = {
        ok: true,
        service: 'dawah-content-bot',
        webhook_path: '/webhook/<secret>',
        time: nowIso(),
      };
      return new Response(JSON.stringify(info, null, 2), {
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }

    if (!url.pathname.startsWith('/webhook/')) {
      return new Response('not found', { status: 404 });
    }
    const secret = url.pathname.slice('/webhook/'.length);
    if (!env.WEBHOOK_SECRET || secret !== env.WEBHOOK_SECRET) {
      return new Response('forbidden', { status: 403 });
    }
    const headerSecret = request.headers.get('x-telegram-bot-api-secret-token');
    if (headerSecret && env.WEBHOOK_SECRET && headerSecret !== env.WEBHOOK_SECRET) {
      return new Response('forbidden', { status: 403 });
    }

    let update = null;
    try {
      update = await request.json();
    } catch (_) {
      return new Response('bad request', { status: 400 });
    }
    ctx.waitUntil(
      handleUpdate(env, update).catch(async (e) => {
        await log(env, 'update', null, null, 'error', String(e?.message || e));
      })
    );
    return new Response('ok');
  },

  async scheduled(controller, env, ctx) {
    await runScheduler(env).catch((e) => log(env, 'cron', null, null, 'error', String(e?.message || e)));
    await runDmScheduler(env).catch((e) => log(env, 'cron', null, null, 'error', String(e?.message || e)));
  },
};

async function botId(env) {
  if (env.BOT_ID) return Number(env.BOT_ID);
  const v = await first(env, "SELECT value FROM settings WHERE key = 'bot_id'");
  return v ? Number(v.value) : 0;
}

async function handleUpdate(env, update) {
  if (update.callback_query) return onCallback(env, update.callback_query);
  if (update.channel_post) return onChannelPost(env, update.channel_post);
  if (update.my_chat_member) return onMyChatMember(env, update.my_chat_member);
  if (update.message) return onMessage(env, update.message);
  return null;
}

async function onCallback(env, cq) {
  const userId = cq.from?.id;
  const chatId = cq.message?.chat?.id;
  const messageId = cq.message?.message_id;
  const settings = await getSettings(env);
  if (!(await isAdmin(env, userId))) {
    await answerCallback(env, cq.id, 'الأزرار دي للأدمنز بس.', true);
    return;
  }
  await answerCallback(env, cq.id, '');
  const ctx = { userId, chatId, messageId, settings };
  const handled = await handleCallback(env, cq);
  if (handled === null || handled === undefined) {
    await handleMoreCallbacks(env, cq, ctx);
  }
}

async function onChannelPost(env, post) {
  const chatId = String(post.chat.id);
  const src = await first(env, 'SELECT * FROM source_channels WHERE chat_id = ? AND enabled = 1', chatId);
  if (!src) return null;
  const settings = await getSettings(env);
  const res = await ingestChannelPost(env, post, src.transcribe === 1 && settings.transcribe === '1');
  if (res.added) await log(env, 'source', chatId, null, 'ok', `${res.kind} +${res.added}`);
  return res;
}

async function onMyChatMember(env, upd) {
  const chat = upd.chat;
  const status = upd.new_chat_member?.status;
  const user = upd.new_chat_member?.user;
  const me = await botId(env);
  if (me && user && Number(user.id) !== me) return null;

  const isChannel = chat.type === 'channel';
  const good = ['administrator', 'creator'].includes(status) || (!isChannel && status === 'member');
  const chatId = String(chat.id);

  if (!good) {
    if (['left', 'kicked'].includes(status)) {
      await run(env, 'UPDATE targets SET enabled = 0, last_error = ? WHERE chat_id = ?', `البوت خرج من المكان (${status})`, chatId);
    }
    return null;
  }

  const settings = await getSettings(env);
  const existing = await first(env, 'SELECT * FROM targets WHERE chat_id = ?', chatId);
  if (existing) {
    await run(env, 'UPDATE targets SET enabled = 1, title = ?, type = ?, username = ?, last_error = NULL WHERE chat_id = ?',
      chat.title || chatId, chat.type, chat.username || null, chatId);
    return null;
  }
  await run(
    env,
    `INSERT INTO targets (chat_id, title, type, username, enabled, mode, next_run_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`,
    chatId,
    chat.title || chatId,
    chat.type,
    chat.username || null,
    settings.default_mode || 'mixed',
    addMinutesIso(nowIso(), 3)
  );
  await log(env, 'target', chatId, null, 'added', chat.title || '');
  await notifyAdmins(
    env,
    `✅ اتضاف البوت في «${chat.title || chatId}».\nهيبدأ ينشر هناك تلقائيًا بعد ٣ دقايق تقريبًا، والاختيار هيكون مختلف عن باقي الأماكن.\nلو عايز توقف أو تغيّر الفاصل: القنوات والجروبات → المكان.`
  );
  return null;
}

async function onMessage(env, msg) {
  const chat = msg.chat;
  const from = msg.from;
  if (!from || from.is_bot) return null;
  const text = (msg.text || '').trim();
  const settings = await getSettings(env);
  let admin = await isAdmin(env, from.id);
  const session = await getSession(env, from.id);

  // an admin invited by username becomes an admin the first time they open the bot
  if (!admin && chat.type === 'private' && from.username) {
    const pending = String(settings.pending_admins || '')
      .split(',')
      .map((x) => x.trim().replace(/^@/, '').toLowerCase())
      .filter(Boolean);
    if (pending.includes(from.username.toLowerCase())) {
      const name = [from.first_name, from.last_name].filter(Boolean).join(' ');
      await addAdmin(env, from.id, from.username, name, 'owner');
      const left = pending.filter((x) => x !== from.username.toLowerCase());
      await setSetting(env, 'pending_admins', left.join(','));
      admin = true;
      await log(env, 'admin', String(from.id), null, 'promoted', from.username);
      await reply(env, chat.id, `✅ اتضفت أدمن بكل الصلاحيات يا ${from.first_name || ''}.`);
    }
  }

  // media from admins (content uploads)
  if (chat.type === 'private' && admin && (msg.photo || msg.video || msg.document || msg.voice || msg.audio)) {
    const res = await handleAdminMedia(env, msg, session);
    if (res) return res;
  }

  if (chat.type !== 'private') {
    // inside groups: only answer /id quietly
    if (text === '/id') {
      await sendMessage(env, chat.id, `آي دي الجروب: <code>${chat.id}</code>\nآي دي حسابك: <code>${from.id}</code>`, { parse_mode: 'HTML' });
    }
    return null;
  }

  if (text.startsWith('/')) {
    const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');
    if (cmd === '/id') {
      await sendMessage(env, chat.id, `آي دي حسابك: <code>${from.id}</code>`, { parse_mode: 'HTML' });
      return null;
    }
    if (cmd === '/cancel') {
      await clearSession(env, from.id);
      await reply(env, chat.id, 'اتلغى. اللوحة زي ما هي 👇');
      return admin ? screenHome(env, chat.id, null) : null;
    }
    if (cmd === '/تم' || cmd === '/done') {
      await clearSession(env, from.id);
      if (!admin) return null;
      await reply(env, chat.id, '✅ خلصنا الإضافة.');
      return screenContent(env, chat.id, null);
    }
    if (!admin) {
      if (cmd === '/start' || cmd === '/help') {
        await subscribeDm(env, from, settings);
        await sendMessage(env, chat.id, WELCOME);
        return null;
      }
      if (cmd === '/stop') {
        await run(env, 'UPDATE dm_users SET enabled = 0 WHERE user_id = ?', from.id);
        await sendMessage(env, chat.id, 'تمام، وقفت الرسائل. لو رجعت اكتب /start.');
        return null;
      }
      await sendMessage(env, chat.id, 'البوت ده بيبعت رسائل قصيرة من وقت للتاني. اكتب /start لو عايزها، و/stop لو مش عايزها.');
      return null;
    }
    if (cmd === '/start' || cmd === '/panel') {
      await clearSession(env, from.id);
      return screenHome(env, chat.id, null);
    }
    if (cmd === '/stats') {
      const s = await stats(env);
      await sendMessage(env, chat.id, `📊 نصوص: ${s.text} · صور: ${s.photo} · فيديو: ${s.video}\nأماكن: ${s.targets_on}/${s.targets} · آخر نشر: ${s.last_post ? s.last_post.slice(11, 16) : 'لسه'}`, { parse_mode: 'HTML' });
      return null;
    }
    if (cmd === '/add') {
      await reply(env, chat.id, 'ابعت النصوص دلوقتي، وافصل بين كل نص والتاني بـ <code>||</code> — و/تم لما تخلص.', { parse_mode: 'HTML' });
      await setSession(env, from.id, 'add_text', {});
      return null;
    }
  }

  if (admin && session.state) {
    const res = await handleAdminText(env, msg, session);
    if (res) return res;
  }

  if (admin) {
    return reply(env, chat.id, 'اكتب /panel لفتح اللوحة، أو /add لإضافة نصوص.');
  }
  return null;
}

async function subscribeDm(env, from, settings) {
  const interval = Number(settings.dm_interval_minutes || 360);
  const existing = await first(env, 'SELECT user_id FROM dm_users WHERE user_id = ?', from.id);
  if (existing) {
    await run(env, 'UPDATE dm_users SET enabled = 1, blocked = 0, name = ?, username = ? WHERE user_id = ?',
      [from.first_name, from.last_name].filter(Boolean).join(' '), from.username || null, from.id);
    return;
  }
  await run(
    env,
    'INSERT INTO dm_users (user_id, name, username, enabled, next_run_at) VALUES (?, ?, ?, 1, ?)',
    from.id,
    [from.first_name, from.last_name].filter(Boolean).join(' '),
    from.username || null,
    addMinutesIso(nowIso(), Math.min(interval, 10))
  );
  await log(env, 'dm_user', String(from.id), null, 'joined', from.username || '');
}
