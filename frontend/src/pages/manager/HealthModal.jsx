/**
 * HEALTH DECLARATION AND WAIVER at the desk, from
 * GET/POST /api/manager/members/:id/health.
 *
 * "view" shows the newest declaration: which answers were yes, the member's
 * own words about them, and the exact waiver text they signed -- only with
 * the health.view permission (the server sends the answers to no one else). "sign" is for
 * the member to fill in and sign on the gym's device, in person -- the
 * staff hand it over rather than answering for them.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Modal, Spinner, ErrorState } from '../../components/UI.jsx';
import HealthDeclarationForm from '../../components/HealthDeclarationForm.jsx';
import { usePortal, fmtDate, fmtDateTime, Chip, errText } from './portal.jsx';

export const HEALTH_STATUS = {
  CURRENT: ['good', 'Signed'],
  EXPIRED: ['warn', 'Needs renewing'],
  NONE: ['mute', 'Not signed'],
};

export function HealthChips({ health }) {
  const [tone, label] = HEALTH_STATUS[health?.status || 'NONE'];
  return (
    <span className="inline-flex gap-2 flex-wrap">
      <Chip tone={tone}>{label}</Chip>
      {health?.status !== 'NONE' && health?.flagged && <Chip tone="bad">Health flag</Chip>}
    </span>
  );
}

export default function HealthModal({ memberId, mode: startMode = 'view', onClose, onSigned }) {
  const portal = usePortal();
  const { data, error, reload } = useFetch(() => api(`/manager/members/${memberId}/health`), [memberId]);
  const [mode, setMode] = useState(startMode);
  const cur = data?.current;

  const submit = async (body) => {
    try {
      await api(`/manager/members/${memberId}/health`, { method: 'POST', body: JSON.stringify(body) });
    } catch (e) { throw new Error(errText(e)); }
    onSigned?.();
  };

  const signing = mode === 'sign' && data;
  return (
    <Modal open wide onClose={onClose}
      title={signing ? 'Health declaration and waiver' : `Health & waiver · ${data?.member.name || ''}`}
      sub={signing ? `Hand the device to ${data.member.name} to answer and sign.` : undefined}>
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Spinner /> : signing ? (
        <HealthDeclarationForm form={data.form} defaultName={data.member.name} submitLabel="Sign and save"
          onSubmit={submit} onCancel={cur.status === 'NONE' ? onClose : () => setMode('view')} cancelLabel={cur.status === 'NONE' ? 'Cancel' : 'Back'} />
      ) : cur.status === 'NONE' ? (
        <div className="grid gap-4">
          <p className="t-sub">{data.member.name} hasn't filled in the health declaration or signed the waiver yet.</p>
          {portal.can('health.record') && <div><button className="btn-primary" onClick={() => setMode('sign')}>Fill in at the desk</button></div>}
        </div>
      ) : (
        <div className="grid gap-5">
          <div className="grid gap-1">
            <HealthChips health={cur} />
            <div className="t-sub text-sm mt-1">
              Signed "{cur.signedName}" on {fmtDateTime(cur.signedAt)}
              {cur.source === 'DESK' ? ` at the desk${cur.recordedBy ? ` with ${cur.recordedBy}` : ''}` : ' in the Barbell app'}.
              {cur.status === 'CURRENT' ? ` Valid until ${fmtDate(cur.expiresAt)}.` : ' Ask them to fill it in again.'}
            </div>
          </div>

          {!data.canRead ? (
            <p className="t-sub text-sm">The answers are private. Ask the gym owner for permission to read health declarations if your job needs it.</p>
          ) : (<>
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

          <details>
            <summary className="cursor-pointer text-sm font-semibold">Waiver they signed ({cur.waiverVersion})</summary>
            <div className="t-sub text-sm mt-2" style={{ whiteSpace: 'pre-line', lineHeight: 1.55 }}>{cur.waiverText}</div>
          </details>

          {data.history.length > 1 && (
            <div className="t-sub text-xs">Signed {data.history.length} times; this is the newest.</div>
          )}
          </>)}
          {portal.can('health.record') && (
            <div><button className="btn-secondary" onClick={() => setMode('sign')}>Fill in again at the desk</button></div>
          )}
        </div>
      )}
    </Modal>
  );
}
