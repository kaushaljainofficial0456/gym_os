/**
 * HEALTH DECLARATION at the desk (docs/GYM_OPERATIONS.md §14).
 *
 * Two modes, each behind its own permission (the server enforces both):
 *  - "view" (health.view): the newest declaration -- which answers were
 *    yes, the member's own words, what they confirmed -- and the history.
 *    Reads GET /api/manager/members/:id/health.
 *  - "sign" (health.record): the member fills it in on the gym's device, in
 *    person. Staff confirm the member is here and hand the device over; they
 *    never answer for them. Reads only the blank form and the member's
 *    status (GET .../health/form), so a recorder without health.view never
 *    sees answers. Saving sends memberPresent: true.
 *
 * After a desk declaration, if the gym links a waiver and the member has not
 * signed it, staff can go straight on to signing it at the desk (a gym
 * document, DeskSignModal.jsx) -- the same "Before you train" pair the
 * member app asks for.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Modal, Spinner, ErrorState, Button } from '../../components/UI.jsx';
import HealthDeclarationForm from '../../components/HealthDeclarationForm.jsx';
import DeskSignModal from '../../components/documents/DeskSignModal.jsx';
import { usePortal, fmtDate, fmtDateTime, Chip, errText } from './portal.jsx';

export const HEALTH_STATUS = {
  CURRENT: ['good', 'Health form current'],
  DUE: ['warn', 'Health form due'],
  NONE: ['mute', 'No health form'],
};

/** The form's status, and the health flag only when the server sent it
 *  (it does so only for staff with health.view). */
export function HealthChips({ health }) {
  const [tone, label] = HEALTH_STATUS[health?.status] || HEALTH_STATUS.NONE;
  return (
    <span className="inline-flex gap-2 flex-wrap">
      <Chip tone={tone}>{label}</Chip>
      {health?.status !== 'NONE' && health?.flagged === true && <Chip tone="bad">Health flag</Chip>}
    </span>
  );
}

/** onSaved(message) is called after each save; the modal stays open until onClose. */
export default function HealthModal({ memberId, mode = 'view', onClose, onSaved }) {
  if (mode === 'sign') return <DeskDeclaration memberId={memberId} onClose={onClose} onSaved={onSaved} />;
  return <ViewDeclaration memberId={memberId} onClose={onClose} />;
}

/* ─────────────── health.view ─────────────── */

