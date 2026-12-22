// ============================================================
// PRIVATE CONCERNS -- authorization matrix.
//
// Actors: author, another client of the same gym, a trainer of the same
// gym, the trainer being complained about, the owner, the owner of another
// gym, a trainer of another gym, a manager, a signed-out visitor, an
// independent client. Operations: create, list, read, read photo, change
// status. Categories: equipment_issue, hygiene, trainer_feedback, other.
//
// The rule asserted hardest: no trainer can read or list trainer_feedback
// or other in any way, including by guessing the id.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { signToken } from '../src/auth.js';
import { id, now } from '../src/ids.js';
import { deleteObject } from '../src/storage.js';
import { TRAINER_VISIBLE_CATEGORIES, privacyLine } from '../src/services/concerns/policy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const CATS = ['equipment_issue', 'hygiene', 'trainer_feedback', 'other'];

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  const db = {
    driver: 'sqlite',
    async q(sql, params = []) { const s = raw.prepare(sql); return params.length ? s.all(...params) : s.all(); },
    async q1(sql, params = []) { return (await db.q(sql, params))[0] || null; },
    async run(sql, params = []) { const s = raw.prepare(sql); const r = params.length ? s.run(...params) : s.run(); return { changes: Number(r.changes) }; },
    async tx(fn) { raw.exec('BEGIN'); try { const o = await fn(db); raw.exec('COMMIT'); return o; } catch (e) { raw.exec('ROLLBACK'); throw e; } },
    raw,
  };
  return db;
}

