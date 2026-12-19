// ============================================================
// TALKING TO BARBELL -- the only way this service reaches the app.
//
//   session  POST /api/followups/hooks/agent/voice/session  (signed)
//   tools    POST /api/followups/hooks/tools/:tool          (tool key + job token)
//   result   POST /api/followups/hooks/agent/voice          (signed)
// Signed = X-Followup-Signature: hex HMAC-SHA256 of the exact body with
// FOLLOWUP_VOICE_TOKEN. Retries are safe: the backend is idempotent per call
// (a booking from the same call moves its own booking; a result is applied
// once).
// ============================================================
import crypto from 'node:crypto';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeBarbell({ baseUrl, token, timeoutMs = 6000, fetchImpl = (...a) => fetch(...a) }) {
  const sign = (raw) => crypto.createHmac('sha256', token).update(raw).digest('hex');

  async function post(path, body, { headers = {}, signed = false, tries = 2 } = {}) {
    const raw = JSON.stringify(body);
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        const res = await fetchImpl(`${baseUrl}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(signed ? { 'X-Followup-Signature': sign(raw) } : {}), ...headers },
          body: raw, signal: AbortSignal.timeout(timeoutMs),
        });
        const json = await res.json().catch(() => ({}));
        if (res.status >= 500) throw Object.assign(new Error(`Barbell ${res.status}`), { status: res.status });
        return { status: res.status, json };
      } catch (e) {
        last = e;
        if (i < tries - 1) await sleep(250 * (i + 1));
      }
    }
    throw last;
  }

  return {
    /** The call's prompt, greeting, voice and tools; { error } when Barbell refuses. */
    async session(followupJob) {
      const r = await post('/api/followups/hooks/agent/voice/session', { followup_job: followupJob }, { signed: true });
      return r.status === 200 ? r.json : { error: r.json?.error || `refused (${r.status})` };
    },
    /** Run one agent tool; the backend decides (consent, limits, opt-outs). */
    async tool(name, args, { toolKey, followupJob }) {
      const r = await post(`/api/followups/hooks/tools/${encodeURIComponent(name)}`, { ...args, followup_job: followupJob }, { headers: { 'X-Barbell-Tool-Key': toolKey } });
      return r.json && typeof r.json === 'object' ? r.json : { status: 'error' };
    },
    /** The call's result (transcript, analysis, what it used). */
    async result(body) {
      const r = await post('/api/followups/hooks/agent/voice', body, { signed: true, tries: 3 });
      return r.status === 200;
    },
  };
}
