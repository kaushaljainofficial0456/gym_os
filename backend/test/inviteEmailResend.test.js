// Invite email through the real Resend code path, with the network call
// stubbed: what the owner is told on success and on a provider failure,
// and that neither the API key nor the provider's error body reaches the
// response or the log. (A real delivery needs a real key: see
// docs/RELEASE_RUNBOOK_MANAGER_PORTAL.md.)
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.EMAIL_PROVIDER = 'resend';
process.env.RESEND_API_KEY = 're_test_SECRET_never_printed';
process.env.EMAIL_FROM = 'Barbell <hello@barbell.co.in>';
const { sendInviteEmail } = await import('../src/services/manager/invites.js');

function stubFetch(t, status, body) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response(body, { status }); };
  t.after(() => { globalThis.fetch = real; });
  return calls;
}
function captureErrors(t) {
  const lines = [];
  const real = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  t.after(() => { console.error = real; });
  return lines;
}
const args = { to: 'new.manager@example.com', name: 'Asha <b>', gymName: 'Iron Den', kind: 'MANAGER', payload: 'inv_1.secretpart' };

test('a provider that accepts the message is reported as delivered', async (t) => {
  const calls = stubFetch(t, 200, JSON.stringify({ id: 'email_123' }));
  const out = await sendInviteEmail(args);
  assert.deepEqual({ delivered: out.delivered, provider: out.provider, error: out.error }, { delivered: true, provider: 'resend', error: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.from, 'Barbell <hello@barbell.co.in>');
  assert.deepEqual([sent.to].flat(), ['new.manager@example.com']);
  assert.match(sent.html, /Asha &lt;b&gt;/, 'names are escaped in the HTML');
  assert.match(sent.text, /account\/setup\?token=inv_1\.secretpart/);
});

test('a provider failure is reported as not delivered, with no provider detail or key in the response or log', async (t) => {
  stubFetch(t, 403, JSON.stringify({ message: 'The barbell.co.in domain is not verified', name: 'validation_error' }));
  const logged = captureErrors(t);
  const out = await sendInviteEmail(args);
  assert.equal(out.delivered, false);
  assert.match(out.error, /could not be sent/);
  assert.doesNotMatch(JSON.stringify(out), /not verified|re_test_SECRET/);
  assert.ok(logged.some((l) => /setup link email failed \(resend\)/.test(l)), 'the server log says why');
  assert.ok(logged.every((l) => !/re_test_SECRET|secretpart/.test(l)), 'never the key or the link');
});

test('a network error is not delivered either', async (t) => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('getaddrinfo ENOTFOUND api.resend.com'); };
  t.after(() => { globalThis.fetch = real; });
  captureErrors(t);
  const out = await sendInviteEmail(args);
  assert.equal(out.delivered, false);
  assert.doesNotMatch(out.error, /ENOTFOUND/);
});