/** A real 32x32 PNG (storage.js rejects images under 32px). */
function pngDataUrl() {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(32, 0); ihdr.writeUInt32BE(32, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.alloc(32 * (1 + 32 * 3));
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

async function world() {
  const db = await memDb();
  const ts = now();
  const org = async (name, type = 'gym') => {
    const oid = id('org');
    await db.run('INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, ?, ?, ?, ?)', [oid, name, oid, type, ts]);
    return oid;
  };
  const gymA = await org('Gym A');
  const gymB = await org('Gym B');
  const indie = await org('Independent', 'independent');
  const user = async (orgId, role, name) => {
    const uid = id('usr');
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, phone, avatar, active, created_at)
                  VALUES (?, ?, ?, 'x', ?, ?, ?, ?, 1, ?)`,
      [uid, orgId, `${uid}@test.local`, role, name, `+91-${uid.slice(-6)}`, `https://img.test/${uid}.png`, ts]);
    if (role === 'TRAINER') await db.run('INSERT INTO trainers (user_id, org_id) VALUES (?, ?)', [uid, orgId]);
    if (role === 'CLIENT') await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)', [id('cli'), uid, orgId, ts]);
    const u = await db.q1('SELECT * FROM users WHERE id = ?', [uid]);
    return { ...u, token: signToken(u) };
  };
  const actors = {
    author: await user(gymA, 'CLIENT', 'Asha Author'),
    otherClient: await user(gymA, 'CLIENT', 'Omar Other'),
    trainer: await user(gymA, 'TRAINER', 'Tara Trainer'),
    accusedTrainer: await user(gymA, 'TRAINER', 'Ravi Reviewed'),
    owner: await user(gymA, 'GYM_OWNER', 'Owen Owner'),
    manager: await user(gymA, 'MANAGER', 'Mira Manager'),
    otherOwner: await user(gymB, 'GYM_OWNER', 'Bea OtherOwner'),
    otherTrainer: await user(gymB, 'TRAINER', 'Bo OtherTrainer'),
    independent: await user(indie, 'CLIENT', 'Ian Independent'),
  };

  const concernRoutes = (await import('../src/routes/concerns.js')).default;
  const app = express();
  app.set('db', db);
  app.use(express.json({ limit: '8mb' }));
  app.use('/api/concerns', concernRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  const call = async (method, p, body, actor) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(actor ? { Authorization: `Bearer ${actor.token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') || '';
    let json = null;
    if (type.includes('json')) { try { json = await res.json(); } catch { /* empty */ } } else { await res.arrayBuffer(); }
    return { status: res.status, json, type, cache: res.headers.get('cache-control') };
  };
  const close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return { db, actors, call, close, gymA, gymB };
}

/** Every key and string value anywhere in a JSON value. */
function walk(v, keys = [], values = []) {
  if (Array.isArray(v)) v.forEach((x) => walk(x, keys, values));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x, keys, values); }
  else if (typeof v === 'string') values.push(v);
  return { keys, values };
}
const AUTHOR_KEYS = ['author', 'author_id', 'author_user_id', 'name', 'email', 'phone', 'avatar', 'user_id'];
function assertNoAuthorData(json, author, where) {
  const { keys, values } = walk(json);
  for (const k of AUTHOR_KEYS) {
    if (k === 'author' && keys.includes('author')) {
      // the owner serializer has an `author` key; for trainers / anonymous it must be absent or null
      const authors = []; (function f(v) { if (Array.isArray(v)) v.forEach(f); else if (v && typeof v === 'object') { if ('author' in v) authors.push(v.author); Object.values(v).forEach(f); } })(json);
      assert.ok(authors.every((a) => a === null), `${where}: author block present`);
      continue;
    }
    assert.ok(!keys.includes(k), `${where}: key "${k}" present`);
  }
  for (const secret of [author.id, author.name, author.email, author.phone, author.avatar]) {
    assert.ok(!values.some((s) => s.includes(secret)), `${where}: author value "${secret}" leaked`);
  }
}

test('private concerns: full authorization matrix', async (t) => {
  const w = await world();
  const { actors: A, call } = w;
  const photoKeys = [];
  t.after(async () => {
    for (const k of photoKeys) await deleteObject(k);
    await w.close();
  });

  // ---------- CREATE ----------
  const ids = {};
  await t.test('author creates one concern per category, each with a photo', async () => {
    for (const category of CATS) {
      const r = await call('POST', '/api/concerns', { category, message: `  ${category} report, please look at this soon  `, photo: pngDataUrl() }, A.author);
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.equal(r.json.concern.message, `${category} report, please look at this soon`, 'message trimmed');
      assert.equal(r.json.concern.status, 'open');
      assert.ok(r.json.concern.photo_url.startsWith('/api/concerns/'));
      assert.equal(r.cache, 'private, no-store');
      ids[category] = r.json.concern.id;
    }
    const anon = await call('POST', '/api/concerns', { category: 'trainer_feedback', message: 'Ravi keeps skipping my sessions', is_anonymous: true }, A.author);
    assert.equal(anon.status, 201, JSON.stringify(anon.json));
    assert.equal(anon.json.concern.is_anonymous, true);
    ids.anon = anon.json.concern.id;
    const rows = await w.db.q('SELECT photo_key FROM private_concerns WHERE photo_key IS NOT NULL');
    photoKeys.push(...rows.map((r) => r.photo_key));
  });

  await t.test('create: who may, who may not', async () => {
    const msg = { category: 'equipment_issue', message: 'The squat rack pin is bent' };
    assert.equal((await call('POST', '/api/concerns', msg, A.trainer)).status, 201, 'trainer may raise equipment');
    for (const who of ['owner', 'otherOwner', 'manager', 'independent']) {
      assert.equal((await call('POST', '/api/concerns', msg, A[who])).status, 404, `${who} cannot create`);
    }
    assert.equal((await call('POST', '/api/concerns', msg)).status, 401, 'unauthenticated cannot create');
    // trainer_feedback is client-only
    assert.equal((await call('POST', '/api/concerns', { category: 'trainer_feedback', message: 'About a colleague here' }, A.trainer)).status, 422);
    // anonymous only for trainer_feedback
    assert.equal((await call('POST', '/api/concerns', { ...msg, is_anonymous: true }, A.author)).status, 422);
    // client cannot choose the gym or author
    const spoof = await call('POST', '/api/concerns', { ...msg, org_id: w.gymB, author_user_id: A.otherClient.id }, A.author);
    assert.equal(spoof.status, 422, 'unknown fields rejected (strict schema)');
    // message bounds
    assert.equal((await call('POST', '/api/concerns', { category: 'other', message: '   short   ' }, A.author)).status, 422);
    assert.equal((await call('POST', '/api/concerns', { category: 'other', message: 'x'.repeat(1001) }, A.author)).status, 422);
    // photo type and signature
    assert.equal((await call('POST', '/api/concerns', { ...msg, photo: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }, A.author)).status, 422);
    const fakePng = `data:image/png;base64,${Buffer.from('not really a png at all').toString('base64')}`;
    assert.equal((await call('POST', '/api/concerns', { ...msg, photo: fakePng }, A.author)).status, 422);
  });

  // ---------- LIST ----------
  await t.test('list: author sees own; nobody else lists them as "mine"', async () => {
    const mine = await call('GET', '/api/concerns/mine', undefined, A.author);
    assert.equal(mine.status, 200);
    assert.equal(mine.json.concerns.length, 5);
    const other = await call('GET', '/api/concerns/mine', undefined, A.otherClient);
    assert.equal(other.json.concerns.length, 0);
    assert.equal((await call('GET', '/api/concerns/mine')).status, 401);
    assert.equal((await call('GET', '/api/concerns/mine', undefined, A.independent)).status, 404);
  });

  await t.test('list: owner sees every category of their gym, with open count', async () => {
    const r = await call('GET', '/api/concerns/gym', undefined, A.owner);
    assert.equal(r.status, 200);
    assert.equal(r.json.concerns.length, 6); // 5 by author + 1 by trainer
    assert.equal(r.json.open_count, 6);
    const named = r.json.concerns.find((c) => c.id === ids.equipment_issue);
    assert.equal(named.author.name, 'Asha Author');
    const filtered = await call('GET', '/api/concerns/gym?category=hygiene', undefined, A.owner);
    assert.deepEqual(filtered.json.concerns.map((c) => c.id), [ids.hygiene]);
    const paged = await call('GET', '/api/concerns/gym?limit=2&offset=0', undefined, A.owner);
    assert.equal(paged.json.concerns.length, 2);
    assert.equal(paged.json.has_more, true);
    for (const who of ['trainer', 'accusedTrainer', 'otherClient', 'author', 'manager', 'independent', 'otherTrainer']) {
      assert.equal((await call('GET', '/api/concerns/gym', undefined, A[who])).status, 404, `${who} cannot use the owner list`);
    }
    const otherGym = await call('GET', '/api/concerns/gym', undefined, A.otherOwner);
    assert.equal(otherGym.json.concerns.length, 0, 'other gym owner sees none of gym A');
    assert.equal((await call('GET', '/api/concerns/gym')).status, 401);
  });

  await t.test('list: trainers see ONLY equipment_issue and hygiene of their own gym', async () => {
    for (const who of ['trainer', 'accusedTrainer']) {
      const r = await call('GET', '/api/concerns/trainer', undefined, A[who]);
      assert.equal(r.status, 200);
      const cats = new Set(r.json.concerns.map((c) => c.category));
      for (const c of cats) assert.ok(TRAINER_VISIBLE_CATEGORIES.includes(c), `${who} listed ${c}`);
      assert.ok(!r.json.concerns.some((c) => c.id === ids.trainer_feedback || c.id === ids.other || c.id === ids.anon));
      assert.equal(r.json.concerns.length, 3); // equipment + hygiene by author, equipment by trainer
      assertNoAuthorData(r.json, A.author, `${who} list`);
    }
    const other = await call('GET', '/api/concerns/trainer', undefined, A.otherTrainer);
    assert.equal(other.json.concerns.length, 0, 'trainer of another gym sees nothing');
    for (const who of ['owner', 'author', 'otherClient', 'manager', 'independent']) {
      assert.equal((await call('GET', '/api/concerns/trainer', undefined, A[who])).status, 404, `${who} cannot use trainer list`);
    }
  });

  // ---------- READ + READ PHOTO ----------
  await t.test('read and photo: the full matrix', async () => {
    const expect = (who, category) => {
      if (who === 'author' || who === 'owner') return 200;
      if ((who === 'trainer' || who === 'accusedTrainer') && TRAINER_VISIBLE_CATEGORIES.includes(category)) return 200;
      return 404;
    };
    const everyone = ['author', 'otherClient', 'trainer', 'accusedTrainer', 'owner', 'otherOwner', 'otherTrainer', 'manager', 'independent'];
    for (const category of CATS) {
      const cid = ids[category];
      for (const who of everyone) {
        const want = expect(who, category);
        const r = await call('GET', `/api/concerns/${cid}`, undefined, A[who]);
        assert.equal(r.status, want, `read ${category} as ${who}`);
        const p = await call('GET', `/api/concerns/${cid}/photo`, undefined, A[who]);
        assert.equal(p.status, want, `photo ${category} as ${who}`);
        if (want === 200) assert.equal(p.type, 'image/png');
        if (want === 200 && (who === 'trainer' || who === 'accusedTrainer')) {
          assert.equal(r.json.audience, 'trainer');
          assertNoAuthorData(r.json, A.author, `${who} read ${category}`);
        }
      }
      assert.equal((await call('GET', `/api/concerns/${cid}`)).status, 401);
      assert.equal((await call('GET', `/api/concerns/${cid}/photo`)).status, 401);
    }
    // guessed / non-existent id: same 404 as "exists but not yours"
    assert.equal((await call('GET', '/api/concerns/cnc_doesnotexist', undefined, A.owner)).status, 404);
    // the anonymous trainer_feedback: never to the accused trainer, by id
    assert.equal((await call('GET', `/api/concerns/${ids.anon}`, undefined, A.accusedTrainer)).status, 404);
  });

  await t.test('anonymous: owner never receives author identity', async () => {
    const one = await call('GET', `/api/concerns/${ids.anon}`, undefined, A.owner);
    assert.equal(one.status, 200);
    assert.equal(one.json.concern.author_label, 'Anonymous member');
    assertNoAuthorData(one.json, A.author, 'owner read anonymous');
    const list = await call('GET', '/api/concerns/gym?category=trainer_feedback', undefined, A.owner);
    const anonItem = list.json.concerns.find((c) => c.id === ids.anon);
    assertNoAuthorData(anonItem, A.author, 'owner list anonymous item');
    const mine = await call('GET', `/api/concerns/${ids.anon}`, undefined, A.author);
    assert.equal(mine.json.concern.is_anonymous, true, 'author still sees it, marked anonymous');
  });

  // ---------- CHANGE STATUS ----------
  await t.test('status: only the owner of that gym; trainers never', async () => {
    for (const category of CATS) {
      for (const who of ['author', 'otherClient', 'trainer', 'accusedTrainer', 'otherOwner', 'otherTrainer', 'manager', 'independent']) {
        const r = await call('PATCH', `/api/concerns/${ids[category]}/status`, { status: 'resolved' }, A[who]);
        assert.equal(r.status, 404, `${who} changing ${category}`);
      }
      assert.equal((await call('PATCH', `/api/concerns/${ids[category]}/status`, { status: 'resolved' })).status, 401);
    }
    const unchanged = await w.db.q1('SELECT status FROM private_concerns WHERE id = ?', [ids.hygiene]);
    assert.equal(unchanged.status, 'open');

    const r = await call('PATCH', `/api/concerns/${ids.hygiene}/status`, { status: 'in_progress' }, A.owner);
    assert.equal(r.status, 200);
    assert.equal(r.json.concern.status, 'in_progress');
    assert.equal((await call('PATCH', `/api/concerns/${ids.hygiene}/status`, { status: 'resolved' }, A.owner)).json.concern.status, 'resolved');
    assert.equal((await call('PATCH', `/api/concerns/${ids.hygiene}/status`, { status: 'open' }, A.owner)).json.concern.status, 'open', 'reopen allowed');
    assert.equal((await call('PATCH', `/api/concerns/${ids.hygiene}/status`, { status: 'closed' }, A.owner)).status, 422);

    const anonStatus = await call('PATCH', `/api/concerns/${ids.anon}/status`, { status: 'in_progress' }, A.owner);
    assertNoAuthorData(anonStatus.json, A.author, 'owner status response for anonymous');
  });

  await t.test('author sees "Updated", gets a content-free notification, can mark seen', async () => {
    const mine = await call('GET', '/api/concerns/mine', undefined, A.author);
    const hyg = mine.json.concerns.find((c) => c.id === ids.hygiene);
    assert.equal(hyg.has_unseen_update, true);
    assert.ok(mine.json.unseen_count >= 1);
    const notes = await w.db.q("SELECT user_id, body, data_json FROM notifications WHERE type = 'concern_status'");
    assert.ok(notes.length >= 1);
    assert.ok(notes.every((n) => n.user_id === A.author.id), 'only the author is notified');
    assert.ok(notes.every((n) => !n.body.includes('report, please look')), 'no message text in notifications');
    assert.equal((await call('POST', `/api/concerns/${ids.hygiene}/seen`, {}, A.owner)).status, 404, 'only the author marks seen');
    assert.equal((await call('POST', `/api/concerns/${ids.hygiene}/seen`, {}, A.author)).status, 200);
    const after = await call('GET', `/api/concerns/${ids.hygiene}`, undefined, A.author);
    assert.equal(after.json.concern.has_unseen_update, false);
  });

  await t.test('rate limit: 5 per rolling 24h, then 429', async () => {
    // author already has 5 in the window
    const r = await call('POST', '/api/concerns', { category: 'other', message: 'One more thing to report' }, A.author);
    assert.equal(r.status, 429);
    assert.match(r.json.message, /24 hours/);
    // older than 24h no longer counts
    const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    await w.db.run('UPDATE private_concerns SET created_at = ? WHERE id = ?', [old, ids.other]);
    assert.equal((await call('POST', '/api/concerns', { category: 'other', message: 'One more thing to report' }, A.author)).status, 201);
  });

  await t.test('options: privacy copy comes from the visibility table', async () => {
    const c = await call('GET', '/api/concerns/options', undefined, A.author);
    assert.equal(c.status, 200);
    assert.deepEqual(c.json.categories.map((x) => x.key), CATS);
    for (const cat of c.json.categories) assert.equal(cat.privacy, privacyLine(cat.key));
    const tr = await call('GET', '/api/concerns/options', undefined, A.trainer);
    assert.ok(!tr.json.categories.some((x) => x.key === 'trainer_feedback'), 'trainers are not offered trainer_feedback');
    for (const who of ['owner', 'manager', 'independent']) assert.equal((await call('GET', '/api/concerns/options', undefined, A[who])).status, 404);
  });

  await t.test('a stale or switched session (token org != user org) gets nothing', async () => {
    const forged = signToken({ ...A.trainer, org_id: w.gymB });
    const r = await call('GET', '/api/concerns/trainer', undefined, { token: forged });
    assert.equal(r.status, 404);
  });
});

test('private concerns never reach community, feed, search or realtime code', () => {
  const src = path.resolve(__dirname, '..', 'src');
  const files = [];
  (function list(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) list(p); else if (p.endsWith('.js')) files.push(p); } })(src);
  const allowed = new Set([path.join(src, 'routes', 'concerns.js'), path.join(src, 'index.js')]);
  const concernsDir = path.join(src, 'services', 'concerns') + path.sep;
  const offenders = files.filter((f) => !allowed.has(f) && !f.startsWith(concernsDir))
    .filter((f) => /private_concerns|services\/concerns\/|routes\/concerns\.js/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(offenders.map((f) => path.relative(src, f)), [], 'only the concerns route/services touch concerns');
});
