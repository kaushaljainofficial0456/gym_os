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

function Item({ it, alone }) {
  const lines = (it.lines || []).filter(Boolean);
  return (
    <li className="jv-confirm-item">
      {/* the sheet's own title already says it */}
      <h3 className={alone ? 'sr-only' : 'jv-confirm-title'}>{it.title}</h3>
      {it.read && <p className="jv-note">Only looks something up.</p>}
      {it.later && <p className="jv-note">Worked out after the step above, then run with it.</p>}
      {lines.length > 0 && (
        <dl className="jv-facts">
          {lines.map(([k, v]) => <div key={k} className={String(v).length > 60 ? 'is-long' : undefined}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      )}
      {it.recipients?.length > 0 && (
        <details className="jv-details">
          <summary>{it.recipients.length === 1 ? '1 recipient' : `${it.recipients.length} recipients`}</summary>
          <p>{it.recipients.map((r) => r.name).join(', ')}</p>
        </details>
      )}
      {it.warnings?.map((w) => (
        <p key={w} className="jv-warn" role="note"><JIcon name="alert" size={17} /> <span>{w}</span></p>
      ))}
    </li>
  );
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
          <p className="jv-note">
            {l3 ? 'This one needs a tap. Voice can’t confirm money, access or messages to several members.' : 'Nothing changes until you confirm. You can also say “yes” or “no”.'}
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
      {open && <ol className="jv-confirm">{(preview.items || []).map((it, i) => <Item key={`${it.action}-${i}`} it={it} alone={preview.items.length === 1 && it.title === preview.title} />)}</ol>}
    </Sheet>
  );
}
