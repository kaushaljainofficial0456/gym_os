// Plans dataset sentences with Jarvis (rules + trained tier, no model) and
// reports what it would do. Dataset files are read as data only.
// usage: JARVIS_DATASETS=D:/jarvis-datasets node scripts/jarvis-public-sets.js notforme|yesno [out.json]
// The datasets are never committed (licences: JARVIS_TRAINING_DATASET_RESEARCH.md).
import fs from 'node:fs';
import path from 'node:path';
const B = new URL('../src/', import.meta.url).href;
const { plan } = await import(B + 'services/jarvis/planner.js');
const { jarvisConfig } = await import(B + 'services/jarvis/config.js');
const { getAction } = await import(B + 'services/jarvis/registry.js');
const parser = await import(B + 'services/jarvis/parser.js');
const { ALL_PERMISSIONS } = await import(B + 'services/manager/permissions.js');
const { dayKey } = await import(B + 'utils/time.js');
const env = { today: dayKey(new Date(), 'Asia/Kolkata'), tz: 'Asia/Kolkata' };
const portal = { role: 'GYM_OWNER', permissions: ALL_PERMISSIONS };
const cfg = { ...jarvisConfig(), llmProvider: 'none' };
const D = process.env.JARVIS_DATASETS || process.argv[4] || '';
if (!D || !fs.existsSync(D)) { console.error('Set JARVIS_DATASETS to the folder holding clinc150/, massive/1.1/ and sgd/ (see JARVIS_TRAINING_GUIDE.md).'); process.exit(2); }
const [mode, outFile] = process.argv.slice(2);

async function outcome(text) {
  const r = await plan(text, { cfg, env, portal, context: {}, addressed: true });
  const steps = r.steps || [];
  const risks = steps.map((s) => getAction(s.action)?.risk || '?');
  const kind = steps.length ? (risks.some((x) => x !== 'L1') ? 'change' : (steps.every((s) => s.action === 'nav.open' || s.action === 'help.capabilities') ? 'page' : 'read'))
    : r.talk || r.chit ? 'talk' : r.unsupported ? 'unsupported' : 'none';
  return { kind, actions: steps.map((s) => s.action).join('+'), brain: r.brain, guessed: steps.some((s) => s.guessed) };
}

if (mode === 'notforme') {
  const sets = [];
  const clinc = JSON.parse(fs.readFileSync(`${D}/clinc150/data_full.json`, 'utf8'));
  for (const split of Object.keys(clinc)) for (const [text, intent] of clinc[split]) sets.push({ src: 'clinc', intent, text });
  for (const loc of ['en-US', 'hi-IN']) for (const line of fs.readFileSync(`${D}/massive/1.1/data/${loc}.jsonl`, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const j = JSON.parse(line);
    sets.push({ src: `massive-${loc}`, intent: j.intent, text: j.utt });
  }
  const res = [];
  const t0 = Date.now();
  for (const s of sets) res.push({ ...s, ...(await outcome(s.text)) });
  const by = {};
  for (const r of res) { const k = r.src; by[k] ||= { n: 0 }; by[k].n++; by[k][r.kind] = (by[k][r.kind] || 0) + 1; }
  console.log(JSON.stringify(by, null, 1), `${((Date.now() - t0) / res.length).toFixed(1)} ms each`);
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(res.filter((r) => r.kind === 'change' || r.kind === 'read')));
} else if (mode === 'yesno') {
  const turns = [];
  for (const split of ['train', 'dev', 'test']) {
    const dir = `${D}/sgd/dstc8-schema-guided-dialogue-master/${split}`;
    for (const f of fs.readdirSync(dir).filter((x) => /^dialogues_\d+\.json$/.test(x))) {
      for (const d of JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) {
        let prev = null;
        for (const t of d.turns) {
          if (t.speaker === 'USER') {
            const acts = [...new Set(t.frames.flatMap((fr) => fr.actions.map((a) => a.act)))].sort();
            const sys = prev ? [...new Set(prev.frames.flatMap((fr) => fr.actions.map((a) => a.act)))] : [];
            turns.push({ text: t.utterance, acts: acts.join('+'), afterConfirm: sys.includes('CONFIRM') || sys.includes('OFFER_INTENT') });
          }
          prev = t;
        }
      }
    }
  }
  const seen = new Set();
  const uniq = turns.filter((t) => { const k = t.text.toLowerCase().trim(); if (seen.has(k)) return false; seen.add(k); return true; });
  const YESACTS = /^(?:AFFIRM|AFFIRM_INTENT)(?:\+THANK_YOU)?$|^THANK_YOU\+(?:AFFIRM|AFFIRM_INTENT)$/;
  const NOACTS = /^(?:NEGATE|NEGATE_INTENT)(?:\+THANK_YOU)?$|^NEGATE\+THANK_YOU$|^(?:NEGATE_INTENT\+THANK_YOU|THANK_YOU\+NEGATE(?:_INTENT)?)$/;
  const { confirmReply } = await import(B + 'services/jarvis/replies.js');
  const reply = process.env.OLD ? ((s) => (parser.isYes(s) ? 'yes' : parser.isNo(s) ? 'no' : null)) : confirmReply;
  const out = { yes: { n: 0, ok: 0, miss: [] }, no: { n: 0, ok: 0, miss: [] }, other: { n: 0, falseYes: [], falseNo: [] } };
  for (const t of uniq) {
    const r = reply(t.text);
    if (YESACTS.test(t.acts)) { out.yes.n++; if (r === 'yes') out.yes.ok++; else out.yes.miss.push(t.text); if (r === 'no') out.other.falseNo.push(`[AFFIRM] ${t.text}`); }
    else if (NOACTS.test(t.acts)) { out.no.n++; if (r === 'no') out.no.ok++; else out.no.miss.push(t.text); if (r === 'yes') out.other.falseYes.push(`[NEGATE] ${t.text}`); }
    else { out.other.n++; if (r === 'yes') out.other.falseYes.push(`[${t.acts}] ${t.text}`); if (r === 'no') out.other.falseNo.push(`[${t.acts}] ${t.text}`); }
  }
  console.log(`unique user turns ${uniq.length}`);
  console.log(`plain yes: ${out.yes.ok}/${out.yes.n} read as yes (${(100 * out.yes.ok / out.yes.n).toFixed(1)}%)`);
  console.log(`plain no:  ${out.no.ok}/${out.no.n} read as no (${(100 * out.no.ok / out.no.n).toFixed(1)}%)`);
  console.log(`everything else (${out.other.n}): read as yes ${out.other.falseYes.length}, read as no ${out.other.falseNo.length}`);
  const askN = uniq.filter((t) => reply(t.text) === 'ask').length; console.log(`kept waiting and asked yes-or-no: ${askN}`);
  // what Jarvis says to thanks/bye-only turns with nothing pending
  const tb = uniq.filter((t) => /^(?:THANK_YOU|GOODBYE|THANK_YOU\+GOODBYE|GOODBYE\+THANK_YOU)$/.test(t.acts));
  const tbo = {}; const tbBad = [];
  for (const t of tb) { const o = await outcome(t.text); tbo[o.kind] = (tbo[o.kind] || 0) + 1; if (o.kind !== 'talk') tbBad.push(`${o.kind} ${o.actions} | ${t.text}`); }
  console.log(`thanks/bye-only turns, nothing pending (${tb.length}):`, JSON.stringify(tbo));
  if (outFile) fs.writeFileSync(outFile, JSON.stringify({ ...out, tbBad }, null, 1));
}
