// ============================================================
// WHAT JARVIS HAS LEARNED FROM THE HOSTED MODELS, for the operator.
//   node scripts/jarvis-learned.js              how much is kept, and calls saved
//   node scripts/jarvis-learned.js --top 30     the questions reused the most
//   node scripts/jarvis-learned.js --drop <id>  take one out (as "that's wrong" does)
// Reads DATABASE_URL like every other script here. The rows hold general
// questions and answers only: no gym, no user (services/jarvis/answers.js).
// ============================================================
import { pathToFileURL } from 'node:url';
import { getDb } from '../src/db.js';
import { learnedStats, retire } from '../src/services/jarvis/answers.js';

const WHAT = { answer: 'general answers', chat: 'small talk', draft: 'written messages', plan: 'what a request meant' };

export async function report(db, { top = 0 } = {}) {
  const rows = await learnedStats(db);
  if (!rows.length) return ['Nothing is kept yet. Answers are kept as owners ask a hosted model general questions.'];
  const out = rows.map((r) => `${(WHAT[r.kind] || r.kind).padEnd(22)} kept ${String(r.kept).padStart(6)} | reused ${String(r.reused).padStart(7)} | learned wordings ${String(r.reworded).padStart(5)} | taken out as wrong ${r.wrong}`);
  out.push(`Calls to a hosted model saved: ${rows.reduce((a, r) => a + r.reused, 0)}`);
  if (top) {
    const list = await db.q("SELECT id, question, uses FROM jarvis_answers WHERE question IS NOT NULL AND retired = 0 AND expires_at > ? ORDER BY uses DESC LIMIT ?", [new Date().toISOString(), top]);
    out.push('', ...list.map((r) => `${String(r.uses).padStart(6)}  ${r.question}  (${r.id})`));
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = (f) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : null; };
  try {
    const db = await getDb();
    if (at('--drop')) console.log((await retire(db, at('--drop'))) ? 'Taken out.' : 'No answer with that id.');
    else console.log((await report(db, { top: Math.min(200, Number(at('--top')) || 0) })).join('\n'));
    process.exit(0);
  } catch (e) { console.error(`Could not read it: ${e.message}`); process.exit(1); }
}
