/**
 * MEMBER PROFILE -- everything the desk needs about one member, and every
 * action on them, from GET /api/manager/members/:id. Buttons appear only
 * for what this account may do; the server checks again on every action.
 *
 * Training data stays private: the profile shows how much a member uses
 * Barbell (days trained, days logged), never what they ate or lifted.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, downloadFile } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, PageSkeleton, ErrorState, Toast, Button, Modal, Avatar } from '../../components/UI.jsx';
import { EditMemberModal, ReasonModal, SellModal, PayModal, AdjustModal } from './MemberActions.jsx';
import HealthModal, { HealthChips } from './HealthModal.jsx';
import {
  usePortal, inr, fmtDate, fmtDateTime, MemberStatus, PayStatus, Chip, Table, Notice, Forbidden,
  METHOD_LABEL, GENDER_LABEL, KIND_LABEL, actionText, errText, inviteNotice, ContactButtons, messages,
} from './portal.jsx';
import { OnboardingChip, InviteButtons, InviteHistory } from './onboardingKit.jsx';

// The same words as Members > On Barbell, for a member the gym added.
function unclaimedStatus(account) {
  if (account.declinedAt) return 'DECLINED';
  if (account.invite?.status !== 'AVAILABLE') return 'IMPORTED';
  return account.invite.expiresAt && new Date(account.invite.expiresAt) < new Date() ? 'INVITATION_EXPIRED' : 'INVITATION_SENT';
}

const LIVE = ['ACTIVE', 'UPCOMING', 'PAUSED', 'SUSPENDED', 'PENDING_PAYMENT'];

export default function MemberDetail() {
  const { id } = useParams();
  const portal = usePortal();
  const nav = useNavigate();
  const { data, loading, error, reload } = useFetch(() => api(`/manager/members/${id}`), [id]);
  const { data: planData } = useFetch(() => api('/manager/plans').catch(() => ({ plans: [] })), []);
  const invites = useFetch(() => api(`/manager/onboarding/members/${id}/invites`).catch(() => null), [id]);
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState('');
  const [notice, setNotice] = useState(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const [note, setNote] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);

  if (!portal.can('members.view')) return <Forbidden what="members" />;
  if (loading && !data) return <PageSkeleton variant="detail" />;
  if (error) {
    if (error.status === 404) return <ErrorState error={new Error('This member was not found in your gym.')} onRetry={() => nav('/manager/members')} />;
    return <ErrorState error={error} onRetry={reload} />;
  }

  const m = data.member;
  const cur = data.current;
  const plans = planData?.plans || [];
  const close = () => setDialog(null);
  const doneWith = (msg) => (out) => {
    setDialog(null);
    reload({ silent: true });
    setToast(typeof msg === 'function' ? msg(out) : msg);
  };
  const receipt = (p) => downloadFile(`/manager/payments/${p.id}/receipt`, `receipt-${p.receiptNumber || p.id}.pdf`)
    .catch((e) => setNotice({ tone: 'bad', text: errText(e) }));
  const canManage = portal.can('memberships.manage');
  const live = cur && LIVE.includes(cur.status) ? cur : null;
  const gym = portal.gym?.name || 'the gym';
  // The WhatsApp text that fits this member right now: dues first, then a
  // membership ending or ended, otherwise a welcome.
  const waText = data.outstanding > 0 ? messages.dues({ name: m.name, outstanding: data.outstanding, payLink: data.payLink }, gym)
    : cur && (cur.status === 'EXPIRED' || (cur.status === 'ACTIVE' && cur.daysLeft != null && cur.daysLeft <= 7))
      ? messages.renewal({ name: m.name, planName: cur.planName, endDate: cur.endDate, daysLeft: cur.status === 'EXPIRED' ? -1 : cur.daysLeft }, gym)
      : messages.welcome(m, gym);
  const checkIn = async () => {
    setCheckBusy(true);
    try {
      const out = await api(`/manager/members/${m.id}/checkin`, { method: 'POST' });
      const warn = out.warnings?.map((w) => w.text).join(' ');
      if (warn) setNotice({ tone: 'warn', text: `${out.already ? 'Already checked in today.' : 'Checked in.'} ${warn}` });
      else setToast(out.already ? 'Already checked in today' : 'Checked in');
    } catch (e) { setNotice({ tone: 'bad', text: errText(e) }); } finally { setCheckBusy(false); }
  };

  const addNote = async () => {
    if (!note.trim() || noteBusy) return;
    setNoteBusy(true);
    try {
      await api(`/manager/members/${m.id}/notes`, { method: 'POST', body: JSON.stringify({ body: note.trim() }) });
      setNote(''); reload({ silent: true });
    } catch (e) { setNotice({ tone: 'bad', text: errText(e) }); } finally { setNoteBusy(false); }
  };
  const resendInvite = async () => {
    setInviteBusy(true);
    try {
      const { invite } = await api(`/manager/members/${m.id}/invite`, { method: 'POST' });
      setNotice({ tone: invite?.delivered ? 'good' : 'warn', text: inviteNotice(invite, m.email) });
      reload({ silent: true });
    } catch (e) { setNotice({ tone: 'bad', text: errText(e) }); } finally { setInviteBusy(false); }
  };

  // Same rule as the member's own photo upload: PNG, JPEG or WebP, 1 MB.
  const setPhoto = async (file) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setNotice({ tone: 'bad', text: 'Use a PNG, JPEG or WebP image.' }); return; }
    if (file.size > 1024 * 1024) { setNotice({ tone: 'bad', text: 'That image is over 1 MB. Choose a smaller one.' }); return; }
    setPhotoBusy(true);
    try {
      const image = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); });
      await api(`/manager/members/${m.id}/photo`, { method: 'POST', body: JSON.stringify({ image }) });
      setToast('Photo saved'); reload({ silent: true });
    } catch (e) { setNotice({ tone: 'bad', text: errText(e) }); } finally { setPhotoBusy(false); }
  };
  const removePhoto = async () => {
    setPhotoBusy(true);
    try { await api(`/manager/members/${m.id}/photo`, { method: 'DELETE' }); setToast('Photo removed'); reload({ silent: true }); }
    catch (e) { setNotice({ tone: 'bad', text: errText(e) }); } finally { setPhotoBusy(false); }
  };

  const adjustmentsFor = (pid) => data.adjustments.filter((a) => a.paymentId === pid);

  return (
    <div className="grid gap-5">
      <Toast message={toast} onDone={() => setToast('')} />
      <PageHeader title={m.name} onBack={() => nav('/manager/members')}
        sub={<span className="inline-flex gap-2 items-center flex-wrap"><MemberStatus status={m.status} />{data.outstanding > 0 && <Chip tone="warn">Owes {inr(data.outstanding)}</Chip>}{data.health?.flagged && <button type="button" className="contents" onClick={() => setDialog({ t: 'health', mode: 'view' })} title="See their health answers"><Chip tone="bad">Health flag</Chip></button>}<span>Member since {fmtDate(m.registeredAt)}</span></span>}
        right={(
          <div className="flex gap-2 flex-wrap items-center">
            {portal.can('checkin.record') && m.active && <Button loading={checkBusy} onClick={checkIn}>Check in</Button>}
            <ContactButtons phone={m.phone} text={waText} size="md" />
            {portal.can('members.edit') && <button className="btn-secondary" onClick={() => setDialog({ t: 'edit' })}>Edit details</button>}
            {portal.can('members.deactivate') && (
              <MoreMenu items={[m.active
                ? { label: 'Deactivate member', danger: true, run: () => setDialog({ t: 'deactivate' }) }
                : { label: 'Reactivate member', run: () => setDialog({ t: 'reactivate' }) }]} />
            )}
          </div>
        )} />

      {notice && <Notice tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</Notice>}
      {!m.active && <Notice tone="warn">This member is deactivated: they can't sign in and aren't counted as active. Their history is kept.</Notice>}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
            <div className="mp-section-title mb-0">Current membership</div>
            {canManage && m.active && (
              <div className="flex gap-2 flex-wrap">
                {!live && <button className="btn-primary btn-sm" onClick={() => setDialog({ t: 'sell', kind: cur ? 'RENEWAL' : 'NEW' })}>{cur ? 'Renew' : 'Sell membership'}</button>}
                {live && <button className="btn-primary btn-sm" onClick={() => setDialog({ t: 'sell', kind: 'RENEWAL' })}>Renew</button>}
                {live && <button className="btn-secondary btn-sm" onClick={() => setDialog({ t: 'sell', kind: 'UPGRADE' })}>Upgrade</button>}
                {live && <button className="btn-secondary btn-sm" onClick={() => setDialog({ t: 'sell', kind: 'DOWNGRADE' })}>Downgrade</button>}
              </div>
            )}
          </div>
          {cur ? (
            <>
              <dl className="mp-dl">
                <dt>Plan</dt><dd><b>{cur.planName}</b> · {KIND_LABEL[cur.kind] || cur.kind}</dd>
                <dt>Dates</dt><dd>{fmtDate(cur.startDate)} – {fmtDate(cur.endDate)}{cur.daysLeft != null && cur.status === 'ACTIVE' && <span className="t-sub"> · {cur.daysLeft} day{cur.daysLeft === 1 ? '' : 's'} left</span>}</dd>
                <dt>Status</dt><dd><MemberStatus status={cur.status} /></dd>
                <dt>Payment</dt><dd><PayStatus state={cur.paymentState} /> <span className="t-sub">{cur.paid >= cur.payable ? inr(cur.payable) : `${inr(cur.paid)} of ${inr(cur.payable)} paid`}{cur.discount > 0 ? ` · ${inr(cur.discount)} discount` : ''}</span></dd>
                {cur.outstanding > 0 && (<><dt>Outstanding</dt><dd><b style={{ color: 'rgb(var(--warn-rgb))' }}>{inr(cur.outstanding)}</b></dd></>)}
              </dl>
              <div className="flex gap-2 flex-wrap mt-4">
                {portal.can('payments.record') && cur.outstanding > 0 && !['CANCELLED', 'REFUNDED'].includes(cur.status) && <button className="btn-primary btn-sm" onClick={() => setDialog({ t: 'pay', membership: cur })}>Record payment</button>}
                {canManage && !['CANCELLED', 'REFUNDED'].includes(cur.status) && <button className="btn-secondary btn-sm" onClick={() => setDialog({ t: 'extend', membership: cur })}>Extend</button>}
                {canManage && ['ACTIVE', 'UPCOMING'].includes(cur.status) && <button className="btn-secondary btn-sm" onClick={() => setDialog({ t: 'freeze', membership: cur })}>Freeze</button>}
                {canManage && cur.status === 'PAUSED' && <Button variant="secondary" size="sm" onClick={() => setDialog({ t: 'unfreeze', membership: cur })}>Unfreeze</Button>}
                {canManage && !['CANCELLED', 'REFUNDED', 'EXPIRED'].includes(cur.status) && <button className="btn-danger-quiet btn-sm" onClick={() => setDialog({ t: 'cancel', membership: cur })}>Cancel membership</button>}
              </div>
            </>
          ) : <p className="t-sub text-sm">No membership yet.</p>}
        </Card>

        <Card>
          <div className="flex items-center gap-3 mb-4">
            <Avatar name={m.name} src={m.photo || undefined} size={64} />
            {portal.can('members.edit') && m.account.hasAccount !== false && (
              <div className="flex gap-2 flex-wrap">
                <label className={`btn-secondary btn-sm cursor-pointer${photoBusy ? ' opacity-50 pointer-events-none' : ''}`}>
                  {m.photo ? 'Change photo' : 'Add photo'}
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { setPhoto(e.target.files?.[0]); e.target.value = ''; }} />
                </label>
                {m.photo && <button className="btn-ghost btn-sm" disabled={photoBusy} onClick={removePhoto}>Remove</button>}
              </div>
            )}
          </div>
          <div className="mp-section-title">Contact</div>
          <dl className="mp-dl">
            <dt>Email</dt><dd>{m.email || '—'}</dd>
            <dt>Phone</dt><dd>{m.phone || '—'}</dd>
            <dt>Gender</dt><dd>{GENDER_LABEL[m.gender] || '—'}</dd>
            {m.dateOfBirth && (<><dt>Born</dt><dd>{fmtDate(m.dateOfBirth)}</dd></>)}
            {m.address && (<><dt>Address</dt><dd>{m.address}</dd></>)}
            {m.emergencyContactName && (<><dt>Emergency</dt><dd>{m.emergencyContactName} {m.emergencyContactPhone}</dd></>)}
            {m.referralSource && (<><dt>Heard via</dt><dd>{m.referralSource}</dd></>)}
            {m.registeredBy && (<><dt>Registered by</dt><dd>{m.registeredBy}</dd></>)}
          </dl>
          {m.account.hasAccount === false ? (
          <div className="mt-4 pt-3 grid gap-2" style={{ borderTop: '1px solid var(--line)' }}>
            <div className="text-sm">Barbell account: <OnboardingChip status={unclaimedStatus(m.account)} /></div>
            <div className="t-sub text-xs">Added by the gym. They can use the gym as normal; with an account they also see their membership and workouts.</div>
            {m.active && portal.can('members.edit', 'members.create') && <InviteButtons member={{ id: m.id, name: m.name, email: m.email, phone: m.phone }} onDone={() => { reload(); invites.reload(); }} />}
            {m.active && portal.can('members.edit', 'members.create') && (
              <div><Button variant="ghost" size="sm" onClick={() => setDialog({ t: 'link' })}>Link Existing Barbell Account</Button></div>
            )}
            {invites.data?.invites?.length > 0 && <InviteHistory invites={invites.data.invites} />}
          </div>
          ) : (
          <div className="mt-4 pt-3" style={{ borderTop: '1px solid var(--line)' }}>
            <div className="text-sm mb-2">
              Barbell account: {m.account.claimed ? <Chip tone="good">Set up</Chip>
                : m.account.invite?.status === 'AVAILABLE' ? <><Chip tone="warn">Invite pending</Chip><div className="t-sub text-xs mt-1">Setup link sent {fmtDate(m.account.invite.sentAt)}, not used yet</div></>
                : <Chip>Not set up</Chip>}
            </div>
            {!m.account.claimed && m.active && portal.can('members.edit', 'members.create') && (
              <Button variant="secondary" size="sm" loading={inviteBusy} onClick={resendInvite}>{m.account.invite ? 'Resend invite' : 'Send invite'}</Button>
            )}
          </div>
          )}
          <div className="mt-4 pt-3" style={{ borderTop: '1px solid var(--line)' }}>
            <div className="text-sm mb-2 flex items-center gap-2 flex-wrap">Health & waiver: <HealthChips health={data.health} /></div>
            <div className="flex gap-2 flex-wrap">
              {data.health?.status !== 'NONE' && portal.can('health.view') && <button className="btn-secondary btn-sm" onClick={() => setDialog({ t: 'health', mode: 'view' })}>View answers</button>}
              {data.health?.status !== 'CURRENT' && portal.can('health.record') && m.active && (
                <button className="btn-secondary btn-sm" onClick={() => setDialog({ t: 'health', mode: 'sign' })}>Fill in at the desk</button>
              )}
            </div>
          </div>
        </Card>
      </div>

      <Card>
        <div className="mp-section-title">Payments</div>
        {data.payments.length ? (
          <Table head={['Date', 'Plan', { label: 'Amount', right: true }, 'Method', 'Receipt', '']}>
            {data.payments.map((p) => {
              const sub = data.memberships.find((x) => x.id === p.membershipId);
              const adj = adjustmentsFor(p.id);
              return (
                <tr key={p.id}>
                  <td className="whitespace-nowrap">{fmtDate(p.paidAt)}</td>
                  <td>{sub?.planName || '—'}</td>
                  <td className="mp-num">
                    <b>{inr(p.amount)}</b>
                    {adj.map((a) => <div key={a.id} className="t-sub" style={{ fontSize: '.72rem' }}>{a.kind === 'REFUND' ? 'Refund' : 'Correction'} {a.amount < 0 ? '−' : '+'}{inr(Math.abs(a.amount))}</div>)}
                  </td>
                  <td>{METHOD_LABEL[p.method] || p.method || '—'}{p.reference && <div className="t-sub" style={{ fontSize: '.72rem' }}>{p.reference}</div>}</td>
                  <td className="whitespace-nowrap">{p.receiptNumber || '—'}{(p.recordedBy || !p.manual) && <div className="t-sub" style={{ fontSize: '.72rem' }}>{p.manual ? `by ${p.recordedBy}` : 'Paid online · verified'}</div>}</td>
                  <td className="whitespace-nowrap text-right">
                    {portal.can('receipts.generate') && <button className="btn-ghost btn-sm" onClick={() => receipt(p)}>Receipt</button>}
                    {portal.can('payments.adjust') && p.status === 'paid' && <button className="btn-ghost btn-sm" onClick={() => setDialog({ t: 'adjust', payment: p })}>Adjust</button>}
                  </td>
                </tr>
              );
            })}
          </Table>
        ) : <p className="t-sub text-sm">No payments recorded.</p>}
      </Card>

      {(data.memberships.length > 1 || data.statusHistory.length > 1) && (
      <Card>
        <div className="mp-section-title">Membership history</div>
        {data.memberships.length > 1 ? (
          <Table head={['Plan', 'Type', 'Dates', 'Status', 'Payment', { label: 'Payable', right: true }, { label: 'Paid', right: true }]}>
            {data.memberships.map((s) => (
              <tr key={s.id}>
                <td>{s.planName}</td>
                <td>{KIND_LABEL[s.kind] || s.kind}</td>
                <td className="whitespace-nowrap">{fmtDate(s.startDate)} – {fmtDate(s.endDate)}</td>
                <td><MemberStatus status={s.status} /></td>
                <td><PayStatus state={s.paymentState} /></td>
                <td className="mp-num">{inr(s.payable)}</td>
                <td className="mp-num">
                  {inr(s.paid)}
                  {portal.can('payments.record') && s.outstanding > 0 && s.id !== cur?.id && !['CANCELLED', 'REFUNDED'].includes(s.status) && (
                    <div><button className="btn-ghost btn-sm" onClick={() => setDialog({ t: 'pay', membership: s })}>Record payment</button></div>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : <p className="t-sub text-sm">Only the current membership so far.</p>}
        {data.statusHistory.length > 0 && (
          <details className="mt-4">
            <summary className="text-sm cursor-pointer" style={{ color: 'var(--accent)' }}>Status changes ({data.statusHistory.length})</summary>
            <ul className="grid gap-1.5 mt-3 text-sm">
              {data.statusHistory.map((h, i) => (
                <li key={i}><span className="t-sub">{fmtDateTime(h.at)}</span> · {h.from ? `${h.from.toLowerCase()} → ` : ''}{String(h.to).toLowerCase()}{h.reason ? ` — ${h.reason}` : ''}{h.by ? ` (${h.by})` : ''}</li>
              ))}
            </ul>
          </details>
        )}
      </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <div className="mp-section-title">Notes</div>
          {portal.can('members.edit') && (
            <div className="flex gap-2 mb-3">
              <input className="input" placeholder="Add a note for the team" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addNote(); }} />
              <Button loading={noteBusy} disabled={!note.trim()} onClick={addNote}>Add</Button>
            </div>
          )}
          {m.registrationNotes && <p className="text-sm mb-2"><span className="t-sub">At registration:</span> {m.registrationNotes}</p>}
          {data.notes.length ? (
            <ul className="grid gap-2 text-sm">
              {data.notes.map((x) => <li key={x.id}><div>{x.body}</div><div className="t-sub" style={{ fontSize: '.72rem' }}>{x.author || 'Staff'} · {fmtDateTime(x.createdAt)}</div></li>)}
            </ul>
          ) : !m.registrationNotes && <p className="t-sub text-sm">No notes.</p>}
        </Card>
        <Card>
          <div className="mp-section-title">Activity</div>
          <dl className="mp-dl mb-3">
            {/* App usage only shows for members who actually use the app. */}
            {(data.engagement.workoutDays30 > 0 || data.engagement.lastWorkout) && <><dt>Workout days (30 days)</dt><dd>{data.engagement.workoutDays30}{data.engagement.lastWorkout && <span className="t-sub"> · last {fmtDate(data.engagement.lastWorkout)}</span>}</dd></>}
            {data.engagement.mealDays7 > 0 && <><dt>Meal-logging days (7 days)</dt><dd>{data.engagement.mealDays7}</dd></>}
            {data.attendance && (<><dt>Check-ins (recent)</dt><dd>{data.attendance.length}{data.attendance[0] && <span className="t-sub"> · last {fmtDate(data.attendance[0])}</span>}</dd></>)}
          </dl>
          {data.activity.length > 0 && (
            <ul className="grid gap-1.5 text-sm">
              {data.activity.slice(0, 12).map((a, i) => <li key={i}><b>{a.actor || 'Someone'}</b> {actionText(a.action)} {m.name} <span className="t-sub">· {fmtDateTime(a.at)}</span></li>)}
            </ul>
          )}
        </Card>
      </div>

      <Modal open={dialog?.t === 'link'} onClose={close} title="Link Existing Barbell Account"
        sub="For a member who already uses Barbell.">
        <div className="grid gap-3 text-sm">
          <p>{m.name} gets a link, signs in to their own account and confirms. You never pick the account: only its owner can accept.</p>
          <ul className="grid gap-1 t-sub">
            <li>Their account, workouts and personal details are not changed.</li>
            <li>This membership, its dates and payments move onto their account.</li>
            <li>{m.email ? `To prove it is them, a code goes to the email you have on file (${m.email}). If they no longer use that address, correct it with Edit details first.` : 'You have no email for them, so the link itself is the proof: send it only to them.'}</li>
            <li>An account that belongs to another gym must leave it first.</li>
          </ul>
          <InviteButtons purpose="link" member={{ id: m.id, name: m.name, email: m.email, phone: m.phone }} onDone={() => { reload(); invites.reload(); }} />
        </div>
      </Modal>
      {dialog?.t === 'health' && <HealthModal memberId={m.id} mode={dialog.mode} onClose={close} onSigned={doneWith('Health declaration saved')} />}
      {dialog?.t === 'edit' && <EditMemberModal member={m} onClose={close} onDone={doneWith('Details saved')} />}
      {dialog?.t === 'deactivate' && <ReasonModal title={`Deactivate ${m.name}?`} body="They won't be able to sign in. Their memberships, payments and history are kept, and you can reactivate them later." label="Deactivate" danger path={`/manager/members/${m.id}/deactivate`} onClose={close} onDone={doneWith('Member deactivated')} />}
      {dialog?.t === 'reactivate' && <ReasonModal title={`Reactivate ${m.name}?`} label="Reactivate" path={`/manager/members/${m.id}/reactivate`} onClose={close} onDone={doneWith('Member reactivated')} />}
      {dialog?.t === 'sell' && <SellModal member={m} kind={dialog.kind} plans={plans} onClose={close} onDone={doneWith((o) => (o?.receiptNumber ? `Saved · receipt ${o.receiptNumber}` : 'Membership saved'))} />}
      {dialog?.t === 'pay' && <PayModal membership={dialog.membership} onClose={close} onDone={doneWith((o) => (o?.receiptNumber ? `Payment recorded · receipt ${o.receiptNumber}` : 'Payment recorded'))} />}
      {dialog?.t === 'adjust' && <AdjustModal payment={dialog.payment} onClose={close} onDone={doneWith('Adjustment saved')} />}
      {dialog?.t === 'extend' && <ReasonModal title="Extend membership" extra="days" body={`Currently ends ${fmtDate(dialog.membership.endDate)}.`} label="Extend" path={`/manager/memberships/${dialog.membership.id}/extend`} onClose={close} onDone={doneWith((o) => `Extended to ${fmtDate(o?.endDate)}`)} />}
      {dialog?.t === 'freeze' && <ReasonModal title="Freeze membership" body="While frozen the membership is paused. When you unfreeze it, the days it was frozen are added to the end date." label="Freeze" path={`/manager/memberships/${dialog.membership.id}/freeze`} onClose={close} onDone={doneWith('Membership frozen')} />}
      {dialog?.t === 'cancel' && <ReasonModal title="Cancel this membership?" body="This can't be undone. Payments already recorded stay on record; issue a refund separately if money is going back." label="Cancel membership" danger path={`/manager/memberships/${dialog.membership.id}/cancel`} onClose={close} onDone={doneWith('Membership cancelled')} />}
      {dialog?.t === 'unfreeze' && (
        <UnfreezeConfirm membership={dialog.membership} onClose={close} onDone={doneWith((o) => (o?.daysAdded ? `Unfrozen · ${o.daysAdded} day(s) added` : 'Unfrozen'))} />
      )}
    </div>
  );
}

function UnfreezeConfirm({ membership, onClose, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true); setError('');
    try { onDone(await api(`/manager/memberships/${membership.id}/unfreeze`, { method: 'POST' })); } catch (e) { setError(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Unfreeze membership?"
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={go}>Unfreeze</Button></div>}>
      <p className="t-sub text-sm">The {membership.planName} membership becomes active again, and the days it was frozen are added to the end date.</p>
      {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
    </Modal>
  );
}

/** A "⋯" button for the rare actions, so they do not crowd the everyday ones. */
function MoreMenu({ items }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  return (
    <div className="mp-menu" ref={box}>
      <button className="btn-ghost" aria-haspopup="menu" aria-expanded={open} aria-label="More actions" onClick={() => setOpen((o) => !o)}>⋯</button>
      {open && (
        <div className="mp-menu-pop" role="menu">
          {items.map((it) => (
            <button key={it.label} role="menuitem" className={it.danger ? 'is-danger' : ''} onClick={() => { setOpen(false); it.run(); }}>{it.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
