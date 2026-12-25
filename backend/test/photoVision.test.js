// ============================================================
// MEAL PHOTOS AND NUTRITION LABELS, PER AI PROVIDER
//
// The bug: both features pasted the whole base64 picture into the prompt
// TEXT, and only the Ollama call was ever given the picture as a picture
// (in a field /api/chat doesn't read). A hosted model saw no photo, and up
// to 7 MB of text was refused or billed.
//
// For every provider: the base64 is in the vendor's image field and nowhere
// else, a model that can't see pictures is never asked, and a provider that
// never answers is given up on.
//
// No real calls: fetch is stubbed, and an address the test didn't expect
// throws. aiProvider.js reads its provider and key once, at import, so each
// test imports its own copy (?photo=n) under its own environment.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ---------------- pictures ---------------- */

// Real first bytes (that is what decides the type), then filler. Long
// enough that finding it in a text field could not be a coincidence.
const picture = (head) => Buffer.concat([Buffer.from(head), Buffer.alloc(3000, 0xa7)]).toString('base64');
const PNG = picture([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0]); // 256 x 256
const JPEG = picture([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const GIF = picture([...Buffer.from('GIF89a'), 64, 0, 64, 0, 0, 0]);
const url = (mime, data) => `data:${mime};base64,${data}`;

/* ---------------- a provider under test ---------------- */

const AI_ENV = [
  'AI_PROVIDER', 'ALLOW_PAID_AI', 'LLM_API_KEY', 'LLM_MODEL',
  'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'GROQ_API_KEY', 'GROQ_MODEL',
  'OPENROUTER_API_KEY', 'OPENROUTER_MODEL', 'OLLAMA_BASE_URL', 'OLLAMA_MODEL',
];

// Taken once: a test may set these several times, and what it must put back
// is what was there before the first.
const realFetch = globalThis.fetch;
const realEnv = Object.fromEntries(AI_ENV.map((k) => [k, process.env[k]]));

/** Only these AI settings exist until the test ends. */
function setEnv(t, env) {
  for (const k of AI_ENV) delete process.env[k];
  Object.assign(process.env, env);
  t.after(() => {
    for (const k of AI_ENV) {
      if (realEnv[k] === undefined) delete process.env[k]; else process.env[k] = realEnv[k];
    }
  });
}

let copies = 0;
async function load(t, env) {
  setEnv(t, env);
  copies += 1;
  return import(`../src/services/intelligence/aiProvider.js?photo=${copies}`);
}

/** Replaces fetch; `reply(url, body, signal)` answers. Returns every request made. */
function stubFetch(t, reply) {
  const calls = [];
  globalThis.fetch = async (address, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(address), headers: init.headers || {}, body });
    return reply(String(address), body, init.signal);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  return calls;
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const chatReply = (content) => json({ choices: [{ message: { content } }] });

const LABEL = { name: 'Oats', brand: 'Acme', serving_size: 40, unit: 'g', calories: 150, protein: 5, carbs: 27, fat: 3, confidence: 'HIGH' };
const MEAL = { items: [{ food: 'rice', portion_g: [150, 200], calories: [173, 231] }], range: { calories: [450, 550] }, confidence: 'MEDIUM', note: 'Oil is a guess' };

// What the features answered before this fix when no model could look.
const LABEL_NEEDS_PROVIDER = { ok: false, requiresKey: true, note: 'No OCR provider configured — enter the values manually (provenance: LABEL SCANNED).' };
const MEAL_NEEDS_PROVIDER = {
  ok: true, estimated: true, requiresKey: true,
  note: 'Meal-photo estimation needs an AI vision provider. Estimated values are ranges, never exact.',
  items: [], range: { calories: [null, null] }, confidence: 'LOW',
};

// takePicture() removes the picture from the vendor's image field and
// returns it, so whatever is left of the request can be searched for it.
const takeImageUrl = (body) => {
  const parts = body.messages.find((m) => m.role === 'user').content;
  assert.ok(Array.isArray(parts), 'the user message is a list of parts');
  assert.deepEqual(parts.map((p) => p.type), ['text', 'image_url']);
  return parts.pop().image_url.url;
};

const PROVIDERS = {
  openai: {
    env: { AI_PROVIDER: 'openai', ALLOW_PAID_AI: 'true', OPENAI_API_KEY: 'test-openai' },
    blind: { LLM_MODEL: 'gpt-3.5-turbo' },
    address: 'https://api.openai.com/v1/chat/completions',
    auth: ['Authorization', 'Bearer test-openai'],
    reply: chatReply,
    takePicture: takeImageUrl,
    expected: url('image/png', PNG),
  },
  groq: {
    env: { AI_PROVIDER: 'groq', ALLOW_PAID_AI: 'true', GROQ_API_KEY: 'test-groq', GROQ_MODEL: 'qwen/qwen3.8-27b' },
    blind: { GROQ_MODEL: 'openai/gpt-oss-120b' }, // also the default
    address: 'https://api.groq.com/openai/v1/chat/completions',
    auth: ['Authorization', 'Bearer test-groq'],
    reply: chatReply,
    takePicture: takeImageUrl,
    expected: url('image/png', PNG),
  },
  openrouter: {
    env: { AI_PROVIDER: 'openrouter', ALLOW_PAID_AI: 'true', OPENROUTER_API_KEY: 'test-openrouter', OPENROUTER_MODEL: 'google/gemini-3.5-flash-lite' },
    blind: { OPENROUTER_MODEL: 'openai/gpt-oss-120b:free' },
    address: 'https://openrouter.ai/api/v1/chat/completions',
    auth: ['Authorization', 'Bearer test-openrouter'],
    reply: chatReply,
    takePicture: takeImageUrl,
    expected: url('image/png', PNG),
  },
  gemini: {
    env: { AI_PROVIDER: 'gemini', ALLOW_PAID_AI: 'true', GEMINI_API_KEY: 'test-gemini' },
    blind: { LLM_MODEL: 'gemini-embedding-001' },
    address: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    auth: ['x-goog-api-key', 'test-gemini'],
    reply: (content) => json({ candidates: [{ content: { parts: [{ text: content }] } }] }),
    takePicture: (body) => {
      const { parts } = body.contents[0];
      assert.equal(parts.length, 2);
      assert.equal(typeof parts[0].text, 'string');
      return parts.pop().inlineData;
    },
    expected: { mimeType: 'image/png', data: PNG },
  },
  ollama: {
    env: { AI_PROVIDER: 'ollama', OLLAMA_BASE_URL: 'http://ollama.test', OLLAMA_MODEL: 'llava' },
    blind: { OLLAMA_MODEL: 'llama3.2' },
    address: 'http://ollama.test/api/chat',
    reply: (content) => json({ message: { role: 'assistant', content } }),
    takePicture: (body) => {
      assert.equal(body.images, undefined, '/api/chat has no top-level images field');
      const message = body.messages.find((m) => m.role === 'user');
      const { images } = message;
      delete message.images;
      return images;
    },
    expected: [PNG], // bare base64, no data: prefix
  },
};

/** Answers like the vendor. Ollama is first asked what its model can do, which runs no model. */
const vendor = (p, content) => (address, body) => {
  if (address === 'http://ollama.test/api/show') return json({ capabilities: body.model === 'llava' ? ['completion', 'vision'] : ['completion', 'tools'] });
  if (address === p.address) return p.reply(content);
  throw new Error(`unexpected request to ${address}`);
};
const modelCalls = (calls) => calls.filter((c) => !c.url.endsWith('/api/show'));

/* ---------------- 1. the picture goes as a picture ---------------- */

const FEATURES = {
  visionLabel: { answer: LABEL, result: { ok: true, ...LABEL } },
  estimateMeal: { answer: MEAL, result: { ok: true, estimated: true, ...MEAL } },
};

for (const [name, p] of Object.entries(PROVIDERS)) {
  for (const [feature, f] of Object.entries(FEATURES)) {
    test(`${name} ${feature}: the photo is in the image field and in no text`, async (t) => {
      const ai = await load(t, p.env);
      const calls = stubFetch(t, vendor(p, JSON.stringify(f.answer)));

      assert.deepEqual(await ai[feature](url('image/png', PNG)), f.result, 'the answer is unchanged');

      const sent = modelCalls(calls);
      assert.equal(sent.length, 1, 'one request to the model');
      assert.equal(sent[0].url, p.address);
      if (p.auth) assert.equal(sent[0].headers[p.auth[0]], p.auth[1], 'signed with this vendor\'s own key');

      const { body } = sent[0];
      assert.deepEqual(p.takePicture(body), p.expected);
      const rest = JSON.stringify(body);
      assert.ok(!rest.includes(PNG.slice(0, 40)), 'no base64 outside the image field');
      assert.ok(!rest.includes('base64'), 'no data URL outside the image field');
      assert.ok(rest.length < 3000, `what is left is a short prompt (${rest.length} characters)`);
    });
  }
}

/* ---------------- 2. a model that can't see isn't asked ---------------- */

for (const [name, p] of Object.entries(PROVIDERS)) {
  test(`${name}: a text-only model is never sent the photo`, async (t) => {
    const ai = await load(t, { ...p.env, ...p.blind });
    const calls = stubFetch(t, vendor(p, '{"name":"Invented"}'));
    assert.deepEqual(await ai.visionLabel(url('image/png', PNG)), LABEL_NEEDS_PROVIDER);
    assert.deepEqual(await ai.estimateMeal(url('image/png', PNG)), MEAL_NEEDS_PROVIDER);
    assert.deepEqual(modelCalls(calls), [], 'no request to the model');
    assert.ok(!JSON.stringify(calls).includes(PNG.slice(0, 40)), 'the photo went nowhere');
  });
}

test('which hosted models may be sent a photo', async (t) => {
  const cases = [
    ['openai', 'LLM_MODEL', { 'gpt-4o-mini': true, 'gpt-4.1': true, 'gpt-4-turbo': true, 'gpt-4': false, 'gpt-4-0613': false, 'o3-mini': false }],
    ['gemini', 'LLM_MODEL', { 'gemini-3.5-flash-lite': true, 'gemini-4-live': false }],
    ['groq', 'GROQ_MODEL', { 'meta-models/muse-spark-open': true, 'llama-3.3-70b-versatile': false }],
    ['openrouter', 'OPENROUTER_MODEL', { 'openrouter/free': true, 'openai/gpt-4o-mini': true, 'anthropic/claude-sonnet-5-6': true, 'deepseek/deepseek-chat': false }],
  ];
  for (const [name, variable, models] of cases) {
    const p = PROVIDERS[name];
    const ai = await load(t, p.env);
    const calls = stubFetch(t, () => p.reply(JSON.stringify(LABEL)));
    for (const [model, sees] of Object.entries(models)) {
      process.env[variable] = model; // read at call time
      calls.length = 0;
      await ai.visionLabel(url('image/png', PNG));
      assert.equal(calls.length, sees ? 1 : 0, `${name} ${model}`);
      if (sees) assert.ok(calls[0].body.model === model || calls[0].url.includes(`/${model}:`), 'the model checked is the model called');
    }
  }
});

/* ---------------- 3. a provider that never answers ---------------- */

for (const [name, p] of Object.entries(PROVIDERS)) {
  test(`${name}: a provider that hangs is given up on after 30 s`, async (t) => {
    const ai = await load(t, p.env);
    // Like the real fetch: silent until its signal is aborted.
    stubFetch(t, (address, body, signal) => (address.endsWith('/api/show')
      ? json({ capabilities: ['vision'] })
      : new Promise((_, reject) => {
        assert.ok(signal, 'the request can be cancelled');
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const settle = () => new Promise((r) => setImmediate(r));

    for (const feature of ['visionLabel', 'estimateMeal']) {
      let result = null;
      const running = ai[feature](url('image/png', PNG)).then((r) => { result = r; });
      await settle();
      t.mock.timers.tick(29_999);
      await settle();
      assert.equal(result, null, 'still waiting just before the limit');
      t.mock.timers.tick(1);
      await running;
      assert.match(result.error || result.note, new RegExp(`${name} timed out after 30000ms`));
      assert.equal(result.requiresKey, true);
      if (feature === 'visionLabel') assert.match(result.error, /Enter the values manually/);
      else assert.deepEqual(result.items, []);
    }
  });
}

/* ---------------- 4. what kind of picture ---------------- */

test('the type sent is what the bytes are, not what the upload claimed', async (t) => {
  const ai = await load(t, PROVIDERS.gemini.env);
  const calls = stubFetch(t, vendor(PROVIDERS.gemini, JSON.stringify(LABEL)));
  await ai.visionLabel(url('image/png', JPEG));
  await ai.visionLabel(url('image/jpg', JPEG)); // not a real type; vendors want image/jpeg
  assert.deepEqual(calls.map((c) => c.body.contents[0].parts[1].inlineData.mimeType), ['image/jpeg', 'image/jpeg']);
});

test('a file no model could read is not paid for', async (t) => {
  const ai = await load(t, PROVIDERS.gemini.env);
  const calls = stubFetch(t, () => { throw new Error('no request expected'); });
  const notAPicture = Buffer.from('just some text pretending to be a photo').toString('base64');
  for (const bad of [url('image/png', notAPicture), url('image/gif', GIF), 'not a data url', undefined]) {
    assert.deepEqual(await ai.visionLabel(bad), { ok: false, error: 'Could not read the label. Please enter values manually.' });
    assert.equal((await ai.estimateMeal(bad)).note, 'Could not estimate from this photo.');
  }
  assert.deepEqual(calls, []);
});

test('a GIF label still goes to OpenAI, which reads them', async (t) => {
  const ai = await load(t, PROVIDERS.openai.env);
  const calls = stubFetch(t, vendor(PROVIDERS.openai, JSON.stringify(LABEL)));
  assert.equal((await ai.visionLabel(url('image/gif', GIF))).ok, true);
  assert.equal(takeImageUrl(calls[0].body), url('image/gif', GIF));
});

/* ---------------- 5. each provider at its own address, with its own key ---------------- */

test('openrouter: text questions go to OpenRouter too, as plain text', async (t) => {
  const ai = await load(t, PROVIDERS.openrouter.env);
  const calls = stubFetch(t, vendor(PROVIDERS.openrouter, 'Eat more dal.'));
  assert.equal(ai.providerName(), 'openrouter');
  assert.equal(await ai.coach('protein?', {}), 'Eat more dal.');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.Authorization, 'Bearer test-openrouter');
  assert.equal(typeof calls[0].body.messages[1].content, 'string');
});

test('mock or a mistyped provider never reaches OpenAI, whatever keys are set', async (t) => {
  for (const AI_PROVIDER of ['mock', 'opnai']) {
    const ai = await load(t, { AI_PROVIDER, ALLOW_PAID_AI: 'true', OPENAI_API_KEY: 'test-openai', LLM_API_KEY: 'test-llm' });
    const calls = stubFetch(t, () => { throw new Error('no request expected'); });
    assert.equal(ai.isConfigured(), false);
    assert.equal(ai.providerName(), 'mock');
    assert.deepEqual(await ai.visionLabel(url('image/png', PNG)), LABEL_NEEDS_PROVIDER);
    assert.deepEqual(await ai.estimateMeal(url('image/png', PNG)), MEAL_NEEDS_PROVIDER);
    assert.equal(await ai.coach('hello', {}), null);
    assert.equal(await ai.writeText('system', 'user'), null);
    assert.deepEqual(calls, [], AI_PROVIDER);
  }
});

test('one vendor\'s key is never sent to another', async (t) => {
  const everyKey = { OPENAI_API_KEY: 'test-openai', GEMINI_API_KEY: 'test-gemini', GROQ_API_KEY: 'test-groq', OPENROUTER_API_KEY: 'test-openrouter' };
  for (const name of ['openai', 'gemini', 'groq', 'openrouter']) {
    const p = PROVIDERS[name];
    const ai = await load(t, { ...everyKey, ...p.env });
    const calls = stubFetch(t, vendor(p, JSON.stringify(LABEL)));
    assert.equal((await ai.visionLabel(url('image/png', PNG))).ok, true);
    assert.equal(calls[0].headers[p.auth[0]], p.auth[1], name);
  }
  // Another vendor's key alone doesn't make this one configured.
  const ai = await load(t, { AI_PROVIDER: 'gemini', ALLOW_PAID_AI: 'true', OPENAI_API_KEY: 'test-openai' });
  assert.equal(ai.isConfigured(), false);
});

/* ---------------- 6. the two routes answer in the same shape ---------------- */

test('POST /label-scan and /meal-photo keep their response shapes', async (t) => {
  setEnv(t, PROVIDERS.gemini.env); // before the route's own first import of aiProvider.js
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec(fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8'));
  const db = {
    driver: 'sqlite',
    async q(sql, params = []) { return raw.prepare(sql).all(...params); },
    async q1(sql, params = []) { return raw.prepare(sql).get(...params) || null; },
    async run(sql, params = []) { return { changes: Number(raw.prepare(sql).run(...params).changes) }; },
  };
  const at = '2026-01-01T00:00:00Z';
  const clientId = `photo-test-${process.pid}`;
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)', ['o1', 'Gym', 'gym', at]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u1', 'o1', 'c@x.in', 'x', 'CLIENT', 'Client', 1, ?)`, [at]);
  await db.run('INSERT INTO clients (id, user_id, org_id, goal, created_at) VALUES (?, ?, ?, ?, ?)', [clientId, 'u1', 'o1', 'FAT_LOSS', at]);

  const routes = (await import('../src/routes/intelligence.js')).default;
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/intel', routes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  t.after(() => fs.rmSync(path.resolve(__dirname, '..', 'data', 'uploads', 'tmp', clientId), { recursive: true, force: true }));

  const token = jwt.sign({ sub: 'u1', role: 'CLIENT', org: 'o1', name: 'Client' }, config.jwtSecret, { expiresIn: '1h' });
  const post = async (route) => {
    const res = await realFetch(`http://127.0.0.1:${server.address().port}/intel${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ image: url('image/png', PNG) }),
    });
    return { status: res.status, body: await res.json() };
  };

  let answer;
  stubFetch(t, () => answer());
  const FIELDS = ['brand', 'calories', 'carbs', 'fat', 'fiber', 'name', 'protein', 'serving_size', 'sodium', 'sugar', 'unit'];
  const LABEL_KEYS = ['fields', 'imagePath', 'note', 'ocr', 'ok', 'provenance'];
  const keys = (o) => Object.keys(o).sort();

  answer = () => PROVIDERS.gemini.reply(JSON.stringify(LABEL));
  let label = await post('/label-scan');
  assert.equal(label.status, 200);
  assert.deepEqual(keys(label.body), LABEL_KEYS);
  assert.deepEqual(keys(label.body.fields), FIELDS);
  assert.equal(label.body.fields.name, 'Oats');
  assert.equal(label.body.fields.calories, '150');
  assert.deepEqual(label.body.ocr, { attempted: true, extracted: true, provider: 'gemini', confidence: 'REVIEW REQUIRED' });

  answer = () => PROVIDERS.gemini.reply(JSON.stringify(MEAL));
  let meal = await post('/meal-photo');
  assert.equal(meal.status, 200);
  assert.deepEqual(meal.body, { ok: true, estimated: true, ...MEAL });

  // The vendor fails: the same shapes, empty, and never a 5xx.
  answer = () => json({ error: 'nope' }, 500);
  label = await post('/label-scan');
  assert.equal(label.status, 200);
  assert.deepEqual(keys(label.body), LABEL_KEYS);
  assert.deepEqual(keys(label.body.fields), FIELDS);
  assert.equal(label.body.fields.name, '');
  assert.match(label.body.note, /Enter the values manually/);
  meal = await post('/meal-photo');
  assert.equal(meal.status, 200);
  assert.deepEqual(meal.body.items, []);
  assert.deepEqual(meal.body.range, { calories: [null, null] });

  // A model that can't see: the member is told to type it in.
  process.env.LLM_MODEL = 'gemini-embedding-001';
  answer = () => { throw new Error('no request expected'); };
  label = await post('/label-scan');
  assert.equal(label.body.note, LABEL_NEEDS_PROVIDER.note);
  assert.deepEqual(keys(label.body), LABEL_KEYS);
  meal = await post('/meal-photo');
  assert.deepEqual(meal.body, MEAL_NEEDS_PROVIDER);
});
