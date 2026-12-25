// Telegram Bot API helpers
const API = 'https://api.telegram.org';

export class TgError extends Error {
  constructor(method, code, description, retryAfter) {
    super(`${method}: ${code} ${description}`);
    this.method = method;
    this.code = code;
    this.description = description || '';
    this.retryAfter = retryAfter || 0;
  }
}

const TIMEOUT_MS = 15000;

async function post(env, method, params, isForm = false) {
  const token = env.BOT_TOKEN;
  if (!token) throw new TgError(method, 0, 'BOT_TOKEN missing');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: isForm ? undefined : { 'content-type': 'application/json' },
      body: isForm ? params : JSON.stringify(params),
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function call(env, method, params = {}, attempt = 0) {
  let res;
  try {
    res = await post(env, method, params);
  } catch (e) {
    // network error or timeout: retry once after a short wait
    if (attempt < 2) {
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      return call(env, method, params, attempt + 1);
    }
    throw new TgError(method, 0, `network: ${e?.message || e}`);
  }
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  if (!data || data.ok !== true) {
    const code = data?.error_code || res.status;
    const desc = data?.description || `HTTP ${res.status}`;
    const retry = data?.parameters?.retry_after || 0;
    // server-side hiccups and flood waits are worth one quiet retry
    if (attempt < 1 && (code >= 500 || code === 429)) {
      const waitMs = code === 429 ? Math.min((retry || 3) * 1000, 5000) : 1500;
      await new Promise((r) => setTimeout(r, waitMs));
      return call(env, method, params, attempt + 1);
    }
    throw new TgError(method, code, desc, retry);
  }
  return data.result;
}

export const getMe = (env) => call(env, 'getMe');
export const getChat = (env, chat_id) => call(env, 'getChat', { chat_id });
export const getChatMember = (env, chat_id, user_id) => call(env, 'getChatMember', { chat_id, user_id });
export const answerCallback = (env, id, text, alert = false) =>
  call(env, 'answerCallbackQuery', { callback_query_id: id, text, show_alert: alert }).catch(() => null);

export const setWebhook = (env, url, secret) =>
  call(env, 'setWebhook', {
    url,
    secret_token: secret,
    allowed_updates: ['message', 'edited_message', 'callback_query', 'channel_post', 'edited_channel_post', 'my_chat_member'],
    drop_pending_updates: true,
  });

export const deleteWebhook = (env) => call(env, 'deleteWebhook', { drop_pending_updates: false });

export function sendMessage(env, chat_id, text, extra = {}) {
  return call(env, 'sendMessage', { chat_id, text, disable_web_page_preview: true, ...extra });
}
export function editMessageText(env, chat_id, message_id, text, extra = {}) {
  return call(env, 'editMessageText', { chat_id, message_id, text, disable_web_page_preview: true, ...extra });
}
export function sendPhoto(env, chat_id, file_id, extra = {}) {
  return call(env, 'sendPhoto', { chat_id, photo: file_id, ...extra });
}
export function sendVideo(env, chat_id, file_id, extra = {}) {
  return call(env, 'sendVideo', { chat_id, video: file_id, ...extra });
}
export function sendDocument(env, chat_id, file_id, extra = {}) {
  return call(env, 'sendDocument', { chat_id, document: file_id, ...extra });
}
export async function sendDocumentData(env, chat_id, data, filename, extra = {}) {
  const fd = new FormData();
  fd.append('chat_id', String(chat_id));
  fd.append('document', new Blob([data], { type: 'application/json' }), filename);
  for (const [k, v] of Object.entries(extra)) fd.append(k, String(v));
  const res = await fetch(`${API}/bot${env.BOT_TOKEN}/sendDocument`, { method: 'POST', body: fd });
  const out = await res.json().catch(() => null);
  if (!out || out.ok !== true) throw new TgError('sendDocument', out?.error_code || res.status, out?.description || 'upload failed');
  return out.result;
}

export function sendAudio(env, chat_id, file_id, extra = {}) {
  return call(env, 'sendAudio', { chat_id, audio: file_id, ...extra });
}
export function sendSticker(env, chat_id, file_id, extra = {}) {
  return call(env, 'sendSticker', { chat_id, sticker: file_id, ...extra });
}
export function sendAnimation(env, chat_id, file_id, extra = {}) {
  return call(env, 'sendAnimation', { chat_id, animation: file_id, ...extra });
}
export function copyMessage(env, chat_id, from_chat_id, message_id, extra = {}) {
  return call(env, 'copyMessage', { chat_id, from_chat_id, message_id, ...extra });
}

// Download a file from Telegram (max 20MB via Bot API) into an ArrayBuffer
export async function downloadFile(env, file_id) {
  const f = await call(env, 'getFile', { file_id });
  const path = f.file_path;
  const url = `${API}/file/bot${env.BOT_TOKEN}/${path}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  return { buffer: buf, path, size: buf.byteLength };
}

export function isChatAdminError(err) {
  const d = (err?.description || '').toLowerCase();
  return (
    d.includes('not enough rights') ||
    d.includes('chat_admin_required') ||
    d.includes('bot is not a member') ||
    d.includes('chat not found') ||
    d.includes('not a member of the chat') ||
    d.includes('have no rights') ||
    d.includes('bot was kicked')
  );
}
