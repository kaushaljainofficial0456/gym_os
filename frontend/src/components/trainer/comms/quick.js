/**
 * ONE-TAP ACTIONS for the simple view. Each does, through the same API the
 * expert screens use, the steps an owner used to do by hand.
 */
import { api } from '../../../api.js';
import { KIND } from './shared.jsx';
import { bestVoiceTier } from './simple.js';

const post = (path, body, method = 'POST') => api(path, { method, body: JSON.stringify(body) });

/** The call message for this reminder: the gym's own if it has one, else the ready-made words, saved. */
async function voiceMessage(kind, language) {
  const { groups } = await api('/followups/scripts');
  const mine = (groups || []).find((g) => g.channel_type === 'voice' && g.purpose === kind
    && g.variants.some((v) => v.approved_at && v.language === language));
  if (mine) return mine.group_id;
  const { starters } = await api(`/followups/starters?language=${language}`);
  const { script } = await post('/followups/scripts', { name: KIND[kind].label, purpose: kind, channel_type: 'voice', language, body: starters[kind], approve: true });
  return script.group_id;
}

/** Create a ready-made reminder (an AI call, the standard schedule) and start it. */
export async function startReminder(kind, { language = 'en', defaults, products, wallet }) {
  const script = await voiceMessage(kind, language);
  const { campaign } = await post('/followups/rules', {
    name: KIND[kind].label, kind, config: defaults?.[kind] || {}, sequence: [{ channel: 'call', after_hours: 0 }],
    language, voice_tier: bestVoiceTier(products, wallet), script_group_id: script,
  });
  await setReminder(campaign.id, true);
  return campaign;
}

export const setReminder = (id, on) => post(`/followups/rules/${id}/status`, { status: on ? 'active' : 'paused' });

/**
 * Record that members agreed, fifty at a time. Every member is several
 * writes (one per channel, plus the proof), so a whole gym in one request
 * could outlast the server's time limit and save only part of it.
 */
export async function recordAgreed(ids, { evidence, channels = ['call', 'sms', 'whatsapp'], onProgress }) {
  const total = { changed: 0, kept_member_choice: 0 };
  for (let i = 0; i < ids.length; i += 50) {
    const r = await post('/followups/members/consent', { client_ids: ids.slice(i, i + 50), channels, action: 'granted', evidence, attest: true });
    total.changed += r.changed;
    total.kept_member_choice += r.kept_member_choice;
    onProgress?.(Math.min(i + 50, ids.length));
  }
  return total;
}
