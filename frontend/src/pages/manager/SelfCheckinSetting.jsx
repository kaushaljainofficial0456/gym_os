/**
 * MEMBER SELF CHECK-IN, ON OR OFF -- the gym owner's switch for method B
 * (members scan the gym's entrance code with the app). Off until the owner
 * turns it on. PUT /api/checkins/settings answers 403 for anyone but the
 * owner; this card is only shown to the owner, it does not decide that.
 * Staff scanning members' personal codes (method A) is not affected.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { Card, Button } from '../../components/UI.jsx';
import { Notice, errText } from './portal.jsx';

export default function SelfCheckinSetting({ enabled, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const flip = async () => {
    setBusy(true); setMsg(null);
    try {
      const out = await api('/checkins/settings', { method: 'PUT', body: JSON.stringify({ selfCheckinEnabled: !enabled }) });
      setMsg({ tone: 'good', text: out.selfCheckinEnabled ? 'Self check-in is on.' : 'Self check-in is off.' });
      onChanged?.(out.selfCheckinEnabled);
    } catch (e) { setMsg({ tone: 'bad', text: errText(e) }); } finally { setBusy(false); }
  };
  return (
    <Card>
      <div className="mp-section-title">Member self check-in</div>
      <p className="t-sub text-sm">
        {enabled
          ? 'On. Members can check themselves in by scanning the code on your entrance screen with the app. Their membership, branch and required documents are checked every time.'
          : 'Off. Members check in at the desk, where staff scan their personal code. Turn this on to let members scan a code shown at your entrance instead.'}
      </p>
      <p className="t-sub mt-2" style={{ fontSize: '.78rem' }}>
        The entrance code changes every 15 seconds and works once per member. It records the visit; it does not open a door.
      </p>
      {msg && <div className="mt-3"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
      <div className="mt-4">
        <Button variant={enabled ? 'secondary' : 'primary'} loading={busy} onClick={flip} aria-pressed={!!enabled}>
          {enabled ? 'Turn off self check-in' : 'Turn on self check-in'}
        </Button>
      </div>
    </Card>
  );
}