function ViewDeclaration({ memberId, onClose }) {
  const { data, error, reload } = useFetch(() => api(`/manager/members/${memberId}/health`), [memberId]);
  const cur = data?.current;
  return (
    <Modal open wide onClose={onClose} title={`Health declaration · ${data?.member.name || ''}`}>
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Spinner /> : cur.status === 'NONE' ? (
        <p className="t-sub">{data.member.name} hasn't filled in the health declaration yet.</p>
      ) : (
        <div className="grid gap-5">
          <div className="grid gap-1">
            <HealthChips health={cur} />
            <div className="t-sub text-sm mt-1">
              Signed &ldquo;{cur.signedName}&rdquo; on {fmtDateTime(cur.signedAt)}
              {cur.source === 'DESK' ? ` at the desk${cur.recordedBy ? ` with ${cur.recordedBy}` : ''}` : ' in the Barbell app'}.
              {cur.status === 'CURRENT' ? ` Valid until ${fmtDate(cur.expiresAt)}.` : ' Ask them to fill it in again.'}
            </div>
          </div>

          <div>
            <div className="mp-section-title">Answers</div>
            <ul className="grid gap-2" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {cur.answers.map((a) => (
                <li key={a.id} className="flex gap-3 items-start text-sm">
                  <b style={{ minWidth: 30, color: a.yes ? 'rgb(var(--bad-rgb))' : 'var(--mute)' }}>{a.yes ? 'Yes' : 'No'}</b>
                  <span style={{ color: a.yes ? 'var(--ink)' : 'var(--mute)' }}>{a.text}</span>
                </li>
              ))}
            </ul>
            {cur.details && (
              <div className="mt-3 text-sm" style={{ padding: 12, borderRadius: 10, background: 'rgb(var(--bad-rgb) / .08)' }}>
                <b>In their words:</b> {cur.details}
              </div>
            )}
          </div>

          {cur.legacy ? (
            <details>
              <summary className="cursor-pointer text-sm font-semibold">Earlier combined form they signed ({cur.formVersion})</summary>
              <div className="t-sub text-sm mt-2" style={{ whiteSpace: 'pre-line', lineHeight: 1.55 }}>{cur.legacyWaiverText}</div>
              <div className="t-sub text-xs mt-2">Kept as it was signed. The gym&apos;s waiver is now a document on the Documents screen.</div>
            </details>
          ) : cur.attestationText && (
            <details>
              <summary className="cursor-pointer text-sm font-semibold">What they confirmed</summary>
              <div className="t-sub text-sm mt-2" style={{ whiteSpace: 'pre-line', lineHeight: 1.55 }}>{cur.attestationText}</div>
            </details>
          )}

          {data.history.length > 1 && (
            <div className="t-sub text-xs">Filled in {data.history.length} times; this is the newest.</div>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ─────────────── health.record ─────────────── */

function DeskDeclaration({ memberId, onClose, onSaved }) {
  const portal = usePortal();
  const { data, error, reload } = useFetch(() => api(`/manager/members/${memberId}/health/form`), [memberId]);
  const [present, setPresent] = useState(false);
  const [handedOver, setHandedOver] = useState(false);
  const [saved, setSaved] = useState(false);
  const [waiver, setWaiver] = useState(null);     // the linked waiver, when it still needs signing
  const [deskSign, setDeskSign] = useState(false);
  const linked = portal.settings?.healthWaiver || null;

  const submit = async (body) => {
    try {
      await api(`/manager/members/${memberId}/health`, { method: 'POST', body: JSON.stringify({ ...body, memberPresent: true }) });
    } catch (e) { throw new Error(errText(e)); }
    setSaved(true);
    onSaved?.('Health declaration saved');
    // Offer the waiver next, only to staff who may take signatures at the desk.
    if (linked && portal.can('members.edit')) {
      try {
        const d = await api(`/documents/clients/${memberId}/${linked.id}/sign-in-person`);
        if (d.status !== 'SIGNED') setWaiver({ id: linked.id, title: d.document.title });
      } catch { /* not this member's to sign: nothing to offer */ }
    }
  };

  if (deskSign && waiver) {
    return (
      <DeskSignModal clientId={memberId} documentId={waiver.id} memberName={data?.member.name}
        onClose={onClose} onSigned={() => { onSaved?.('Waiver signed at the desk'); onClose(); }} />
    );
  }

  const name = data?.member.name || 'the member';
  let body;
  if (error) body = <ErrorState error={error} onRetry={reload} />;
  else if (!data) body = <Spinner />;
  else if (saved) {
    body = (
      <div className="grid gap-4">
        <p className="text-sm">Thank you. {name}&apos;s health declaration is saved.</p>
        {waiver && <p className="text-sm">They haven&apos;t signed &ldquo;{waiver.title}&rdquo; yet. They can sign it now on this device.</p>}
        <div className="flex gap-2 flex-wrap">
          {waiver && <Button onClick={() => setDeskSign(true)}>Next: sign {waiver.title}</Button>}
          <Button variant={waiver ? 'ghost' : 'primary'} onClick={onClose}>{waiver ? 'Not now' : 'Done'}</Button>
        </div>
      </div>
    );
  } else if (!handedOver) {
    body = (
      <div className="grid gap-4">
        <p className="text-sm">
          {name} answers the health questions on this device and signs with their own name. Staff must not answer for them.
          {data.current.status === 'CURRENT' ? ' Their current form is still valid; this adds a new one.' : ''}
        </p>
        <label className="flex items-start gap-3 text-sm" style={{ cursor: 'pointer' }}>
          <input type="checkbox" className="mt-1" checked={present} onChange={(e) => setPresent(e.target.checked)} />
          <span>{name} is here with me and will fill this in themselves.</span>
        </label>
        <div className="flex gap-2 flex-wrap">
          <Button disabled={!present} onClick={() => setHandedOver(true)}>Hand the device over</Button>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </div>
    );
  } else {
    body = (
      <HealthDeclarationForm form={data.form} defaultName="" submitLabel="Sign and save"
        onSubmit={submit} onCancel={onClose} cancelLabel="Cancel" />
    );
  }

  return (
    <Modal open wide onClose={onClose} title="Health declaration"
      sub={handedOver && !saved ? `For ${name} to answer and sign.` : undefined}>
      {body}
    </Modal>
  );
}
