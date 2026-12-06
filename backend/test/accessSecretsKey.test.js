// ============================================================
// SEC-31: door-access credentials under their own key (2026-12-06 audit).
//
// The bug: the production guard tested config.isProd, which config.js
// never defined, so every credential was encrypted under the development
// key sha256('access-dev:' + JWT_SECRET) in production too.
//
// What these tests hold the fix to:
//   * nothing stored before the fix stops working -- with or without the
//     new key, before and after re-encryption (no gate goes dark);
//   * production never writes under the JWT_SECRET-derived key again, and
//     refuses BEFORE writing anything rather than half-saving;
//   * re-encryption is a dry run unless asked, verifies before it writes,
//     never clobbers a secret rotated meanwhile, leaves what it cannot read
//     alone, and can be reversed;
//   * what is written can still be read by the code from before the fix
//     (rollback), as long as ACCESS_SECRET_KEY stays set.
// Nothing here prints or returns a plaintext except to compare it.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createDecipheriv, createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';

delete process.env.MFA_REQUIRED_ROLES;
const { config } = await import('../src/config.js');
const secrets = await import('../src/services/access/secrets.js');
const {
  encryptSecret, decryptSecret, secretKeySource, accessSecretsWritable, accessSecretsConfig,
  accessSecretsInventory, reencryptSecrets, readSecret, AccessSecretsUnavailableError, ACCESS_KEY_MIN_LENGTH,
} = secrets;
const { accessSecretsHealth } = await import('../src/services/platform/systemHealth.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const ts = '2026-01-01T00:00:00Z';
const KEY = 'test-access-secret-key-0123456789abcdef-current';
const PREV = 'test-access-secret-key-0123456789abcdef-previous';

/** Runs fn with these env vars (undefined = unset) and NODE env, then restores both. */
async function withEnv({ nodeEnv, ...vars }, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const savedNode = config.nodeEnv;
  try {
    for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    if (nodeEnv) config.nodeEnv = nodeEnv;
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    config.nodeEnv = savedNode;
  }
}
const NO_KEYS = { ACCESS_SECRET_KEY: undefined, ACCESS_SECRET_KEY_PREVIOUS: undefined };

/** decryptSecret exactly as it was BEFORE SEC-31 (git show 867ac22), for the rollback checks. */
function decryptLikeOldCode(stored, accessSecretKey) {
  const key = accessSecretKey && accessSecretKey.length >= 32
    ? createHash('sha256').update(accessSecretKey).digest()
    : createHash('sha256').update(`access-dev:${config.jwtSecret}`).digest();
  const [v, iv, tag, data] = String(stored).split(':');
  if (v !== 'v1') throw new Error('format');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, p = []) { const st = raw.prepare(sql); return p.length ? st.all(...p) : st.all(); },
    async q1(sql, p = []) { const rows = await mk().q(sql, p); return rows[0] || null; },
    async run(sql, p = []) { const st = raw.prepare(sql); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    async tx(fn) { return fn(mk()); },
    raw,
  });
  return mk();
}

