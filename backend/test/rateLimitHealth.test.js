// ============================================================
// A-04 / SEC-05 (2026-12 system audit): the founder console's system
// health says which store rate limits are counted in, and warns while
// production runs on the per-instance memory store. Nothing is connected
// here -- configuring Upstash is the owner's step.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rateLimitStoreKind, setRateLimitStore, resetToMemoryStore } from '../src/rateLimit.js';
import { UpstashRedisStore } from '../src/upstashRateLimitStore.js';
import { rateLimitHealth, getSystemHealth, RATE_LIMIT_MEMORY_WARNING } from '../src/services/platform/systemHealth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');

test('the warning shows only while production counts limits in memory', () => {
  // The result grew more fields in the production review (configuredBy,
  // probe, storeErrors -- rateLimitStoreReadiness.test.js); these three are
  // still exactly what they were.
  const base = { envConfig: { url: null, token: null, source: null, problem: null }, errors: { count: 0, lastAt: null, lastReason: null } };
  const pick = ({ rateLimitStore, shared, warning }) => ({ rateLimitStore, shared, warning });
  assert.deepEqual(pick(rateLimitHealth({ ...base, store: 'memory', env: 'production' })),
    { rateLimitStore: 'memory', shared: false, warning: RATE_LIMIT_MEMORY_WARNING });
  assert.equal(rateLimitHealth({ ...base, store: 'memory', env: 'development' }).warning, null, 'local development is a single process');
  assert.equal(rateLimitHealth({ ...base, store: 'memory', env: 'staging' }).warning, null);
  assert.deepEqual(pick(rateLimitHealth({ ...base, store: 'upstash', env: 'production' })),
    { rateLimitStore: 'upstash', shared: true, warning: null });
});

test('rateLimitStoreKind reports the store actually in use', (t) => {
  t.after(resetToMemoryStore);
  assert.equal(rateLimitStoreKind(), 'memory');
  setRateLimitStore(new UpstashRedisStore({ url: 'https://example.upstash.io', token: 'not-a-real-token' }));
  assert.equal(rateLimitStoreKind(), 'upstash', 'no request is made: this only inspects the configured store');
  resetToMemoryStore();
  assert.equal(rateLimitStoreKind(), 'memory');
});

test('getSystemHealth includes the rate-limit store', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec(schema);
  const db = {
    async q(s, p = []) { const st = raw.prepare(s); return p.length ? st.all(...p) : st.all(); },
    async q1(s, p = []) { return (await db.q(s, p))[0] || null; },
  };
  const health = await getSystemHealth(db);
  assert.equal(health.rateLimits.rateLimitStore, 'memory');
  assert.equal(health.rateLimits.shared, false);
  assert.ok('warning' in health.rateLimits);
});
