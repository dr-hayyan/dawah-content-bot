// Small shared helpers

export const nowIso = () => new Date().toISOString();

export function addMinutesIso(baseIso, minutes) {
  const t = baseIso ? new Date(baseIso).getTime() : Date.now();
  return new Date(t + minutes * 60000).toISOString();
}

export function minutesBetween(aIso, bIso = nowIso()) {
  return (new Date(bIso).getTime() - new Date(aIso).getTime()) / 60000;
}

// Format an ISO instant in the bot's display timezone (Africa/Cairo by default)
export function fmtTime(iso, offsetMinutes = 120) {
  if (!iso) return '—';
  const d = new Date(new Date(iso).getTime() + offsetMinutes * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function fmtAgo(iso, offsetMinutes = 120) {
  if (!iso) return 'لسه ما اشتغلش';
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'دلوقتي';
  if (mins < 60) return `من ${mins} دقيقة`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `من ${h} ساعة`;
  const d = Math.floor(h / 24);
  return `من ${d} يوم`;
}

export function humanInterval(minutes) {
  if (!minutes) return 'افتراضي';
  if (minutes % 1440 === 0) return `كل ${minutes / 1440} يوم`;
  if (minutes % 60 === 0) return `كل ${minutes / 60} ساعة`;
  return `كل ${minutes} دقيقة`;
}

export async function sha256(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function esc(s) {
  return String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}

export function clip(s, n = 120) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

export function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// Split a blob of text into separate quotes on the "||" separator
export function splitQuotes(raw) {
  if (!raw) return [];
  return String(raw)
    .split(/\|\|/)
    .map((s) => s.replace(/\r/g, '').trim())
    .filter((s) => s.length > 0);
}

export function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