/** The access API on the real routes (as accessApi.test.js builds it). */
async function startApi() {
  const express = (await import('express')).default;
  const jwt = (await import('jsonwebtoken')).default;
  const accessRoutes = await import('../src/routes/access.js');
  const { resetRateLimits } = await import('../src/rateLimit.js');
  const { invalidateUserActive } = await import('../src/auth.js');
  resetRateLimits();
  invalidateUserActive('own1');
  const db = await memDb();
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'o1', 'gym-one', ts]);
  await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?,?)', ['o1', 100]);
  for (const [id, role] of [['own1', 'GYM_OWNER'], ['cli1', 'CLIENT']]) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?,?,?,'x',?,?,1,?)`,
      [id, 'o1', `${id}@x.in`, role, id, ts]);
  }
  await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?,?,?,?)', ['c1', 'cli1', 'o1', ts]);
  const app = express();
  app.use('/api/access/hook', express.raw({ type: 'application/json', limit: '512kb' }));
  app.use(express.json());
  app.use('/api/access', accessRoutes.accessWebhookRoutes(db));
  app.use('/api/admin/access', accessRoutes.default(db));
  app.use((err, _req, res, _next) => { res.status(err.status || 400).json({ error: err.message, code: err.code }); });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ sub: 'own1', role: 'GYM_OWNER', org: 'o1', name: 'own1', email: 'own1@x.in' }, config.jwtSecret);
  const call = async (method, url, body) => {
    const r = await fetch(`${base}${url}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  /** A signed door event, as the gate controller sends it. */
  let n = 0;
  const hook = async (providerId, secret) => {
    n += 1;
    const raw = JSON.stringify({ user_id: 'badge-7', event_id: `e${n}`, direction: n % 2 ? 'entry' : 'exit', timestamp: new Date(Date.now() - 1000).toISOString() });
    const at = Math.floor(Date.now() / 1000);
    const r = await fetch(`${base}/api/access/hook/${providerId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-skos-timestamp': String(at), 'x-skos-signature': createHmac('sha256', secret).update(`${at}.${raw}`).digest('hex') },
      body: raw,
    });
    return r.status;
  };
  const connect = async (name) => {
    const created = await call('POST', '/api/admin/access/providers', { providerKey: 'generic_webhook', displayName: name });
    assert.equal(created.status, 201, created.json?.error);
    const id = created.json.provider.id;
    await db.run(`INSERT INTO access_member_mappings (id, org_id, user_id, client_id, provider_id, external_user_id, created_at, updated_at)
                  VALUES (?,?,?,?,?,?,?,?)`, [`map-${id}`, 'o1', 'cli1', 'c1', id, 'badge-7', ts, ts]);
    return { id, secret: created.json.signingSecretShownOnce };
  };
  const close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return { db, call, hook, connect, close };
}

const ciphertexts = async (db) => (await db.q('SELECT id, ciphertext FROM access_provider_secrets ORDER BY id')).map((r) => `${r.id}=${r.ciphertext}`);

// ----------------------------------------------------------------------

test('a credential stored before the fix stays readable once ACCESS_SECRET_KEY is set; new ones go under the key', async () => {
  const legacy = await withEnv(NO_KEYS, () => encryptSecret('gate-api-key-legacy'));
  assert.equal(await withEnv(NO_KEYS, () => secretKeySource(legacy)), 'legacy');

  await withEnv({ ACCESS_SECRET_KEY: KEY }, () => {
    assert.equal(decryptSecret(legacy), 'gate-api-key-legacy', 'no gate goes dark on the day this deploys');
    assert.equal(secretKeySource(legacy), 'legacy');
    const fresh = encryptSecret('gate-api-key-new');
    assert.equal(secretKeySource(fresh), 'ACCESS_SECRET_KEY');
    assert.equal(decryptSecret(fresh), 'gate-api-key-new');
    // Same v1 format, so the code from before the fix reads it (rollback).
    assert.match(fresh, /^v1:/);
    assert.equal(decryptLikeOldCode(fresh, KEY), 'gate-api-key-new');
    // ...but that old code CANNOT read a legacy row once the key is set:
    // this is why rows are re-encrypted before any rollback.
    assert.throws(() => decryptLikeOldCode(legacy, KEY));
  });
  // Without the key the new row is unreadable, by design (never garbage).
  const underKey = await withEnv({ ACCESS_SECRET_KEY: KEY }, () => encryptSecret('x-y-z-w'));
  await withEnv(NO_KEYS, () => assert.equal(secretKeySource(underKey), 'unreadable'));
});

test('production and staging never write under the JWT_SECRET-derived key: no key, or a short one, refuses; reads still work', async () => {
  const legacy = await withEnv(NO_KEYS, () => encryptSecret('gate-api-key-legacy'));
  for (const nodeEnv of ['production', 'staging']) {
    await withEnv({ nodeEnv, ...NO_KEYS }, () => {
      assert.equal(accessSecretsWritable(), false, nodeEnv);
      assert.throws(() => encryptSecret('anything'), (e) => e instanceof AccessSecretsUnavailableError && e.status === 503 && e.code === 'access_secrets_unavailable');
      assert.equal(decryptSecret(legacy), 'gate-api-key-legacy', 'existing credentials keep working');
      const cfg = accessSecretsConfig();
      assert.equal(cfg.writable, false);
      assert.match(cfg.problem, /ACCESS_SECRET_KEY is not set/);
    });
    await withEnv({ nodeEnv, ACCESS_SECRET_KEY: 'too-short-key', ACCESS_SECRET_KEY_PREVIOUS: undefined }, () => {
      assert.equal(accessSecretsWritable(), false);
      assert.match(accessSecretsConfig().problem, new RegExp(`shorter than ${ACCESS_KEY_MIN_LENGTH}`));
      assert.equal(JSON.stringify(accessSecretsConfig()).includes('too-short-key'), false, 'never the value');
    });
    await withEnv({ nodeEnv, ACCESS_SECRET_KEY: KEY }, () => {
      assert.equal(accessSecretsWritable(), true);
      assert.equal(secretKeySource(encryptSecret('v')), 'ACCESS_SECRET_KEY');
      assert.equal(JSON.stringify(accessSecretsConfig()).includes(KEY), false, 'never the value');
    });
  }
});

test('the routes refuse (503) BEFORE writing: no half-made connection, and a failed rotation keeps the old secret working', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const door = await withEnv(NO_KEYS, () => api.connect('Main door'));
  assert.equal(await api.hook(door.id, door.secret), 200, 'the door works');
  const before = await ciphertexts(api.db);

  await withEnv({ nodeEnv: 'production', ...NO_KEYS }, async () => {
    const created = await api.call('POST', '/api/admin/access/providers', { providerKey: 'generic_webhook', displayName: 'Back door' });
    assert.equal(created.status, 503);
    assert.equal(created.json.code, 'access_secrets_unavailable');
    assert.equal(Number((await api.db.q1('SELECT COUNT(*) AS n FROM access_providers')).n), 1, 'no connection row was left behind');

    const rotated = await api.call('POST', `/api/admin/access/providers/${door.id}/rotate-secret`, { kind: 'webhook_secret' });
    assert.equal(rotated.status, 503);
    assert.deepEqual(await ciphertexts(api.db), before, 'the stored secret was not touched');
    assert.equal(await api.hook(door.id, door.secret), 200, 'and the door still works, in production, without the key');
  });

  // With the key, both work again (and the new secret is under it).
  await withEnv({ nodeEnv: 'production', ACCESS_SECRET_KEY: KEY }, async () => {
    const back = await api.connect('Back door');
    assert.equal(await api.hook(back.id, back.secret), 200);
    assert.equal(await api.hook(door.id, door.secret), 200, 'the legacy door too');
    const inv = await accessSecretsInventory(api.db);
    assert.deepEqual(inv.byKey, { ACCESS_SECRET_KEY: 1, ACCESS_SECRET_KEY_PREVIOUS: 0, legacy: 1, unreadable: 0 });
  });
});

test('re-encryption: a dry run writes nothing; --apply moves every readable row, values unchanged, doors keep opening; it is idempotent and reversible', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const doors = await withEnv(NO_KEYS, async () => [await api.connect('A'), await api.connect('B'), await api.connect('C')]);
  // One row no configured key can open (e.g. written under a key since lost).
  await api.db.run(`INSERT INTO access_provider_secrets (id, org_id, provider_id, kind, ciphertext, hint, rotated_at, created_at)
    VALUES ('zz-unreadable', 'o1', ?, 'api_key', ?, 'abcd', ?, ?)`,
  [doors[0].id, await withEnv({ ACCESS_SECRET_KEY: 'a-key-nobody-has-any-more-0123456789abcdef' }, () => encryptSecret('lost')), ts, ts]);
  const unreadableBefore = (await api.db.q1(`SELECT ciphertext FROM access_provider_secrets WHERE id = 'zz-unreadable'`)).ciphertext;

  await withEnv({ ACCESS_SECRET_KEY: KEY }, async () => {
    assert.deepEqual((await accessSecretsInventory(api.db)).byKey, { ACCESS_SECRET_KEY: 0, ACCESS_SECRET_KEY_PREVIOUS: 0, legacy: 3, unreadable: 1 });

    const before = await ciphertexts(api.db);
    const dry = await reencryptSecrets(api.db, { to: 'ACCESS_SECRET_KEY' });
    assert.deepEqual(dry, { total: 4, already: 0, changed: 0, wouldChange: 3, skipped: 0, unreadable: 1 });
    assert.deepEqual(await ciphertexts(api.db), before, 'a dry run writes nothing');

    const applied = await reencryptSecrets(api.db, { to: 'ACCESS_SECRET_KEY', apply: true });
    assert.deepEqual(applied, { total: 4, already: 0, changed: 3, wouldChange: 0, skipped: 0, unreadable: 1 });
    assert.deepEqual((await accessSecretsInventory(api.db)).byKey, { ACCESS_SECRET_KEY: 3, ACCESS_SECRET_KEY_PREVIOUS: 0, legacy: 0, unreadable: 1 });
    assert.equal((await api.db.q1(`SELECT ciphertext FROM access_provider_secrets WHERE id = 'zz-unreadable'`)).ciphertext, unreadableBefore, 'left alone');
    for (const d of doors) {
      assert.equal(await readSecret(api.db, { providerId: d.id, kind: 'webhook_secret' }), d.secret, 'same value');
      assert.equal(await api.hook(d.id, d.secret), 200, 'the gate still opens');
      // Rollback-safe: the code from before the fix reads it while the key stays set.
      const row = await api.db.q1(`SELECT ciphertext FROM access_provider_secrets WHERE provider_id = ? AND kind = 'webhook_secret'`, [d.id]);
      assert.equal(decryptLikeOldCode(row.ciphertext, KEY), d.secret);
    }
    assert.deepEqual(await reencryptSecrets(api.db, { to: 'ACCESS_SECRET_KEY', apply: true }),
      { total: 4, already: 3, changed: 0, wouldChange: 0, skipped: 0, unreadable: 1 }, 'running it twice changes nothing');

    // The way back, for returning to the old code WITHOUT the key.
    const back = await reencryptSecrets(api.db, { to: 'legacy', apply: true });
    assert.equal(back.changed, 3);
  });
  await withEnv(NO_KEYS, async () => {
    for (const d of doors) {
      const row = await api.db.q1(`SELECT ciphertext FROM access_provider_secrets WHERE provider_id = ? AND kind = 'webhook_secret'`, [d.id]);
      assert.equal(decryptLikeOldCode(row.ciphertext, undefined), d.secret, 'the old code without the key reads it again');
      assert.equal(await api.hook(d.id, d.secret), 200);
    }
  });
  await withEnv(NO_KEYS, async () => {
    await assert.rejects(reencryptSecrets(api.db, { to: 'ACCESS_SECRET_KEY' }), /must be set/);
    await assert.rejects(reencryptSecrets(api.db, { to: 'something-else' }), /unknown target/);
  });
});

test('re-encryption never overwrites a secret rotated while it runs (compare-and-swap)', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const door = await withEnv(NO_KEYS, () => api.connect('A'));
  await withEnv({ ACCESS_SECRET_KEY: KEY }, async () => {
    // The owner rotates the secret between the script's read and its write.
    const racing = {
      ...api.db,
      async q(sql, p) {
        const rows = await api.db.q(sql, p);
        if (/SELECT id, ciphertext FROM access_provider_secrets/.test(sql)) {
          await api.db.run('UPDATE access_provider_secrets SET ciphertext = ? WHERE id = ?', [encryptSecret('rotated-meanwhile-0000'), rows[0].id]);
        }
        return rows;
      },
    };
    const counts = await reencryptSecrets(racing, { to: 'ACCESS_SECRET_KEY', apply: true });
    assert.deepEqual([counts.changed, counts.skipped], [0, 1]);
    assert.equal(await readSecret(api.db, { providerId: door.id, kind: 'webhook_secret' }), 'rotated-meanwhile-0000', 'the rotation won');
  });
});

test('a key kept as ACCESS_SECRET_KEY_PREVIOUS still opens what it wrote, and re-encryption moves those rows to the current key', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const door = await withEnv({ ACCESS_SECRET_KEY: PREV, ACCESS_SECRET_KEY_PREVIOUS: undefined }, () => api.connect('A'));
  await withEnv({ ACCESS_SECRET_KEY: KEY, ACCESS_SECRET_KEY_PREVIOUS: PREV }, async () => {
    assert.deepEqual((await accessSecretsInventory(api.db)).byKey, { ACCESS_SECRET_KEY: 0, ACCESS_SECRET_KEY_PREVIOUS: 1, legacy: 0, unreadable: 0 });
    assert.equal(await api.hook(door.id, door.secret), 200);
    assert.equal((await reencryptSecrets(api.db, { to: 'ACCESS_SECRET_KEY', apply: true })).changed, 1);
    assert.deepEqual((await accessSecretsInventory(api.db)).byKey, { ACCESS_SECRET_KEY: 1, ACCESS_SECRET_KEY_PREVIOUS: 0, legacy: 0, unreadable: 0 });
  });
  await withEnv({ ACCESS_SECRET_KEY: KEY, ACCESS_SECRET_KEY_PREVIOUS: undefined }, async () => {
    assert.equal(await api.hook(door.id, door.secret), 200, 'the previous key can now be removed');
  });
});

test('a tampered or malformed ciphertext fails loudly; it never decrypts to something else', async () => {
  await withEnv({ ACCESS_SECRET_KEY: KEY }, () => {
    const good = encryptSecret('gate-api-key');
    const [v, iv, tag, data] = good.split(':');
    const bytes = Buffer.from(data, 'base64');
    bytes[0] ^= 1;
    const tampered = [v, iv, tag, bytes.toString('base64')].join(':');
    assert.throws(() => decryptSecret(tampered), /unreadable/);
    assert.equal(secretKeySource(tampered), 'unreadable');
    for (const bad of ['', 'v2:a:b:c', 'v1:only-three:parts', 'plaintext-api-key']) assert.throws(() => decryptSecret(bad));
  });
});

test('System Health counts which key the credentials are under and warns, without a value in sight', async (t) => {
  const api = await startApi();
  t.after(() => api.close());
  const door = await withEnv(NO_KEYS, () => api.connect('A'));
  await withEnv({ ACCESS_SECRET_KEY: KEY }, async () => {
    const h = await accessSecretsHealth(api.db);
    assert.equal(h.writable, true);
    assert.equal(h.stored, 1);
    assert.equal(h.byKey.legacy, 1);
    assert.match(h.warning, /1 door-access credential\(s\) are still encrypted with the JWT_SECRET-derived key.*--reencrypt/);
    const s = JSON.stringify(h);
    assert.equal(s.includes(door.secret), false);
    assert.equal(s.includes(KEY), false);
    await reencryptSecrets(api.db, { to: 'ACCESS_SECRET_KEY', apply: true });
    assert.equal((await accessSecretsHealth(api.db)).warning, null, 'clean once re-encrypted');
  });
  await withEnv({ nodeEnv: 'production', ...NO_KEYS }, async () => {
    const h = await accessSecretsHealth(api.db);
    assert.equal(h.writable, false);
    assert.match(h.warning, /cannot be opened with any configured key/, 'rows under a key this server lacks are flagged');
  });
});
