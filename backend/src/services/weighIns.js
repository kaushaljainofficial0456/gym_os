// ============================================================
// WEIGH-INS -- one a day, and the profile follows the newest.
//
// Weighing in twice on one day used to store two rows, and Progress
// draws a day as the average of its rows: a typo of 78.4 corrected to
// 87.4 was drawn as 82.9, a weight nobody ever had.
// ============================================================
import { id, now } from '../ids.js';

/** Store a day's weight, replacing what was already logged that day. */
export async function saveWeighIn(db, clientId, date, kg, source = 'manual') {
  const same = await db.q1(
    'SELECT id FROM weight_logs WHERE client_id = ? AND date = ? ORDER BY created_at DESC LIMIT 1', [clientId, date]);
  if (same) return db.run('UPDATE weight_logs SET weight = ?, source = ? WHERE id = ?', [kg, source, same.id]);
  return db.run('INSERT INTO weight_logs (id, client_id, date, weight, source, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id('wlg'), clientId, date, kg, source, now()]);
}

/** clients.current_weight is the newest weigh-in, whichever one changed.
 *  With none left it keeps the last figure the gym was given. */
export async function syncCurrentWeight(db, clientId) {
  const last = await db.q1(
    'SELECT weight FROM weight_logs WHERE client_id = ? ORDER BY date DESC, created_at DESC LIMIT 1', [clientId]);
  if (last) await db.run('UPDATE clients SET current_weight = ? WHERE id = ?', [last.weight, clientId]);
}
