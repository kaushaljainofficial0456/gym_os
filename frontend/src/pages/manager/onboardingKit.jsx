/**
 * EXISTING-MEMBER ONBOARDING -- shared pieces: the status words and chips,
 * and the invite actions (email, WhatsApp, copy link, QR code).
 *
 * Every invite action asks the server for a NEW single-use link (older ones
 * stop working). Links are stored only as hashes, so an old link can never
 * be shown again -- "Copy link" always copies a fresh one.
 */
import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../api.js';
import { Modal, Button } from '../../components/UI.jsx';
import { Chip, errText, fmtDate } from './portal.jsx';

export const ONBOARDING = {
  IMPORTED: ['Imported', 'mute', 'In your gym, not invited yet'],
  INVITATION_SENT: ['Invitation sent', 'info', 'Invite sent, not opened yet'],
  PENDING_VERIFICATION: ['Pending verification', 'warn', 'Opened the invite, has not finished'],
  ACTIVE: ['Active on Barbell', 'good', 'Has their own Barbell account'],
  INVITATION_EXPIRED: ['Invitation expired', 'bad', 'The invite ran out -- send a new one'],
  DECLINED: ['Declined', 'mute', 'Said no thanks -- still your member'],
};
export function OnboardingChip({ status }) {
  const [label, tone] = ONBOARDING[status] || [status, 'mute'];
  return <Chip tone={tone}>{label}</Chip>;
}

const CHANNEL_LABEL = { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp', link: 'Link', qr: 'QR code' };
export const channelLabel = (c) => CHANNEL_LABEL[c] || c;

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/** Ask the server for invites and say plainly what happened. */
export async function sendInvites(memberIds, channel, purpose = 'claim') {
  return api('/manager/onboarding/invites', { method: 'POST', body: JSON.stringify({ memberIds, channel, purpose }) });
}

export function resultText(out, channel) {
  const parts = [];
  if (out.sent) parts.push(`${out.sent} emailed`);
  if (out.links && channel === 'whatsapp') parts.push(`${out.links} WhatsApp message${out.links === 1 ? '' : 's'} ready to send`);
  else if (out.links) parts.push(`${out.links} link${out.links === 1 ? '' : 's'} created`);
  if (out.notSent) parts.push(`${out.notSent} NOT emailed (${out.results.find((r) => r.result === 'not_sent')?.reason || 'email failed'})`);
  if (out.skipped) parts.push(`${out.skipped} skipped (${[...new Set(out.results.filter((r) => r.result === 'skipped').map((r) => r.reason))].join(' ')})`);
  return parts.join(' · ') || 'Nothing to send.';
}

/** The invite buttons for one member who is not on Barbell yet. */
export function InviteButtons({ member, onDone, compact = false, purpose = 'claim' }) {
  const [busy, setBusy] = useState('');
  const [qr, setQr] = useState(null);
  const [msg, setMsg] = useState(null);
  const run = async (channel) => {
    setBusy(channel); setMsg(null);
    try {
      const out = await sendInvites([member.id], channel, purpose);
      const r = out.results[0] || {};
      if (r.result === 'skipped') setMsg({ tone: 'warn', text: r.reason });
      else if (channel === 'email') setMsg(r.result === 'sent' ? { tone: 'good', text: `Invite emailed to ${member.email}.` } : { tone: 'warn', text: r.reason, link: r.link });
      else if (channel === 'whatsapp') { window.open(r.whatsappUrl, '_blank', 'noopener'); setMsg({ tone: 'good', text: 'WhatsApp opened with the invite typed. Press send there.' }); }
      else if (channel === 'qr') setQr(r.link);
      else setMsg((await copy(r.link)) ? { tone: 'good', text: 'New invite link copied. It works once, for 14 days.' } : { tone: 'warn', text: 'Copy this link:', link: r.link });
      onDone?.();
    } catch (e) { setMsg({ tone: 'bad', text: errText(e) }); } finally { setBusy(''); }
  };
  const size = compact ? 'sm' : undefined;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-1.5">
        {member.email && <Button size={size} variant="secondary" loading={busy === 'email'} onClick={() => run('email')}>{purpose === 'link' ? 'Email link request' : 'Email invite'}</Button>}
        {member.phone && <Button size={size} variant="secondary" loading={busy === 'whatsapp'} onClick={() => run('whatsapp')}>WhatsApp</Button>}
        <Button size={size} variant="ghost" loading={busy === 'link'} onClick={() => run('link')}>Copy link</Button>
        <Button size={size} variant="ghost" loading={busy === 'qr'} onClick={() => run('qr')}>QR code</Button>
      </div>
      {msg && (
        <div className="text-xs" role="status" style={{ color: msg.tone === 'bad' ? 'rgb(var(--bad-rgb))' : msg.tone === 'warn' ? 'rgb(var(--warn-rgb))' : 'var(--mute)' }}>
          {msg.text}
          {msg.link && <input className="input mt-1" readOnly value={msg.link} onFocus={(e) => e.target.select()} aria-label="Invite link" />}
        </div>
      )}
      <Modal open={!!qr} onClose={() => setQr(null)} title={`Invite for ${member.name}`} sub="The member scans this with their phone camera. It works once, for 14 days.">
        {qr && (
          <div className="grid place-items-center gap-3 py-2">
            <div style={{ background: '#fff', padding: 14, borderRadius: 14 }}><QRCodeSVG value={qr} size={220} /></div>
            <Button variant="secondary" onClick={() => copy(qr)}>Copy link instead</Button>
          </div>
        )}
      </Modal>
    </div>
  );
}

/** Invite history for one member: what was sent, when, and what happened. */
export function InviteHistory({ invites }) {
  if (!invites?.length) return <div className="t-sub text-sm">No invitations sent yet.</div>;
  return (
    <ul className="grid gap-2 text-sm">
      {invites.map((i, k) => (
        <li key={k} className="flex flex-wrap gap-x-2 items-baseline">
          <b>{channelLabel(i.channel)}{i.purpose === 'link' ? ' (link existing account)' : ''}</b>
          <span className="t-sub">{fmtDate(i.sentAt)}{i.by ? ` by ${i.by}` : ''}{i.sentTo ? ` to ${i.sentTo}` : ''}</span>
          <span>
            {i.claimedAt ? 'claimed' : i.declinedAt ? 'declined' : i.status === 'REVOKED' ? 'replaced by a newer link' : i.expired ? 'expired unused'
              : i.codeRequestedAt ? 'opened, code requested' : i.openedAt ? 'opened' : i.channel === 'email' && !i.delivered ? 'email NOT sent' : 'not opened yet'}
          </span>
        </li>
      ))}
    </ul>
  );
}
