// Send a notice to every admin (owner + admins table)
import { all } from './db.js';
import { sendMessage } from './tg.js';

export async function notifyAdmins(env, text, extra = {}) {
  const ids = new Set();
  if (env.SUPER_ADMIN_ID) ids.add(String(env.SUPER_ADMIN_ID));
  const rows = await all(env, 'SELECT user_id FROM admins');
  for (const r of rows) ids.add(String(r.user_id));
  for (const id of ids) {
    try {
      await sendMessage(env, id, text, extra);
    } catch (_) { /* one bad admin must not stop the rest */ }
  }
}
