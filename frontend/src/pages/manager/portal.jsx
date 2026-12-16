/**
 * MANAGER PORTAL -- shared pieces.
 *
 * The portal session (who is signed in, which gym, what they may do) is
 * read from GET /api/manager/session. The server decides every permission
 * on every request; `can()` here only hides controls a person cannot use,
 * so they never meet a button that is bound to fail.
 */
import { createContext, useContext, useMemo, useRef } from 'react';

export const PortalCtx = createContext(null);
export const usePortal = () => useContext(PortalCtx);

export function makePortal(session, reload) {
  const perms = new Set(session?.permissions || []);
  return {
    ...session,
    reload,
    isOwner: session?.role === 'GYM_OWNER',
    can: (...keys) => keys.some((k) => perms.has(k)),
  };
}

/* ── formatting ── */
export const inr = (v) => '₹' + Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-12-05" -> "5 Dec 2026". Dates are money here, so always with the year. */
export function fmtDate(v) {
  // A full timestamp ("2026-12-05T19:10:00Z") is shown on the local day it
  // happened -- 00:40 IST on the 6th is the 6th, not the UTC 5th. A plain
  // day key ("2026-12-05") is already a gym day and is used as-is.
  if (typeof v === 'string' && v.length > 10 && v.includes('T')) {
    const t = new Date(v);
    if (!Number.isNaN(t.getTime())) return `${t.getDate()} ${MONTHS[t.getMonth()]} ${t.getFullYear()}`;
  }
  const s = String(v || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '—';
  const [y, m, d] = s.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
export function fmtDateTime(v) {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return fmtDate(v);
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export const METHOD_LABEL = { cash: 'Cash', upi: 'UPI', bank_transfer: 'Bank transfer', card: 'Card', other: 'Other' };
export const METHOD_OPTIONS = Object.entries(METHOD_LABEL);
export const GENDER_LABEL = { male: 'Male', female: 'Female', other: 'Other', prefer_not_to_say: 'Prefer not to say' };
export const UNIT_LABEL = { day: 'day', week: 'week', month: 'month', year: 'year' };
export const KIND_LABEL = { NEW: 'New', RENEWAL: 'Renewal', UPGRADE: 'Upgrade', DOWNGRADE: 'Downgrade' };

/* ── status chips ── */
const TONES = {
  good: { color: 'rgb(var(--good-rgb))', background: 'rgb(var(--good-rgb) / .12)' },
  warn: { color: 'rgb(var(--warn-rgb))', background: 'rgb(var(--warn-rgb) / .14)' },
  bad: { color: 'rgb(var(--bad-rgb))', background: 'rgb(var(--bad-rgb) / .12)' },
  info: { color: 'var(--accent)', background: 'var(--accent-soft)' },
  mute: { color: 'var(--mute)', background: 'rgb(var(--tint-rgb) / .06)' },
};
const MEMBER_STATUS = {
  ACTIVE: ['Active', 'good'], EXPIRING: ['Expiring soon', 'warn'], EXPIRED: ['Expired', 'bad'],
  PENDING_PAYMENT: ['Awaiting payment', 'warn'], UPCOMING: ['Starts later', 'info'], PAUSED: ['Frozen', 'info'],
  SUSPENDED: ['Suspended', 'warn'], CANCELLED: ['Cancelled', 'mute'], REFUNDED: ['Refunded', 'mute'],
  NO_MEMBERSHIP: ['No membership', 'mute'], DEACTIVATED: ['Deactivated', 'mute'], REFUND_PENDING: ['Refund pending', 'warn'],
  TRANSFERRED: ['Transferred', 'mute'],
};
const PAY_STATUS = { PAID: ['Paid', 'good'], PARTIAL: ['Partially paid', 'warn'], UNPAID: ['Unpaid', 'bad'] };

export function Chip({ tone = 'mute', children }) {
  return (
    <span className="mp-chip" style={TONES[tone]}>{children}</span>
  );
}
export function MemberStatus({ status }) {
  const [label, tone] = MEMBER_STATUS[status] || [String(status || '—').replace(/_/g, ' ').toLowerCase(), 'mute'];
  return <Chip tone={tone}>{label}</Chip>;
}
export function PayStatus({ state }) {
  if (!state) return <span className="t-sub">—</span>;
  const [label, tone] = PAY_STATUS[state] || [state, 'mute'];
  return <Chip tone={tone}>{label}</Chip>;
}

/* ── forms ── */
export function Field({ label, hint, error, children, optional }) {
  return (
    <label className="field">
      <span className="field-label">{label}{optional && <span style={{ color: 'var(--faint)', fontWeight: 500 }}> · optional</span>}</span>
      {children}
      {error ? <div className="field-error">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
    </label>
  );
}

/** A request id that stays the same for every retry of ONE submission
 *  (double-click, network retry), and changes once that submission
 *  succeeded. The server refuses a second payment with the same id. */
export function useRequestId() {
  const ref = useRef(null);
  return useMemo(() => ({
    get: () => { if (!ref.current) ref.current = newRequestId(); return ref.current; },
    reset: () => { ref.current = null; },
  }), []);
}
export function newRequestId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Plain message for an API error. */
export const errText = (e) => e?.data?.error || e?.message || 'Something went wrong. Please try again.';

/** What happened to an invite email, said truthfully. */
export function inviteNotice(invite, who = 'the member') {
  if (!invite || !invite.attempted) return null;
  if (invite.delivered) return `Account setup link emailed to ${who}.`;
  if (invite.provider === 'mock') return 'Email is not configured on this server, so the account setup link was NOT sent. Configure an email provider, then use "Resend invite".';
  return `The account setup email could not be sent${invite.error ? ` (${invite.error})` : ''}. Use "Resend invite" to try again.`;
}

/** Simple table shell, horizontally scrollable on a phone. */
export function Table({ head, children, empty, list = false }) {
  return (
    <div className="mp-table-wrap">
      {/* list: on a phone the rows become two-line list rows (ls-table). */}
      <table className={`mp-table${list ? ' ls-table' : ''}`}>
        <thead><tr>{head.map((h, i) => <th key={i} style={h.right ? { textAlign: 'right' } : undefined}>{h.label ?? h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
      {empty}
    </div>
  );
}

export function Pager({ page, pages, total, onPage, noun = 'results' }) {
  if (!total) return null;
  return (
    <div className="flex items-center justify-between gap-3 mt-3 flex-wrap">
      <span className="t-sub" style={{ fontSize: '.8125rem' }}>{total.toLocaleString('en-IN')} {noun} · page {page} of {pages}</span>
      <div className="flex gap-2">
        <button className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <button className="btn-secondary btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}

/** A dismissible notice inside a page. */
export function Notice({ tone = 'info', children, onClose }) {
  return (
    <div className="flex items-start gap-3 rounded-xl px-4 py-3" role={tone === 'bad' ? 'alert' : 'status'}
      style={{ ...TONES[tone], color: 'var(--ink)', border: `1px solid ${TONES[tone].color}` }}>
      <div className="flex-1 text-sm">{children}</div>
      {onClose && <button className="btn-ghost btn-sm -my-1" onClick={onClose} aria-label="Dismiss">Dismiss</button>}
    </div>
  );
}

export function Forbidden({ what = 'this section' }) {
  return (
    <div className="empty-state">
      <div className="empty-state-title">You don't have access to {what}</div>
      <div className="empty-state-body">Your gym owner decides what your account can do. Ask them if you need this.</div>
    </div>
  );
}

/* ── audit actions, in words ── */
const ACTION_LABEL = {
  'member.registered': 'registered', 'member.updated': 'updated the details of', 'member.deactivated': 'deactivated',
  'member.reactivated': 'reactivated', 'member.checked_in': 'checked in', 'lead.created': 'added an enquiry', 'lead.updated': 'updated an enquiry', 'lead.contacted': 'contacted an enquiry', 'lead.trial': 'booked a trial for an enquiry', 'lead.lost': 'closed an enquiry as lost', 'lead.new': 'reopened an enquiry', 'member.photo_updated': 'updated the photo of', 'member.photo_removed': 'removed the photo of', 'member.invite_sent': 'sent an account invite to', 'member.health_declared': 'took the health declaration of', 'account.claimed': 'set up the account of',
  'membership.new': 'sold a new membership to', 'membership.renewal': 'renewed the membership of',
  'membership.upgrade': 'upgraded the plan of', 'membership.downgrade': 'downgraded the plan of',
  'membership.extended': 'extended the membership of', 'membership.frozen': 'froze the membership of',
  'membership.unfrozen': 'unfroze the membership of', 'membership.cancelled': 'cancelled the membership of',
  'payment.recorded': 'recorded a payment from', 'payment.refunded': 'refunded', 'payment.corrected': 'corrected a payment of',
  'receipt.downloaded': 'downloaded a receipt for',
  'plan.created': 'created a plan', 'plan.updated': 'edited a plan', 'plan.archived': 'archived a plan', 'plan.unarchived': 'restored a plan',
  'manager.created': 'added a manager', 'manager.permissions_changed': "changed a manager's permissions",
  'manager.deactivated': 'deactivated a manager', 'manager.reactivated': 'reactivated a manager', 'manager.invite_sent': 'sent a manager invite',
  'settings.updated': 'changed portal settings',
  // Gym operations (docs/GYM_OPERATIONS.md). Member and plan entries are
  // followed by the name ("admitted by QR code Rhea"); the rest stand alone.
  'checkin.qr_admitted': 'admitted by QR code', 'checkin.qr_override': 'admitted by QR code, overriding a failed check for',
  'checkin.qr_denied': 'refused entry by QR code to', 'checkin.self_enabled': 'turned member self check-in on',
  'checkin.self_disabled': 'turned member self check-in off', 'checkin.display_created': 'set up an entrance screen',
  'checkin.display_revoked': 'switched off an entrance screen',
  'document.created': 'created a document', 'document.updated': 'edited a document', 'document.archived': 'archived a document',
  'document.restored': 'restored a document', 'document.version_drafted': 'drafted a new document version',
  'document.draft_deleted': 'deleted a document draft', 'document.version_published': 'published a document version',
  'document.assigned': 'asked members to sign a document', 'document.unassigned': 'stopped asking a member to sign a document',
  'document.renewal_requested': 'asked for a document to be signed again', 'document.signed': 'recorded a document signature',
  'document.signature_revoked': 'revoked a document signature',
  'class_type.created': 'created a class type', 'class_type.updated': 'edited a class type', 'class_type.archived': 'archived a class type',
  'class_type.restored': 'restored a class type', 'class_schedule.created': 'added a weekly class',
  'class_schedule.updated': 'changed a weekly class', 'class_schedule.ended': 'ended a weekly class',
  'class_session.created': 'added a class', 'class_session.updated': 'changed a class', 'class_session.cancelled': 'cancelled a class',
  'class.booking.created': 'booked a class place', 'class.booking.cancelled': 'cancelled a class booking',
  'class.attendance.marked': 'marked class attendance',
  'branch.create': 'added a branch', 'branch.update': 'edited a branch', 'branch.deactivate': 'closed a branch',
  'branch.reactivate': 'reopened a branch', 'member.home_branch': "changed a member's home branch",
  'member.home_branch.bulk': 'moved members to a home branch', 'member.home_branch.requested': 'asked to change home branch',
  'member.home_branch.request_cancelled': 'withdrew a home branch request', 'member.home_branch.transfer_approved': 'approved a home branch change',
  'member.home_branch.transfer_rejected': 'declined a home branch change',
  'plan.branch_access': 'changed the branches of', 'plan.branch_access.applied': 'applied new branch rules to memberships on',
  'staff.branch_scope': "changed a manager's branches",
};
export const actionText = (a) => ACTION_LABEL[a] || String(a || '').replace(/[._]/g, ' ');

/* ── date arithmetic for previews (the server's rule, mirrored: the last
      day is inclusive, months are calendar months, the 31st clamps) ── */
const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const toKey = (t) => new Date(t).toISOString().slice(0, 10);
export const addDays = (k, n) => toKey(parseKey(k) + n * 86_400_000);
function addMonths(k, n) {
  const [y, m, d] = k.split('-').map(Number);
  const idx = (m - 1) + n;
  const ny = y + Math.floor(idx / 12);
  const nm = ((idx % 12) + 12) % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return toKey(Date.UTC(ny, nm, Math.min(d, last)));
}
export function previewEndDate(start, count, unit) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start || '') || !count) return null;
  const after = unit === 'day' ? addDays(start, count) : unit === 'week' ? addDays(start, count * 7)
    : unit === 'month' ? addMonths(start, count) : unit === 'year' ? addMonths(start, count * 12) : null;
  return after ? addDays(after, -1) : null;
}
/** Rupees to paise and back, so a preview never shows 0.1 + 0.2 money. */
export const paise = (v) => Math.round(Number(v || 0) * 100);
export const rupees = (p) => p / 100;

/* ── reaching a member: a person presses send ──
   These are links: tel: opens the phone's dialler, wa.me opens WhatsApp
   with a message already typed. Nothing is sent until a person sends it,
   from their own phone or WhatsApp -- which keeps consent and the
   relationship with the gym's staff, not with a bulk sender. */
export function phoneDigits(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10) return `91${d}`;          // an Indian mobile without its country code
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`;
  return d;
}
export const telLink = (phone) => (phone ? `tel:${String(phone).replace(/[^\d+]/g, '')}` : null);
export const waLink = (phone, text) => {
  const d = phoneDigits(phone);
  return d.length >= 10 ? `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ''}` : null;
};

/** WhatsApp message templates for the desk. */
export const messages = {
  renewal: (m, gym) => `Hi ${firstName(m.name)}, your ${m.planName || 'membership'} at ${gym} ${m.daysLeft != null && m.daysLeft >= 0 ? `ends on ${fmtDate(m.endDate)}` : `ended on ${fmtDate(m.endDate)}`}. Reply here or drop by the desk to renew. See you soon!`,
  dues: (m, gym) => `Hi ${firstName(m.name)}, a gentle reminder from ${gym}: ₹${Number(m.outstanding || 0).toLocaleString('en-IN')} is pending on your membership. You can pay at the desk by cash, UPI or card. Thank you!`,
  birthday: (m, gym) => `Happy birthday, ${firstName(m.name)}! 🎉 Wishing you a strong year ahead from all of us at ${gym}.`,
  lead: (l, gym) => `Hi ${firstName(l.name)}, thanks for your interest in ${gym}! Would you like to come in for a free trial session this week?`,
  welcome: (m, gym) => `Hi ${firstName(m.name)}, welcome to ${gym}! Your membership is set up. See you at the gym!`,
};
export const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';

/** Call + WhatsApp buttons for one person. */
export function ContactButtons({ phone, text, size = 'sm' }) {
  const tel = telLink(phone);
  const wa = waLink(phone, text);
  if (!tel && !wa) return null;
  const cls = size === 'sm' ? 'btn-secondary btn-sm' : 'btn-secondary';
  return (
    <span className="inline-flex gap-1.5">
      {tel && <a className={cls} href={tel} aria-label="Call">Call</a>}
      {wa && <a className={cls} href={wa} target="_blank" rel="noopener noreferrer" aria-label="Message on WhatsApp" style={{ color: '#25D366' }}>WhatsApp</a>}
    </span>
  );
}

export const LEAD_SOURCE_LABEL = { walk_in: 'Walk-in', phone: 'Phone call', instagram: 'Instagram', facebook: 'Facebook', google: 'Google', website: 'Website', referral: 'Referral', other: 'Other' };
export const LEAD_STATUS = { NEW: ['New', 'info'], CONTACTED: ['Contacted', 'warn'], TRIAL: ['Trial', 'info'], CONVERTED: ['Joined', 'good'], LOST: ['Lost', 'mute'] };
export function LeadStatus({ status }) {
  const [label, tone] = LEAD_STATUS[status] || [status, 'mute'];
  return <Chip tone={tone}>{label}</Chip>;
}
