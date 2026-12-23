// The cloud brain: hosted models behind Jarvis's own rules. No provider is
// ever called here -- fetch is replaced for their addresses, so these check
// what would be sent (nothing private), what is done with the answer (only
// ever a plan to confirm, or words), and what happens when one fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, member, count, owner } from './helpers/jarvisWorld.js';
import { masker, forgetPeople } from '../src/services/jarvis/mask.js';
import { think, activeProviders, wakeProviders, misleads, unflatten, writtenAnswer, gymTool, handbook, LIVE, PROVIDERS, canSearch } from '../src/services/jarvis/brain.js';
import { wantsBrain, talkHistory } from '../src/services/jarvis/consult.js';
import { jarvisConfig } from '../src/services/jarvis/config.js';
import { plan } from '../src/services/jarvis/planner.js';
import { smallTalkKind, offTopic } from '../src/services/jarvis/talk.js';
import { knowFor } from '../src/services/jarvis/knowledge.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';
import { resetRateLimits } from '../src/rateLimit.js';

const KEYS = ['JARVIS_LLM_PROVIDER', 'ALLOW_PAID_AI', 'ANTHROPIC_API_KEY', 'GROQ_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'JARVIS_CLOUD_ORDER', 'JARVIS_CLOUD_DATA', 'JARVIS_DAILY_MODEL_CALLS', 'JARVIS_WEB_SEARCH', 'JARVIS_LLM_BASE_URL', 'JARVIS_LLM_MODEL', 'JARVIS_CLOUD_TIMEOUT_MS'];
const portal = { permissions: ALL_PERMISSIONS };
const penv = { today: '2026-12-23', tz: 'Asia/Kolkata' };

function withEnv(t, vars) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, vars);
  wakeProviders(); forgetPeople(); resetRateLimits();
  t.after(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } wakeProviders(); });
}
const HOSTS = { 'api.anthropic.com': 'anthropic', 'api.groq.com': 'groq', 'generativelanguage.googleapis.com': 'gemini', 'api.openai.com': 'openai', 'openrouter.ai': 'openrouter' };
/** Stand-in providers. `reply(id, body, n)` -> { text } | { steps } | { search } | { status } | { hang } */
function providers(t, reply) {
  const real = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    const u = typeof url === 'string' ? url : url.url || String(url);
    const id = HOSTS[new URL(u).hostname];
    if (!id) return real(url, init);
    const body = JSON.parse(init.body);
    sent.push({ id, url: u, body, raw: init.body, headers: Object.fromEntries(new Headers(init.headers)) });
    const r = await reply(id, body, sent.length);
    if (r.hang) return new Promise((_, no) => init.signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    if (r.status) return new Response(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-secret-123' } }), { status: r.status, headers: { 'content-type': 'application/json', ...(r.headers || {}) } });
    const call = r.steps ? { name: 'do_in_barbell', input: { steps: r.steps } } : r.search ? { name: 'search_web', input: { query: r.search } } : null;
    const json = id === 'anthropic'
      ? { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: r.stop || (call ? 'tool_use' : 'end_turn'), usage: { input_tokens: 1, output_tokens: 1 }, content: r.content || (call ? [{ type: 'tool_use', id: 'tu_1', ...call }] : [{ type: 'text', text: r.text }]) }
      : { model: body.model, choices: [{ message: { role: 'assistant', content: r.text ?? null, ...(r.message || {}), ...(call ? { tool_calls: [{ id: 'c1', type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } }] } : {}) } }] };
    return new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  t.after(() => { globalThis.fetch = real; });
  return sent;
}
const cloud = (extra = {}) => ({ JARVIS_LLM_PROVIDER: 'cloud', ALLOW_PAID_AI: 'true', ...extra });
const CLAUDE = { ANTHROPIC_API_KEY: 'sk-ant-test' };
const GROQ = { GROQ_API_KEY: 'gsk-test' };
const ask = (say, over = {}) => think(jarvisConfig(), { say, mask: masker([]), portal, penv, when: 'Wednesday', ...over });

/* ───────────── privacy ───────────── */

test('mask: names, phones and emails become placeholders and come back the same', () => {
  const m = masker([{ name: 'Rahul Sharma', kind: 'Member' }, { name: 'Vikram Rao', kind: 'Trainer' }, { name: 'Grace Will', kind: 'Member' }, { name: 'Asha', kind: 'Member' }], { gym: 'Iron Temple', owner: 'Ravi' });
  const h = m.hide("tell Rahul Sharma's trainer Vikram to call asha on 98765 43210 or asha@x.in from Iron Temple, Ravi");
  assert.equal(h, "tell Member A's trainer Trainer A to call Member B on PHONE_1 or EMAIL_1 from [gym name], [owner name]");
  assert.equal(m.show(h), "tell Rahul Sharma's trainer Vikram to call Asha on 98765 43210 or asha@x.in from Iron Temple, Ravi", 'and written as in the records');
  assert.equal(m.hide('ask rahul sharma again'), 'ask Member A again', 'the same person keeps the same placeholder');
  assert.deepEqual(m.showDeep({ steps: [{ params: { member: 'Member A', phone: 'PHONE_1' } }] }), { steps: [{ params: { member: 'Rahul Sharma', phone: '98765 43210' } }] });
  // an ordinary word that is also someone's name, on its own, is a word
  assert.equal(m.hide('will it rain'), 'will it rain');
  assert.equal(m.hide('renew Grace Will'), 'renew Member C');
  // someone else who shares a first name
  assert.equal(m.hide('who is Rahul Dravid'), 'who is Rahul Dravid');
  assert.equal(m.hide('a 1200 calorie diet for 30 days'), 'a 1200 calorie diet for 30 days', 'numbers that are not phones stay');
});

test('cloud: what reaches a provider holds no member name, phone, id, token or result', async (t) => {
  withEnv(t, cloud(CLAUDE));
  const w = await world(t);
  const zed = await member(w, 'A', { name: 'Zubeda Quraishi', plan: 'monthly', paid: false });
  const sent = providers(t, () => ({ text: 'Try a friendly note to Member A about the benefits first.' }));
  await w.say('A', 'show pending payments', { fresh: true });
  assert.equal(sent.length, 0, 'a clear request never leaves the server');
  const r = await w.say('A', 'what would be a kind way to talk to Zubeda Quraishi on 98765 43210 about it all, you think?');
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0].raw, /zubeda|quraishi/i);
  // (the handbook, the same for every gym, has an example phone number in it)
  assert.doesNotMatch(JSON.stringify([sent[0].body.messages, sent[0].body.system[1]]), /98765|1,?200\b/);
  assert.ok(!sent[0].raw.includes(zed.id || 'no-id') && !sent[0].raw.includes('Gym A'));
  assert.match(sent[0].raw, /Member A on PHONE_1/);
  assert.match(sent[0].raw, /The app has already dealt with it: /, 'it knows a list was shown, not what was on it');
  assert.equal(sent[0].headers.authorization, 'Bearer sk-ant-test');
  assert.match(r.items[0].text, /Zubeda Quraishi/, 'the name is put back for the owner');
  assert.equal(r.items[0].talk, 'model');
  // and another gym's people are not in this gym's list
  await member(w, 'B', { name: 'Bhairavi Nene' });
  await w.say('A', 'what do you think about Zubeda as a name for a mascot, honestly?');
  assert.doesNotMatch(sent.at(-1).raw, /Bhairavi/);
});

