// ============================================================
// META WHATSAPP CLOUD API -- each gym sends from ITS OWN number.
//
// How a gym gets connected (docs/WHATSAPP_CLOUD.md):
//   1. The owner taps "Connect WhatsApp" in AI Communication -> Settings.
//      Meta's Embedded Signup pop-up opens; they log in with Facebook,
//      name their business, add the gym's number and type the OTP. That
//      creates the GYM'S OWN WhatsApp Business account (WABA), shared with
//      Barbell's Meta app.
//   2. The pop-up hands the browser a one-time `code` and the new WABA and
//      phone-number ids. The browser sends them to /followups/whatsapp/connect.
//   3. connectGym() swaps the code for a business token (server side, with
//      the app secret), subscribes Barbell's app to the WABA's webhooks,
//      registers the number for the Cloud API, and reads its display number
//      and verified name. The token is stored encrypted (access/secrets.js).
//
// Messages go straight to Meta (graph.facebook.com), with no BSP in
// between, so a message costs only Meta's own per-message price.
//
// ONE webhook for every gym: Meta posts every connected WABA's delivery
// statuses, member replies and template verdicts to
// /api/followups/hooks/meta/whatsapp, signed with the app secret
// (X-Hub-Signature-256). parseWebhook() turns that into provider-neutral
// events; the route applies them.
//
// Environment (config.js, metaEnv):
//   META_APP_ID, META_APP_SECRET       Barbell's Meta app (Tech Provider)
//   META_WA_CONFIG_ID                  the Embedded Signup configuration id
//   META_WEBHOOK_VERIFY_TOKEN          echoed back when Meta verifies the webhook
//   META_GRAPH_VERSION                 default v21.0
//   META_WA_SIGNUP_FEATURE             optional, e.g. whatsapp_business_app_onboarding
//                                      (keep using the WhatsApp Business app on the
//                                      same number, where Meta offers it)
// ============================================================
import crypto from 'node:crypto';
import { metaEnv } from '../config.js';
import { toMetaBody } from '../render.js';

const TIMEOUT_MS = 20_000;
const err = (msg, status = 502) => Object.assign(new Error(msg), { status, provider: 'meta' });

const graph = (path) => `https://graph.facebook.com/${metaEnv().graphVersion}/${String(path).replace(/^\/+/, '')}`;

/** Meta wants the number as digits with the country code, no "+". */
export const waDigits = (phone) => String(phone || '').replace(/\D/g, '');

