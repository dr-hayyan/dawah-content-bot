// Content ingestion: text, txt/docx/pdf files, audio transcription, source channel items
import { run, first } from './db.js';
import { sha256, splitQuotes, nowIso } from './util.js';
import { downloadFile } from './tg.js';

const MAX_TEXT_LEN = 4000; // Telegram message limit is 4096

export function batchId() {
  return `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// Split an uploaded plain-text file: "||" if present, otherwise one item per line
export function splitPlainText(raw) {
  const text = String(raw || '').replace(/\r/g, '');
  if (text.includes('||')) return splitQuotes(text);
  return text.split('\n').map((s) => s.trim()).filter(Boolean);
}

// Decide whether a block of text is really several independent quotes.
// Order: explicit "||" -> blank-line blocks -> many standalone sentence lines. Otherwise keep it whole.
export function smartSplit(raw) {
  const text = String(raw || '').replace(/\r/g, '').trim();
  if (!text) return [];
  if (text.includes('||')) return splitQuotes(text);
  const blocks = text.split(/\n\s*\n+/).map((s) => s.trim()).filter(Boolean);
  if (blocks.length >= 2) return blocks;
  const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
  if (lines.length >= 3) {
    const standalone = lines.filter((l) => l.length >= 40 && /[.!؟:،ﷺ»"]$/.test(l));
    if (standalone.length >= Math.max(3, Math.ceil(lines.length * 0.8))) return lines;
  }
  return [text];
}

// Split a Word/PDF extraction: "||" if present, otherwise blank-line blocks
export function splitBlocks(raw) {
  const text = String(raw || '').replace(/\r/g, '');
  if (text.includes('||')) return splitQuotes(text);
  return text.split(/\n\s*\n+/).map((s) => s.trim()).filter(Boolean);
}

export async function addItems(env, items, { source = 'manual', sourceChat = null, sourceMsg = null, batch = null, table = 'items' } = {}) {
  let added = 0;
  let dupes = 0;
  let tooLong = 0;
  for (const it of items) {
    const kind = it.kind || 'text';
    const text = (it.text || '').trim();
    if (kind === 'text' && !text) continue;
    if (kind === 'text' && text.length > MAX_TEXT_LEN) { tooLong++; continue; }
    const hash = kind === 'text' ? await sha256(text) : it.fileId ? `f:${it.fileId}` : null;
    try {
      if (table === 'dm_items') {
        await run(env, 'INSERT INTO dm_items (text, hash, batch) VALUES (?, ?, ?)', text, hash, batch);
      } else {
        await run(
          env,
          `INSERT INTO items (kind, text, file_id, source, source_chat, source_msg, hash, batch)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          kind,
          text || null,
          it.fileId || null,
          source,
          sourceChat ? String(sourceChat) : null,
          sourceMsg || null,
          hash,
          batch
        );
      }
      added++;
    } catch (e) {
      if (String(e.message || '').includes('UNIQUE')) dupes++;
      else throw e;
    }
  }
  return { added, dupes, tooLong };
}

// ---------- DOCX ----------
function u16(dv, off) { return dv.getUint16(off, true); }
function u32(dv, off) { return dv.getUint32(off, true); }