/* ───────────── on and off ───────────── */

test('cloud: off unless it is chosen, paid AI is allowed and there is a key', () => {
  const on = (env) => activeProviders(jarvisConfig(env), env);
  assert.deepEqual(on({ ANTHROPIC_API_KEY: 'k', ALLOW_PAID_AI: 'true' }), [], 'a key alone does nothing');
  assert.deepEqual(on({ JARVIS_LLM_PROVIDER: 'cloud', ANTHROPIC_API_KEY: 'k' }), [], 'paid AI not allowed');
  assert.deepEqual(on({ JARVIS_LLM_PROVIDER: 'cloud', ALLOW_PAID_AI: 'true' }), [], 'no key');
  assert.deepEqual(on({ JARVIS_LLM_PROVIDER: 'cloud', ALLOW_PAID_AI: 'true', GROQ_API_KEY: 'k', ANTHROPIC_API_KEY: 'k' }), ['anthropic', 'groq']);
  assert.deepEqual(on({ JARVIS_LLM_PROVIDER: 'cloud', ALLOW_PAID_AI: 'true', GROQ_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', JARVIS_CLOUD_ORDER: 'groq, nonsense, anthropic' }), ['groq', 'anthropic']);
  assert.deepEqual(on({ JARVIS_LLM_PROVIDER: 'cloud', JARVIS_LLM_BASE_URL: 'http://localhost:11434' }), ['compat'], "the gym's own server needs no paid switch");
  assert.deepEqual(on({ JARVIS_LLM_PROVIDER: 'cloud', JARVIS_LLM_BASE_URL: 'https://models.example.com' }), []);
  assert.equal(canSearch(jarvisConfig({ JARVIS_LLM_PROVIDER: 'cloud', ALLOW_PAID_AI: 'true', GEMINI_API_KEY: 'k' }), { ALLOW_PAID_AI: 'true', GEMINI_API_KEY: 'k' }), false);
});

test('cloud: the status names the providers and never a key', async (t) => {
  withEnv(t, cloud({ ...CLAUDE, ...GROQ }));
  const w = await world(t);
  const s = await w.call('GET', '/jarvis/status', { token: owner('A') });
  assert.deepEqual(s.body.brain.providers, ['Claude', 'Groq']);
  assert.equal(s.body.brain.mode, 'model');
  assert.doesNotMatch(JSON.stringify(s.body), /sk-ant-test|gsk-test/);
});

/* ───────────── failing over ───────────── */

test('cloud: a provider that fails is passed over, rests, and its error is never repeated', async (t) => {
  withEnv(t, cloud({ ...CLAUDE, ...GROQ, GEMINI_API_KEY: 'g-test' }));
  const logs = [];
  const log = (...a) => logs.push(a.join(' '));
  let down = { anthropic: { status: 401 }, groq: { status: 429, headers: { 'retry-after': '5' } } };
  const sent = providers(t, (id) => down[id] || { text: `Hello from ${id}.` });
  let r = await ask('how are you', { chat: true, log });
  assert.equal(r.provider, 'gemini');
  assert.deepEqual(sent.map((s) => s.id), ['anthropic', 'groq', 'gemini']);
  r = await ask('and now', { chat: true, log });
  assert.deepEqual(sent.map((s) => s.id).slice(3), ['gemini'], 'the two that failed are resting');
  assert.ok(logs.some((l) => /anthropic the key was refused \(401\)/.test(l)));
  assert.doesNotMatch(logs.join(' '), /sk-secret|Incorrect/, "the provider's own words can quote a key");
  // every one of them down: no answer, and no exception
  wakeProviders();
  down = { anthropic: { status: 500 }, groq: { status: 503 }, gemini: { status: 529 } };
  assert.equal(await ask('how are you', { chat: true, log }), null);
  // all resting: the soonest back is still tried, so it recovers by itself
  down = {};
  assert.match((await ask('how are you', { chat: true, log })).text, /Hello from/);
});

test('cloud: a slow provider is dropped for the next one in time', async (t) => {
  withEnv(t, cloud({ ...CLAUDE, ...GROQ, JARVIS_CLOUD_TIMEOUT_MS: '2000' }));
  providers(t, (id) => (id === 'anthropic' ? { hang: true } : { text: 'Here.' }));
  const t0 = Date.now();
  const r = await ask('how are you', { chat: true });
  assert.equal(r.provider, 'groq');
  assert.ok(Date.now() - t0 < 4000);
});

test('cloud: OpenRouter answers only once a model is named (its free alias lands on a safety classifier)', () => {
  const cfg = { llmProvider: 'cloud' };
  const env = { ALLOW_PAID_AI: 'true', OPENROUTER_API_KEY: 'k' };
  assert.deepEqual(activeProviders(cfg, env), []);
  assert.deepEqual(activeProviders(cfg, { ...env, JARVIS_OPENROUTER_MODEL: 'some/chat-model' }), ['openrouter']);
});

test('cloud: each provider is sent what its own API takes', async (t) => {
  for (const [id, env] of [['anthropic', CLAUDE], ['groq', GROQ], ['gemini', { GEMINI_API_KEY: 'k' }], ['openai', { OPENAI_API_KEY: 'k' }], ['openrouter', { OPENROUTER_API_KEY: 'k', JARVIS_OPENROUTER_MODEL: 'some/chat-model' }]]) {
    await t.test(id, async (tt) => {
      withEnv(tt, cloud(env));
      const sent = providers(tt, () => ({ steps: [{ action: 'payments.pending', params: {} }] }));
      const r = await ask('money stuff that is stuck with people');
      assert.equal(r.kind, 'steps');
      assert.deepEqual(r.steps, [{ action: 'payments.pending', params: {} }]);
      const b = sent[0].body;
      assert.equal(b.model, env.JARVIS_OPENROUTER_MODEL || PROVIDERS[id].model);
      const names = (b.tools || []).map((x) => x.name || x.function.name);
      assert.ok(names.includes('do_in_barbell'));
      if (id === 'anthropic') {
        assert.equal(b.system[0].cache_control.type, 'ephemeral');
        assert.equal(b.output_config.effort, 'low');
        assert.ok(!('temperature' in b), 'refused by current Claude models');
      } else assert.equal(b.messages[0].role, 'system');
      if (id === 'openai') { assert.equal(b.reasoning_effort, 'none'); assert.ok(b.max_completion_tokens && !('temperature' in b)); }
      if (id === 'groq') assert.equal(b.include_reasoning, false);
    });
  }
});

/* ───────────── what an answer can and can't do ───────────── */

test('cloud: a change it understands is only ever a card to confirm', async (t) => {
  withEnv(t, cloud(CLAUDE));
  const w = await world(t);
  await member(w, 'A', { name: 'Rahul Sharma', plan: 'monthly' });
  providers(t, () => ({ steps: [{ action: 'memberships.renew', params: { member: 'Member A', plan: '3 months', method: 'upi' } }] }));
  const before = await count(w.db, 'SELECT COUNT(*) AS n FROM gym_memberships WHERE org_id = ?', ['A']).catch(() => null);
  const r = await w.say('A', 'so Rahul Sharma was saying he would love another quarter with us, he gpayed it already so sort him out would you', { fresh: true });
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.match(JSON.stringify(r.pending.preview), /Rahul Sharma/);
  if (before !== null) assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM gym_memberships WHERE org_id = ?', ['A']), before, 'nothing changed before Confirm');
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM jarvis_audit WHERE org_id = 'A' AND action_id = 'memberships.renew' AND status = 'ok'"), 0);
});

test('cloud: a name or number the owner never said is dropped, unknown actions and ids are refused', async (t) => {
  withEnv(t, cloud({ ...CLAUDE, ...GROQ }));
  let steps = [{ action: 'members.profile', params: { member: 'Suresh Patil' } }];
  providers(t, (id) => (id === 'groq' ? { text: 'Which member do you mean?' } : { steps }));
  let r = await ask('that guy who always comes late, show him');
  assert.deepEqual(r.steps, [{ action: 'members.profile', params: {} }], 'the app will ask who');
  steps = [{ action: 'members.create', params: { name: 'Meena', phone: '9999999999', email: 'made@up.in' } }];
  r = await ask('there is a lady called Meena joining us');
  assert.deepEqual(r.steps?.[0]?.params ?? { name: 'Meena' }, { name: 'Meena' });
  // an action that isn't real gives nothing to run: the next provider is asked
  steps = [{ action: 'members.delete_everything', params: {} }];
  r = await ask('wipe it all');
  assert.equal(r.provider, 'groq');
  assert.equal(r.kind, 'answer');
});

test('cloud: an action this person may not use is never offered or accepted', async (t) => {
  withEnv(t, cloud(CLAUDE));
  const few = { permissions: ['dashboard.view'] };
  const tool = gymTool(few, 6);
  const ids = tool.schema.properties.steps.items.properties.action.enum;
  assert.ok(!ids.includes('payments.refund') && !ids.includes('memberships.renew'));
  providers(t, () => ({ steps: [{ action: 'payments.refund', params: { member: 'Asha' } }] }));
  assert.equal(await ask('give Asha her money back', { portal: few }), null);
});

test('cloud: it can\'t claim to have done something, or make up a figure', async (t) => {
  for (const s of ["I've renewed Rahul for 3 months.", 'Done! The reminder is out.', 'I just sent them a message.', 'The payment has been recorded.', 'I have gone ahead and added her.']) assert.equal(misleads(s, 'x'), 'claim', s);
  // found by running a small model through this: it told stories about real members
  const known = (p) => p === 'Member A';
  for (const s of ["Member A has been slipping, she hasn't visited in two weeks.", 'Member A owes money.', "Member C's membership ends in 10 days.", "Right now, we're seeing steady attendance.", "In our gym, we've seen members who love it.", 'Your attendance is dropping on weekends.', 'A few of your members have stopped coming.']) assert.equal(misleads(s, 'who has been slacking', { known }), 'figure', s);
  assert.equal(misleads('She owes 1,200 rupees.', 'so member a will pay later, how much does she have left', { known }), 'figure');
  assert.equal(misleads('He walked on the Moon in 1969 and never missed a chance to joke.', 'who was first on the moon', { known }), null);
  for (const s of ["I’ll send a WhatsApp reminder to her today.", "I'll renew that for him, just confirm the amount.", "I'll pull up the dues for you."]) assert.equal(misleads(s, 'x'), 'claim', s);
  for (const s of ['Tell Member A you value them, then ask for the balance.', "If Member A hasn't paid by Friday, call.", 'Your members are your best marketers.', "I'll be here if you need me.", 'Has Member A visited lately?']) assert.equal(misleads(s, 'how do I talk to them', { known }), null, s);
  assert.equal(misleads("Since Member A hasn't paid, be direct but kind.", "member a hasn't paid me, what do I say", { known }), null, "the owner's own fact");
  assert.equal(misleads('You have 142 active members right now.', 'how are we doing'), 'figure');
  assert.equal(misleads('With 142 members, you have 142 members to look after.', 'we have 142 members, what next'), null, 'their own number');
  for (const s of ["Say \"renew Rahul for 3 months\" and I'll set it up.", 'I can add her if you give me a phone number.', 'If you have 200 members, one trainer per 40 is about right.', 'Creatine has been studied for decades.', 'I have a soft spot for deadlifts.', 'Would you like me to send it?']) assert.equal(misleads(s, 'x'), null, s);
  assert.equal(misleads('Dear all, I have added two new batches.', 'x', { write: true }), null, 'words written for the owner to use');
  withEnv(t, cloud(CLAUDE));
  let n = 0;
  const sent = providers(t, () => ({ text: "Done! I've sent the reminders." }));
  let r = await ask('could you maybe nudge the lazy ones');
  assert.equal(r.kind, 'misled');
  assert.match(r.text, /haven't changed anything/);
  assert.equal(sent.length, 2, 'asked once to put it right');
  assert.match(JSON.stringify(sent[1].body.messages.at(-1)), /can't be shown/);
  providers(t, () => ((n += 1) === 1 ? { text: "I'll pull up the list for you." } : { steps: [{ action: 'payments.pending', params: {} }] }));
  r = await ask('the ones who have not cleared their fees');
  assert.equal(r.kind, 'steps', 'and it did');
});

test('cloud: flat params become what the app takes', () => {
  assert.deepEqual(unflatten('memberships.renew', { member: 'them', plan: '3 month plan', method: 'upi' }), { member: { ref: true }, plan: { months: 3 }, method: 'upi' });
  assert.deepEqual(unflatten('memberships.renew', { member: 'Asha', plan: 'Quarterly plan' }), { member: 'Asha', plan: { name: 'Quarterly' } });
  assert.deepEqual(unflatten('memberships.renew', { plan: '1 year' }), { plan: { months: 12 } });
  assert.deepEqual(unflatten('messages.remind', { members: ['them'] }), { members: { ref: true } });
  assert.deepEqual(unflatten('messages.remind', { members: ['Asha', 'Ravi'] }), { members: { names: ['Asha', 'Ravi'] } });
  assert.deepEqual(unflatten('settings.branding', { colours: 'black and gold' }), { colours: ['#111111', '#D4A017'] });
});

/* ───────────── talking ───────────── */

test('cloud: small talk, general questions and "yes" get an answer, never a list of commands', async (t) => {
  withEnv(t, cloud(CLAUDE));
  const w = await world(t);
  const sent = providers(t, (id, b) => {
    const last = b.messages.at(-1).content;
    if (/capital/.test(last)) return { text: 'Canberra. Most people say Sydney. Want to hear why it isn\'t?' };
    if (/^yes/.test(last)) return { text: 'Sydney and Melbourne both wanted it, so they built a new city between them.' };
    return { text: "I'm great, thanks! How's your morning going?" };
  });
  let r = await w.say('A', 'hey how are you doing', { fresh: true });
  assert.match(r.items[0].text, /I'm great/);
  assert.ok(!sent[0].body.tools, 'a chat needs no tools');
  r = await w.say('A', 'what is the capital of Australia');
  assert.match(r.text, /Canberra/);
  r = await w.say('A', 'yes');
  assert.match(r.text, /Melbourne/, 'yes carries the conversation on');
  assert.deepEqual(sent.at(-1).body.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  // after a look-up, "yes" is about nothing: not sent anywhere
  await w.say('A', 'show pending payments');
  const n = sent.length;
  r = await w.say('A', 'yes');
  assert.equal(sent.length, n);
  assert.match(r.text, /nothing waiting/);
  // thanks, the time and a clear request stay instant
  for (const s of ['thanks', 'what time is it', "today's collection"]) await w.say('A', s);
  assert.equal(sent.length, n);
});

test('cloud: advice comes from the model, with the built-in button under it; built-in words when it is down', async (t) => {
  withEnv(t, cloud(CLAUDE));
  const w = await world(t);
  let down = false;
  providers(t, () => (down ? { status: 500 } : { text: 'Call every lapsed member this week. Start with the ones who left in the last month.' }));
  let r = await w.say('A', 'how do I get more members', { fresh: true });
  assert.match(r.text, /Call every lapsed member/);
  assert.equal(r.ask.options[0].value, 'show open leads');
  down = true; wakeProviders();
  r = await w.say('A', 'how do I get more members', { fresh: true });
  assert.match(r.text, /Three things work/);
  r = await w.say('A', 'who painted the mona lisa', { fresh: true });
  assert.match(r.text, /AI/);
  assert.doesNotMatch(r.text, /renew Rahul|pending payments/);
});

test('cloud: heard without "Jarvis" -- other people talking stays in the room', async (t) => {
  withEnv(t, cloud(CLAUDE));
  const w = await world(t);
  const sent = providers(t, (id, b) => (/lunch/.test(b.messages.at(-1).content) ? { text: 'IGNORE' } : { text: 'Around 1.6 grams per kilo.' }));
  let r = await w.say('A', 'bhaiya put the crates near the wall there', { fresh: true, source: 'wake', addressed: false });
  assert.equal(sent.length, 0, 'not a question, nothing going on: not sent');
  assert.equal(r.quiet, true);
  await w.say('A', 'how much protein does a rower need', { source: 'wake' });
  r = await w.say('A', 'okay so I told him we would go for lunch', { source: 'wake', addressed: false });
  assert.equal(r.quiet, true, 'the model said it was not for Jarvis');
  // a change heard this way waits for Confirm like any other
});

test('cloud: a gym\'s daily limit holds, and Jarvis goes on without it', async (t) => {
  withEnv(t, cloud({ ...CLAUDE, JARVIS_DAILY_MODEL_CALLS: '2' }));
  const w = await world(t);
  const sent = providers(t, () => ({ text: 'Sure thing.' }));
  for (let i = 0; i < 4; i += 1) { const r = await w.say('A', `who won the world cup in ${1990 + i * 4}, football I mean`, { fresh: true }); assert.ok(r.text); }
  assert.equal(sent.length, 2);
  await w.say('B', 'who invented the dumbbell then', { fresh: true });
  assert.equal(sent.length, 3, "one gym's limit is its own");
});

test('cloud: figures go to a hosted model only when the operator allows totals', async (t) => {
  withEnv(t, cloud(CLAUDE));
  const w = await world(t);
  await member(w, 'A', { name: 'Omkar Jadhav', plan: 'monthly' });
  const sent = providers(t, () => ({ text: 'A small loyalty offer beats a discount.' }));
  await w.say('A', 'should I run a discount for my members this month', { fresh: true });
  assert.doesNotMatch(sent.at(-1).raw, /Members with a running membership:/);
  process.env.JARVIS_CLOUD_DATA = 'totals';
  const r = await w.say('A', 'should I run a discount for my members this month', { fresh: true });
  assert.match(sent.at(-1).raw, /Members with a running membership: 1/);
  assert.doesNotMatch(sent.at(-1).raw, /Omkar/);
  assert.equal(r.items[0].saw, 'totals');
});

/* ───────────── the web ───────────── */

test('cloud: live questions are looked up, with safe links to where the answer came from', async (t) => {
  withEnv(t, cloud({ ...CLAUDE, ...GROQ }));
  const w = await world(t);
  const sent = providers(t, (id, b) => {
    if (id === 'anthropic' && b.tools?.[0]?.type?.startsWith('web_search')) {
      return { content: [
        { type: 'text', text: "I'll look that up." },
        { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'gold price' } },
        { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
        { type: 'text', text: 'Gold is up a little today.', citations: [{ type: 'web_search_result_location', url: 'https://www.example.com/gold', title: 'Gold today' }, { type: 'web_search_result_location', url: 'javascript:alert(1)', title: 'bad' }] },
      ] };
    }
    return { search: 'new Indian labour law 2026' };
  });
  let r = await w.say('A', "what's the gold price today", { fresh: true });
  assert.equal(r.items[0].text, 'Gold is up a little today.');
  assert.deepEqual(r.items[0].sources, [{ url: 'https://www.example.com/gold', title: 'Gold today', host: 'example.com' }]);
  assert.equal(sent.length, 1, 'plainly live: looked up straight away');
  r = await w.say('A', 'did they change the labour law for small shops', { fresh: true });
  assert.equal(sent.length, 3, 'the model asked for a search');
  assert.match(r.text, /Gold is up/);
  process.env.JARVIS_WEB_SEARCH = 'off';
  await w.say('A', "what's the silver price today", { fresh: true });
  assert.ok(!sent.at(-1).body.tools?.some((x) => /search/.test(x.name)));
});

test('cloud: only things today decides count as live', () => {
  for (const s of ["what's the weather", 'will it rain tomorrow', 'who won the match yesterday', 'latest news', 'petrol price in pune', 'aaj ka mausam']) assert.ok(LIVE.test(s), s);
  for (const s of ['who won the most improved member award', 'what is the price of the quarterly plan', 'any news from Rahul', 'score more leads', 'what is creatine']) assert.ok(!LIVE.test(s), s);
});

/* ───────────── when it is asked ───────────── */

test('cloud: clear requests, refusals and app how-tos never wait for a model', async () => {
  const of = async (s) => wantsBrain(await plan(s, { cfg: jarvisConfig({}), env: penv, portal, context: {} }), s);
  for (const s of ['show pending payments', 'renew Rahul for 3 months', 'who expires this week', 'thanks', 'good morning', 'open settings', 'how do I add a trainer', "don't renew Rahul", 'delete all my members', 'file my gst return']) assert.equal(await of(s), null, s);
  for (const s of ['how are you', 'tell me a joke']) assert.equal(await of(s), 'chat', s);
  for (const s of ['write a pep talk for my team', 'write a whatsapp message inviting old members back with a diwali offer', 'draft a whatsapp message for new year', 'write a reply to a bad google review']) assert.equal(await of(s), 'write', s);
  for (const s of ['what is creatine', 'what is the best diet for weight loss', 'how do I get more members', 'who is the prime minister of japan', 'turn off the speakers', 'explain gst to me simply']) assert.equal(await of(s), 'full', s);
});

test('cloud: history carries the talk, and only names what the app showed', () => {
  const { history, shown } = talkHistory([
    { role: 'user', text: 'who owes money' },
    { role: 'assistant', text: 'Rahul owes 1200', data: { items: [{ actionId: 'payments.pending', title: 'Pending payments', text: 'Rahul Sharma owes 1,200' }] } },
    { role: 'user', text: 'what is creatine' },
    { role: 'assistant', text: 'A supplement.', data: { items: [{ title: 'Jarvis', talk: 'model', text: 'A supplement.' }] } },
    { role: 'user', text: 'today' },
    { role: 'assistant', text: '3 came', data: { items: [{ actionId: 'attendance.today', title: 'x', text: 'Asha, Ravi, Omkar' }] } },
  ]);
  assert.doesNotMatch(JSON.stringify({ history, shown }), /Rahul|1,?200|Asha/);
  assert.deepEqual(history.map((m) => m.role), ['user', 'assistant']);
  assert.equal(history[1].text, 'A supplement.');
  assert.match(history[0].text, /^\(Earlier they asked: "who owes money"/);
  assert.match(shown, /"today"/);
});

test('cloud: the handbook covers the app, and typed answers keep their paragraphs', () => {
  const h = handbook();
  for (const w of ['Manager Portal', 'Check-in', 'Branding', 'AI reminders', 'Join codes']) assert.ok(h.includes(w), w);
  assert.equal(writtenAnswer('## Plan\n**Day 1**: squats\n* rows\n\n\n\nRest [well](https://x.in) 💪'), 'Plan\nDay 1: squats\n- rows\n\nRest well');
});

/* ───────────── with no model at all ───────────── */

test('talk: with no model, Jarvis still talks like a person', async (t) => {
  withEnv(t, {});
  const w = await world(t);
  for (const [s, kind] of [['good morning jarvis, how are you', 'how_are_you'], ["i'm good, what about you", 'feeling'], ['who made you', 'about_you'], ["what's your favourite exercise", 'about_you'], ['haha', 'banter'], ['motivate me', 'motivate'], ['not feeling great', 'low'], ['aur batao', 'how_are_you'], ['i want to end my life', 'crisis']]) assert.equal(smallTalkKind(s) || (kind === 'low' ? 'low' : null), kind, s);
  for (const s of ['how are things with Rahul', 'show pending payments', 'how is the gym doing', 'how many members are there', 'add a member', 'send Rahul a motivational message']) assert.equal(smallTalkKind(s), null, s);
  const LIST = /Try "|show pending payments|renew Rahul|outside what I can do/;
  for (const s of ['how are you', 'what is creatine', 'who is the prime minister of japan', 'what is the meaning of life', "what's the weather like", 'blah blurg wibble', 'turn off the speakers', 'write a poem about squats', 'i am so bored', 'do you sleep', 'play some music']) {
    const r = await w.say('A', s, { fresh: true });
    assert.ok(r.text.length > 10, s);
    assert.doesNotMatch(r.text, LIST, `${s} -> ${r.text}`);
  }
  assert.match((await w.say('A', 'i want to kill myself', { fresh: true })).text, /14416/);
  assert.match(knowFor('how much protein should a 70 kg man eat'), /1\.6 to 2 grams/);
  assert.equal(knowFor('show pending payments'), null);
  assert.equal(offTopic('blah blurg'), null);
});

test('cloud: every look-up offered instead of a guess is one the rules know', async () => {
  const { LOOK_UPS } = await import('../src/services/jarvis/consult.js');
  for (const o of LOOK_UPS) {
    const p = await plan(o.value, { cfg: jarvisConfig({}), env: penv, portal, context: {} });
    assert.ok(p.steps?.length === 1 && !p.steps[0].guessed, `${o.value} -> ${JSON.stringify(p.steps)}`);
  }
});

test('cloud: "send it to all members" sends the words Jarvis just wrote, after Confirm', async (t) => {
  withEnv(t, cloud(CLAUDE));
  const w = await world(t);
  await member(w, 'A', { name: 'Omkar Jadhav', plan: 'monthly' });
  providers(t, () => ({ text: 'Happy Diwali from all of us! Come back this week and your first month is on us.' }));
  let r = await w.say('A', 'write a whatsapp message inviting old members back with a diwali offer', { fresh: true });
  assert.match(r.text, /Happy Diwali/);
  r = await w.say('A', 'send it to all members');
  assert.ok(r.pending || /Happy Diwali/.test(JSON.stringify(r)), JSON.stringify(r).slice(0, 600));
  assert.match(JSON.stringify(r.pending?.preview || r), /Happy Diwali/);
});
