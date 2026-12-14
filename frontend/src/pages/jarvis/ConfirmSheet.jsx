/**
 * CONFIRMATION -- nothing that changes the gym runs until the owner has
 * seen exactly what will happen and said yes.
 *
 * Uses the app's own Sheet (portalled to <body>, focus-trapped, a bottom
 * sheet on phones), so a confirmation from Jarvis looks like every other
 * confirmation in the app: it is the app asking, not the assistant.
 *
 * L3 requests (money back, cancellations, deactivation, prices, financial
 * settings, messages to several members) can only be confirmed with the
 * button; the server refuses a spoken "yes" for them as well.
 */
import { useEffect, useState } from 'react';
import { Sheet, Button } from '../../components/UI.jsx';
import JIcon from './icons.jsx';

const RISK_TEXT = {
  L1: 'Read only',
  L2: 'Changes a record',
  L3: 'Money, access or several members',
};

function useCountdown(expiresAt) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [expiresAt]);
  if (!expiresAt) return null;
  const left = Math.max(0, Date.parse(expiresAt) - now);
  return { left, text: `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}` };
}

export default function ConfirmSheet({ pending, onDecide, onClose, busy }) {
  const open = !!pending;
  const preview = pending?.preview;
  const l3 = preview?.risk === 'L3';
  const countdown = useCountdown(pending?.expiresAt);
  const expired = countdown && countdown.left <= 0;
  const writes = (preview?.items || []).filter((i) => !i.read);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={preview?.title || 'Confirm'}
      sub={countdown ? (expired ? 'This request has expired. Ask again.' : `Expires in ${countdown.text}`) : undefined}
      closeLabel="Decide later"
      dismissOnBackdrop={false}
      footer={open && (
        <div className="jv-confirm-foot">
          <p className="jv-confirm-hint">
            {l3 ? 'This needs a tap. Voice can’t confirm money, access or messages to several members.' : 'You can also say “yes” or “no”.'}
          </p>
          <div className="jv-confirm-btns">
            <Button variant="secondary" onClick={() => onDecide('cancel')} disabled={busy}>Cancel</Button>
            <Button variant={l3 ? 'danger' : 'primary'} onClick={() => onDecide('confirm')} disabled={busy || expired} data-testid="jarvis-confirm">
              {writes.length > 1 ? `Confirm ${writes.length} changes` : 'Confirm'}
            </Button>
          </div>
        </div>
      )}
    >
      {open && (
        <div className="jv-confirm">
          <span className={`jv-risk is-${(preview.risk || 'L2').toLowerCase()}`}>{RISK_TEXT[preview.risk] || preview.risk}</span>
          <ol className="jv-confirm-list">
            {(preview.items || []).map((it, i) => (
              <li key={`${it.action}-${i}`} className="jv-confirm-item">
                <div className="jv-confirm-title">
                  <span>{it.title}</span>
                  {it.risk === 'L3' && <span className="jv-risk is-l3 is-small">Needs a tap</span>}
                  {it.read && <span className="jv-risk is-l1 is-small">Read</span>}
                </div>
                {it.later && <p className="jv-confirm-note">Worked out after the step above, then run with it.</p>}
                {it.lines?.length > 0 && (
                  <dl className="jv-confirm-kv">
                    {it.lines.filter(Boolean).map(([k, v]) => <div key={k} className={String(v).length > 60 ? 'is-long' : undefined}><dt>{k}</dt><dd>{v}</dd></div>)}
                  </dl>
                )}
                {it.recipients?.length > 0 && (
                  <details className="jv-confirm-recipients">
                    <summary>{it.recipients.length === 1 ? '1 recipient' : `${it.recipients.length} recipients`}</summary>
                    <ul>{it.recipients.map((r) => <li key={r.id || r.name}>{r.name}</li>)}</ul>
                  </details>
                )}
                {it.warnings?.map((w) => (
                  <p key={w} className="jv-confirm-warn" role="note"><JIcon name="alert" size={15} /> <span>{w}</span></p>
                ))}
              </li>
            ))}
          </ol>
        </div>
      )}
    </Sheet>
  );
}