async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function docxToText(buffer) {
  const bytes = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  // locate end-of-central-directory record
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 70000); i--) {
    if (u32(dv, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ملف Word غير صالح');
  const count = u16(dv, eocd + 10);
  let off = u32(dv, eocd + 16);
  let target = null;
  for (let i = 0; i < count; i++) {
    if (u32(dv, off) !== 0x02014b50) break;
    const method = u16(dv, off + 10);
    const compSize = u32(dv, off + 20);
    const nameLen = u16(dv, off + 28);
    const extraLen = u16(dv, off + 30);
    const commentLen = u16(dv, off + 32);
    const localOff = u32(dv, off + 42);
    const name = new TextDecoder().decode(bytes.subarray(off + 46, off + 46 + nameLen));
    if (name === 'word/document.xml') {
      target = { method, compSize, localOff };
      break;
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  if (!target) throw new Error('مفيش نص جوه ملف Word ده');
  const lNameLen = u16(dv, target.localOff + 26);
  const lExtraLen = u16(dv, target.localOff + 28);
  const dataStart = target.localOff + 30 + lNameLen + lExtraLen;
  const comp = bytes.subarray(dataStart, dataStart + target.compSize);
  const xmlBytes = target.method === 0 ? comp : await inflateRaw(comp);
  let xml = new TextDecoder().decode(xmlBytes);
  xml = xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  return xml;
}

// ---------- PDF via Gemini (Arabic-safe text extraction) ----------
function b64FromBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

export async function pdfToText(env, buffer, model = null) {
  model = model || env.GEMINI_MODEL || 'gemini-flash-lite-latest';
  if (!env.GEMINI_API_KEY) throw new Error('محتاج مفتاح Gemini لقراءة PDF');
  const body = {
    contents: [
      {
        parts: [
          { inline_data: { mime_type: 'application/pdf', data: b64FromBuffer(buffer) } },
          {
            text:
              'استخرج كل النصوص العربية الموجودة في هذا الملف حرفيًا كما هي، بدون أي إضافة أو تعليق أو ترقيم من عندك. ' +
              'حافظ على الفاصل || إن وُجد في الملف يفصل بين نص ونص. ' +
              'اكتب النتيجة نصًا خالصًا فقط.',
          },
        ],
      },
    ],
    generationConfig: { temperature: 0, maxOutputTokens: 8192 },
  };
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  );
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Gemini: ${data?.error?.message || res.status}`);
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts.map((p) => p.text || '').join('\n').trim();
  if (!text) throw new Error('Gemini رجع نص فاضي');
  return text;
}

// ---------- Audio transcription ----------
// Order: Gemini (free tier, already configured) -> Groq whisper (optional key) -> Workers AI whisper.
// Workers AI has a small daily free neuron budget that other Workers on the same account can use up,
// so it is the last resort rather than the primary engine.
export async function transcribe(env, buffer, filename = 'audio.ogg') {
  const b64 = b64FromBuffer(buffer);
  const mime = /\.(mp3)$/i.test(filename) ? 'audio/mp3'
    : /\.(wav)$/i.test(filename) ? 'audio/wav'
    : /\.(m4a|mp4)$/i.test(filename) ? 'audio/mp4'
    : /\.(flac)$/i.test(filename) ? 'audio/flac'
    : 'audio/ogg';

  if (env.GEMINI_API_KEY) {
   const models = [env.GEMINI_TRANSCRIBE_MODEL || 'gemini-3.5-transcribe', env.GEMINI_MODEL || 'gemini-flash-lite-latest'];
   for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [
              { inline_data: { mime_type: mime, data: b64 } },
              { text: 'فرّغ هذا المقطع الصوتي إلى نص عربي حرفيًا كما هو مسموع، بدون أي تعليق أو إضافة أو ترقيم من عندك. لو فيه أكثر من فكرة منفصلة اكتب كل واحدة في سطر.' },
            ] }],
            generationConfig: { temperature: 0, maxOutputTokens: 4096 },
          }),
        }
      );
      const data = await res.json().catch(() => null);
      const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('\n').trim();
      if (res.ok && text) return { text, engine: `gemini:${model}` };
    } catch (_) { /* next model */ }
   }
  }

  if (env.GROQ_API_KEY) {
    try {
      const fd = new FormData();
      fd.append('file', new Blob([new Uint8Array(buffer)]), filename);
      fd.append('model', 'whisper-large-v3');
      fd.append('language', 'ar');
      fd.append('response_format', 'json');
      const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.GROQ_API_KEY}` },
        body: fd,
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.text) return { text: String(data.text).trim(), engine: 'groq' };
    } catch (_) { /* next engine */ }
  }

  try {
    const out = await env.AI.run('@cf/openai/whisper-large-v3-turbo', { audio: b64 });
    const text = (out?.text || '').trim();
    if (text) return { text, engine: 'workers-ai' };
  } catch (_) { /* give up */ }

  return { text: '', engine: null };
}

// Handle a document/audio message the admin sent to the bot
export async function ingestUploadedFile(env, msg, doc) {
  const name = (doc.file_name || '').toLowerCase();
  const mime = doc.mime_type || '';
  const batch = batchId();
  const isAudio = mime.startsWith('audio/') || /\.(mp3|ogg|m4a|wav|opus|oga|flac)$/.test(name);
  if (isAudio) {
    const { buffer } = await downloadFile(env, doc.file_id);
    const { text, engine } = await transcribe(env, buffer, doc.file_name || 'audio.ogg');
    if (!text) return { ok: false, reason: 'التفريغ الصوتي فشل', batch };
    const res = await addItems(env, smartSplit(text).map((t) => ({ kind: 'text', text: t })), {
      source: 'audio',
      batch,
    });
    return { ok: true, ...res, batch, engine, preview: text.slice(0, 300) };
  }
  if (mime === 'text/plain' || name.endsWith('.txt') || name.endsWith('.md') || name.endsWith('.csv')) {
    const { buffer } = await downloadFile(env, doc.file_id);
    const raw = new TextDecoder().decode(buffer);
    const items = splitPlainText(raw).map((t) => ({ kind: 'text', text: t }));
    const res = await addItems(env, items, { source: 'file', batch });
    return { ok: true, ...res, batch, preview: items.slice(0, 3).map((i) => i.text).join(' | ') };
  }
  if (name.endsWith('.docx') || mime.includes('wordprocessingml')) {
    const { buffer } = await downloadFile(env, doc.file_id);
    const raw = await docxToText(buffer);
    const items = smartSplit(raw).map((t) => ({ kind: 'text', text: t }));
    const res = await addItems(env, items, { source: 'file', batch });
    return { ok: true, ...res, batch, preview: items.slice(0, 3).map((i) => i.text).join(' | ') };
  }
  if (name.endsWith('.pdf') || mime === 'application/pdf') {
    const { buffer } = await downloadFile(env, doc.file_id);
    const raw = await pdfToText(env, buffer);
    const items = smartSplit(raw).map((t) => ({ kind: 'text', text: t }));
    const res = await addItems(env, items, { source: 'file', batch });
    return { ok: true, ...res, batch, preview: items.slice(0, 3).map((i) => i.text).join(' | ') };
  }
  return { ok: false, reason: 'نوع الملف مش مدعوم', batch };
}

