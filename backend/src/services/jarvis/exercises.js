/**
 * Exercises as an owner says them -- "front Scott hip abduction leg press
 * and leg extension" -- matched to the gym's exercise library.
 *
 * Speech gives no commas and mishears names ("front Scott" is Front Squat),
 * so a spoken list is split where the library says one exercise ends and the
 * next begins: every stretch of words must be an exercise the library has,
 * by its words or by how they sound. A stretch that is no exercise in the
 * library is kept by the words the owner used, and said so on the card --
 * never swapped for a different exercise that merely shares a word.
 */

const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
const singular = (w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w);

/** How a word sounds, roughly: "scott" and "squat" are both "skt". */
export function soundKey(w) {
  const s = String(w || '').toLowerCase().replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/[cq]/g, 'k').replace(/x/g, 'ks').replace(/z/g, 's').replace(/w/g, 'v');
  if (!s) return '';
  return (s[0] + s.slice(1).replace(/[aeiouyh]/g, '')).replace(/(.)\1+/g, '$1');
}

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return dp[a.length][b.length];
}

function wordScore(said, name) {
  if (said === name || singular(said) === singular(name)) return 1;
  if (said.length >= 3 && name.length >= 3 && soundKey(said) === soundKey(name)) return 0.85;
  if (said.length >= 5 && name.length >= 5 && editDistance(said, name) <= 1) return 0.75;
  return 0;
}

// Words a name may carry that the owner leaves out ("hip abduction" is the
// machine): a tie between two exercises goes to the one whose extra words
// are only these.
const PLAIN = new Set(['machine', 'barbell', 'bodyweight']);

/** How well the spoken words fit one library exercise, 0..1. */
function fit(said, entry) {
  const used = new Set();
  let sum = 0;
  for (const s of said) {
    let best = 0;
    let at = -1;
    entry.words.forEach((n, i) => { if (used.has(i)) return; const sc = wordScore(s, n); if (sc > best) { best = sc; at = i; } });
    if (at >= 0 && best > 0) used.add(at);
    else return 0; // a word that is in no part of the name: not this exercise
    sum += best;
  }
  const extra = entry.words.filter((_, i) => !used.has(i));
  const coverage = used.size / entry.words.length;
  return (sum / said.length) * (0.6 + 0.4 * coverage) - (extra.some((w) => !PLAIN.has(w)) ? 0.01 : 0);
}

const MIN_FIT = 0.72;

/**
 * The library exercise these words name, or null. Words that fit several
 * exercises equally well ("dips": bench, chest, ring or weighted?) name none
 * of them: { ambiguous: true } -- unless the library's own aliases say which
 * ("squats" is the Back Squat).
 */
export function bestExercise(said, library) {
  let top = 0;
  let tied = [];
  for (const e of library) {
    const sc = fit(said, e);
    if (sc < MIN_FIT) continue;
    if (sc > top + 1e-9) { top = sc; tied = [e]; } else if (Math.abs(sc - top) < 1e-9) tied.push(e);
  }
  if (!tied.length) return null;
  const ids = new Set(tied.map((e) => e.id));
  if (ids.size === 1) return { entry: tied.find((e) => !e.alias) || tied[0], score: top };
  // the exercise called exactly that ("hip thrust" is Hip Thrust, though
  // the barbell one is also known by it), else the one alias that says it
  const named = tied.filter((e) => !e.alias && e.words.length === said.length);
  if (named.length === 1) return { entry: named[0], score: top };
  const exact = tied.filter((e) => e.alias && e.words.length === said.length);
  if (new Set(exact.map((e) => e.id)).size === 1) return { entry: exact[0], score: top };
  return { ambiguous: true, score: top };
}

/** Library rows (and the library's aliases) ready for matching. */
export function indexLibrary(rows, aliases = []) {
  const byId = new Map((rows || []).filter((r) => r?.name).map((r) => [r.id, r.name]));
  const out = [...byId].map(([id, name]) => ({ id, name, words: words(String(name).replace(/-/g, ' ')) }));
  for (const a of aliases || []) {
    const name = byId.get(a.exercise_id);
    if (name && a.alias) out.push({ id: a.exercise_id, name, words: words(String(a.alias).replace(/-/g, ' ')), alias: true });
  }
  out.vocab = new Set(out.flatMap((e) => e.words));
  return out;
}

/* "pull down" is the library's "pulldown"; "pushups" its "push up" */
function fitWords(toks, vocab) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    if (b && (vocab.has(a + b) || vocab.has(singular(a + b))) && !(vocab.has(a) && vocab.has(b) && !vocab.has(singular(a + b)) && !vocab.has(a + b))) { out.push(a + b); i += 1; continue; }
    if (!vocab.has(a) && !vocab.has(singular(a))) {
      const cut = [...Array(a.length - 3).keys()].map((k) => k + 2).find((k) => vocab.has(a.slice(0, k)) && (vocab.has(a.slice(k)) || vocab.has(singular(a.slice(k)))));
      if (cut) { out.push(a.slice(0, cut), a.slice(cut)); continue; }
    }
    out.push(a);
  }
  return out;
}

const titleCase = (s) => String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase());

/**
 * Split a spoken list into exercises and match each one.
 * Returns [{ said, id, name, matched }] in the order said.
 */
export function matchExercises(text, rows, aliases) {
  const library = Array.isArray(rows) && rows[0]?.words ? rows : indexLibrary(rows, aliases);
  const vocab = library.vocab || new Set(library.flatMap((e) => e.words));
  const out = [];
  // commas and "and" end an exercise when the owner gives them; speech often doesn't
  const chunks = String(text || '').split(/\s*(?:,|;|\band\b|\bthen\b|\bplus\b|&|\n)\s*/i).map((c) => c.trim()).filter(Boolean);
  for (const chunk of chunks) {
    const toks = fitWords(words(chunk.replace(/-/g, ' ')).filter((w) => !/^(?:the|a|an|some|also|exercise|exercises|of)$/.test(w)), vocab);
    if (!toks.length) continue;
    // best[i]: the best way to read toks[0..i) as library exercises only
    const best = new Array(toks.length + 1).fill(null);
    best[0] = { value: 0, parts: [] };
    for (let i = 1; i <= toks.length; i++) {
      for (let len = 1; len <= Math.min(5, i); len++) {
        const prev = best[i - len];
        if (!prev) continue;
        const hit = bestExercise(toks.slice(i - len, i), library);
        if (!hit) continue;
        const said = toks.slice(i - len, i).join(' ');
        // a word that fits several exercises is kept as said, valued below a match
        const value = prev.value + (hit.ambiguous ? 0.5 : hit.score) * len;
        const part = hit.ambiguous ? { said, id: null, name: titleCase(said).slice(0, 100), matched: false, ambiguous: true } : { said, id: hit.entry.id, name: hit.entry.name, matched: true };
        if (!best[i] || value > best[i].value + 1e-9 || (Math.abs(value - best[i].value) < 1e-9 && prev.parts.length + 1 < best[i].parts.length)) {
          best[i] = { value, parts: [...prev.parts, part] };
        }
      }
    }
    if (best[toks.length]) out.push(...best[toks.length].parts);
    else out.push({ said: toks.join(' '), id: null, name: titleCase(toks.join(' ')).slice(0, 100), matched: false });
  }
  // the same exercise said twice is listed once
  const seen = new Set();
  return out.filter((x) => { const k = x.id || x.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 30);
}