async function call(method, path, token, body = null) {
  if (!token) throw err('This gym\'s WhatsApp is not connected', 503);
  const res = await fetch(graph(path), {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text().catch(() => '');
  let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch { j = {}; }
  if (!res.ok || j?.error) {
    const e = j?.error || {};
    const detail = e.error_user_msg || e.error_data?.details || e.message || text.slice(0, 200);
    const out = err(`WhatsApp said no (${res.status}${e.code ? `, code ${e.code}` : ''})${detail ? `: ${String(detail).slice(0, 200)}` : ''}`, res.status === 429 ? 429 : 502);
    out.metaCode = e.code || null;
    throw out;
  }
  return j;
}

/* ---------------- sending ---------------- */

/**
 * One approved template to one member.
 *   params        the body's {{1}}, {{2}}... in order
 *   buttonParams  the dynamic part of URL buttons, by button index ({ 3: 'p1.abc' })
 * Returns { ref } -- Meta's message id (wamid...), which its status webhooks carry.
 */
export async function sendTemplate({ token, phoneNumberId, to, templateName, language, params = [], buttonParams = {} }) {
  const components = [];
  if (params.length) components.push({ type: 'body', parameters: params.map((t) => ({ type: 'text', text: String(t) })) });
  for (const [index, value] of Object.entries(buttonParams || {})) {
    components.push({ type: 'button', sub_type: 'url', index: String(index), parameters: [{ type: 'text', text: String(value) }] });
  }
  const j = await call('POST', `${phoneNumberId}/messages`, token, {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: waDigits(to), type: 'template',
    template: { name: templateName, language: { code: language }, components },
  });
  const ref = j?.messages?.[0]?.id || null;
  if (!ref) throw err('WhatsApp accepted the message but returned no id');
  return { ref };
}

/* ---------------- templates ---------------- */

/**
 * The template components Meta wants: the body with {{n}} placeholders and
 * an example for each, quick-reply buttons, and (fee reminders) a "Pay now"
 * URL button whose last path segment is filled in per member. Pure, so the
 * exact request is unit-tested.
 */
export function templateComponents({ body, examples = {}, quickReplies = [], payButton = null }) {
  const meta = toMetaBody(body);
  const components = [{ type: 'BODY', text: meta.text, ...(meta.order.length ? { example: { body_text: [meta.order.map((k) => String(examples[k] ?? k))] } } : {}) }];
  const buttons = quickReplies.filter(Boolean).map((t) => ({ type: 'QUICK_REPLY', text: String(t).slice(0, 25) }));
  if (payButton) buttons.push({ type: 'URL', text: String(payButton.text).slice(0, 25), url: `${payButton.base}{{1}}`, example: [`${payButton.base}${payButton.example || 'p1.example'}`] });
  if (buttons.length) components.push({ type: 'BUTTONS', buttons });
  return components;
}

/** Submit a template on the gym's own WABA. Meta reviews it (minutes to a day). */
export async function createTemplate({ token, wabaId, name, language, category, body, examples, quickReplies, payButton }) {
  const j = await call('POST', `${wabaId}/message_templates`, token, {
    name, language, category, components: templateComponents({ body, examples, quickReplies, payButton }),
  });
  const status = String(j?.status || 'PENDING').toLowerCase();
  return { status: ['approved', 'rejected', 'pending'].includes(status) ? status : 'pending', providerId: j?.id || null };
}

/** Meta's verdict on a submitted template. */
export async function templateStatus({ token, wabaId, name, language = null }) {
  const j = await call('GET', `${wabaId}/message_templates?name=${encodeURIComponent(name)}&fields=name,status,language,rejected_reason`, token);
  const rows = Array.isArray(j?.data) ? j.data : [];
  const t = rows.find((r) => r.name === name && (!language || r.language === language)) || rows[0] || {};
  return { status: normalizeTemplateStatus(t.status), reason: t.rejected_reason && t.rejected_reason !== 'NONE' ? String(t.rejected_reason) : null };
}

export function normalizeTemplateStatus(raw) {
  const s = String(raw || '').toLowerCase();
  if (['approved', 'rejected', 'pending', 'paused', 'disabled'].includes(s)) return s;
  if (s === 'in_appeal' || s === 'pending_deletion') return 'pending';
  if (s === 'flagged') return 'paused';
  return 'pending';
}

/* ---------------- connecting a gym (Embedded Signup) ---------------- */

const pin6 = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

/**
 * Finish Embedded Signup for one gym. Returns what to store:
 * { token, pin, wabaId, phoneNumberId, displayPhone, verifiedName }.
 * `coexistence`: the number stays on the WhatsApp Business app too, so it is
 * already registered and must not be registered again.
 */
export async function connectGym({ code, wabaId, phoneNumberId, coexistence = false }) {
  const m = metaEnv();
  if (!m.appId || !m.appSecret) throw err('WhatsApp sign-up is not set up on this server yet', 503);
  if (!code || !wabaId || !phoneNumberId) throw err('WhatsApp did not finish the sign-up. Please try again.', 422);
  // 1. The one-time code -> a business token for this gym's WABA.
  const url = `${graph('oauth/access_token')}?client_id=${encodeURIComponent(m.appId)}&client_secret=${encodeURIComponent(m.appSecret)}&code=${encodeURIComponent(code)}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok || !tok?.access_token) throw err(`WhatsApp sign-up could not be completed${tok?.error?.message ? `: ${String(tok.error.message).slice(0, 160)}` : ''}`, 502);
  const token = tok.access_token;
  // 2. Barbell's app gets this WABA's webhooks (statuses, replies, template verdicts).
  await call('POST', `${wabaId}/subscribed_apps`, token, {});
  // 3. Turn the number on for the Cloud API (with a two-step PIN we keep).
  const pin = pin6();
  if (!coexistence) await call('POST', `${phoneNumberId}/register`, token, { messaging_product: 'whatsapp', pin });
  // 4. What members will see.
  const info = await call('GET', `${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, token);
  return {
    token, pin: coexistence ? null : pin, wabaId: String(wabaId), phoneNumberId: String(phoneNumberId),
    displayPhone: info?.display_phone_number || null, verifiedName: info?.verified_name || null,
  };
}

/* ---------------- the webhook ---------------- */

/** X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(app secret, raw body). */
export function verifySignature(rawBody, header, secret = metaEnv().appSecret) {
  if (!secret || !header) return false;
  const want = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(want);
  const b = Buffer.from(String(header));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const STATUS = { sent: 'sent', delivered: 'delivered', read: 'read', failed: 'failed' };

/**
 * Meta's webhook body -> {
 *   statuses:  [{ ref, status, error }]
 *   replies:   [{ from, to, text, wabaId }]       (quick-reply taps and typed text)
 *   templates: [{ wabaId, name, language, status, reason }]
 * }. Never throws; anything unknown is ignored.
 */
export function parseWebhook(body) {
  const out = { statuses: [], replies: [], templates: [] };
  const b = body && typeof body === 'object' ? body : {};
  const arr = (v) => (Array.isArray(v) ? v : []);
  for (const entry of arr(b.entry)) {
    const wabaId = entry?.id ? String(entry.id) : null;
    for (const ch of arr(entry?.changes)) {
      const v = ch?.value || {};
      if (ch?.field === 'message_template_status_update') {
        if (v.message_template_name) {
          out.templates.push({
            wabaId, name: String(v.message_template_name), language: v.message_template_language || null,
            status: normalizeTemplateStatus(v.event), reason: v.reason && v.reason !== 'NONE' ? String(v.reason).slice(0, 200) : null,
          });
        }
        continue;
      }
      if (ch?.field && ch.field !== 'messages') continue;
      const to = v?.metadata?.display_phone_number ? `+${waDigits(v.metadata.display_phone_number)}` : null;
      for (const s of arr(v.statuses)) {
        const status = STATUS[String(s?.status || '').toLowerCase()];
        if (s?.id && status) out.statuses.push({ ref: String(s.id).slice(0, 200), status, error: s?.errors?.[0]?.title || s?.errors?.[0]?.message || null });
      }
      for (const m of arr(v.messages)) {
        const text = m?.button?.text || m?.interactive?.button_reply?.title || m?.text?.body || null;
        if (m?.from && typeof text === 'string' && text.trim()) out.replies.push({ from: `+${waDigits(m.from)}`, to, text: text.slice(0, 200), wabaId });
      }
    }
  }
  return out;
}

/* ---------------- a provider-neutral adapter bound to one gym ---------------- */

/** The WHATSAPP interface (providers/index.js) for one connected gym. */
export function boundTo({ token, wabaId, phoneNumberId, displayPhone }) {
  return {
    id: 'meta',
    from: displayPhone || null,
    sendTemplate: ({ to, templateName, language, params, buttonParams }) => sendTemplate({ token, phoneNumberId, to, templateName, language, params, buttonParams }),
    createTemplate: (t) => createTemplate({ token, wabaId, ...t }),
    templateStatus: ({ name, language }) => templateStatus({ token, wabaId, name, language }),
  };
}