// Store a post that arrived from a source channel.
// Text (and PDF / Word / audio) becomes text items split on "||" so every quote is its own queue entry.
// Stickers, photos, videos and other files are relayed as they are.
export async function ingestChannelPost(env, post, transcribeOn) {
  const chatId = String(post.chat.id);
  const batch = batchId();
  const text = post.text || post.caption || '';
  const meta = { source: 'channel', sourceChat: chatId, sourceMsg: post.message_id, batch };

  const asText = async (raw) => {
    const items = smartSplit(raw).map((t) => ({ kind: 'text', text: t }));
    const res = await addItems(env, items, meta);
    return res;
  };

  if (post.audio || post.voice) {
    const file = post.audio || post.voice;
    if (!transcribeOn) return { kind: 'audio_text', added: 0, skipped: 'transcribe off' };
    try {
      const { buffer } = await downloadFile(env, file.file_id);
      const { text: tr, engine } = await transcribe(env, buffer, file.file_name || 'audio.ogg');
      if (!tr) return { kind: 'audio_text', added: 0, skipped: 'empty transcription' };
      const res = await asText(tr);
      return { kind: 'audio_text', ...res, engine };
    } catch (e) {
      return { kind: 'audio_text', added: 0, skipped: String(e.message || e) };
    }
  }

  if (post.photo && post.photo.length) {
    const best = post.photo[post.photo.length - 1];
    const res = await addItems(env, [{ kind: 'photo', fileId: best.file_id, text }], meta);
    return { kind: 'photo', ...res };
  }

  if (post.video) {
    const res = await addItems(env, [{ kind: 'video', fileId: post.video.file_id, text }], meta);
    return { kind: 'video', ...res };
  }

  if (post.sticker) {
    const res = await addItems(env, [{ kind: 'sticker', fileId: post.sticker.file_id, text: '' }], meta);
    return { kind: 'sticker', ...res };
  }

  if (post.animation) {
    const res = await addItems(env, [{ kind: 'animation', fileId: post.animation.file_id, text }], meta);
    return { kind: 'animation', ...res };
  }

  if (post.document) {
    const doc = post.document;
    const name = (doc.file_name || '').toLowerCase();
    const mime = doc.mime_type || '';
    const isPdf = name.endsWith('.pdf') || mime === 'application/pdf';
    const isDocx = name.endsWith('.docx') || mime.includes('wordprocessingml');
    const isAudioDoc = mime.startsWith('audio/') || /\.(mp3|ogg|oga|m4a|wav|opus|flac|aac|amr)$/.test(name);
    try {
      if (isPdf || isDocx || isAudioDoc) {
        const { buffer } = await downloadFile(env, doc.file_id);
        let raw = '';
        if (isPdf) raw = await pdfToText(env, buffer);
        else if (isDocx) raw = await docxToText(buffer);
        else {
          const { text: tr } = await transcribe(env, buffer, doc.file_name || 'audio.ogg');
          raw = tr || '';
        }
        if (!raw.trim()) return { kind: 'text', added: 0, skipped: 'empty extraction' };
        const res = await asText(raw);
        return { kind: 'text', ...res };
      }
    } catch (e) {
      return { kind: 'text', added: 0, skipped: String(e.message || e) };
    }
    const res = await addItems(env, [{ kind: 'document', fileId: doc.file_id, text }], meta);
    return { kind: 'document', ...res };
  }

  if (text) {
    const res = await asText(text);
    return { kind: 'text', ...res };
  }
  return { kind: null, added: 0 };
}
