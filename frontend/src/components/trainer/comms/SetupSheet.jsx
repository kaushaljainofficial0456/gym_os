/**
 * SETTING UP AI REMINDERS -- three questions, one at a time, then it is on.
 *
 *   1. How did your members agree to be contacted?
 *   2. Who agreed?   (nobody is ticked until the owner ticks them)
 *   3. Which reminders do you want?
 *
 * Replaces a checklist that sent the owner to four different tabs. What is
 * recorded is the same as before: the owner's confirmation, and for each
 * member their permission with the proof. Someone who asked to stop is
 * listed as such and cannot be ticked.
 */
import { useMemo, useState } from 'react';
import { api } from '../../../api.js';
import { ErrorState, Sheet, Spinner } from '../../UI.jsx';
import Icon from '../../Icon.jsx';
import { KIND, Tile, num, useApi } from './shared.jsx';
import { recordAgreed, setReminder, startReminder } from './quick.js';

const HOW = [
  ['form', 'In the joining form they signed', 'Signed the membership form, which includes reminder calls and messages'],
  ['desk', 'They said yes at the front desk', 'Agreed in person at the front desk to reminder calls and messages'],
  ['message', 'They said yes on a message or call', 'Agreed by message or phone to reminder calls and messages'],
];

const Tick = ({ on }) => <span className="cm-tick" data-on={on} aria-hidden="true">{on && <Icon name="check" size={13} strokeWidth={3} />}</span>;

export default function SetupSheet({ overview, first, onClose, onDone }) {
  const [step, setStep] = useState(1);
  const [how, setHow] = useState('');
  const [agreed, setAgreed] = useState(new Set());
  const [q, setQ] = useState('');
  const [sure, setSure] = useState(false);
  const [kinds, setKinds] = useState(new Set(first ? [first] : ['membership_ending', 'payment_due']));
  const [saving, setSaving] = useState('');
  const [err, setErr] = useState('');
  const members = useApi('/followups/members');
  const rules = useApi('/followups/rules');

  const all = members.data?.members || [];
  const stopped = (m) => m.human_only || Object.values(m.opted_out).every(Boolean);
  const canAsk = useMemo(() => all.filter((m) => m.phone_ok), [members.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = canAsk.filter((m) => !stopped(m));
  const noPhone = all.length - canAsk.length;
  const shown = canAsk.filter((m) => !q || m.name.toLowerCase().includes(q.trim().toLowerCase()));
  const everyone = open.length > 0 && open.every((m) => agreed.has(m.id));
  const flip = (set, id) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); return n; };

  const finish = async () => {
    setErr('');
    try {
      const proof = HOW.find(([k]) => k === how)[2];
      setSaving('Saving');
      await api('/followups/compliance', { method: 'PUT', body: JSON.stringify({ business_registered: true, consent_basis: proof, accepted_terms: true, whatsapp_optin_collected: true }) });
      const ids = [...agreed];
      await recordAgreed(ids, { evidence: proof, onProgress: (n) => ids.length > 50 && setSaving(`Saving ${num(n)} of ${num(ids.length)}`) });
      setSaving('Turning on');
      const have = rules.data?.campaigns || [];
      for (const kind of kinds) {
        const mine = have.find((c) => c.kind === kind);
        if (mine) { if (mine.status !== 'active') await setReminder(mine.id, true); }
        else await startReminder(kind, { language: overview.settings.language, defaults: rules.data?.defaults, products: overview.products, wallet: overview.wallet });
      }
      await api('/followups/settings', { method: 'PUT', body: JSON.stringify({ enabled: true }) });
      onDone();
    } catch (e) { setErr(e.message); setSaving(''); }
  };

  const can = step === 1 ? !!how : step === 2 ? agreed.size > 0 && sure : kinds.size > 0;
  return (
    <Sheet open onClose={saving ? undefined : onClose} title={['How did members agree?', 'Who agreed?', 'What should we remind them about?'][step - 1]} sub={`Step ${step} of 3`}
      footer={(
        <div className="cm-foot">
          {step > 1 && <button type="button" className="btn" disabled={!!saving} onClick={() => { setErr(''); setStep(step - 1); }}>Back</button>}
          <button type="button" className="btn-primary flex-1" disabled={!can || !!saving} onClick={() => (step < 3 ? setStep(step + 1) : finish())}>
            {saving ? `${saving}…` : step < 3 ? 'Continue' : 'Turn on reminders'}
          </button>
        </div>
      )}>
      <div className="space-y-4">
        {step === 1 && (
          <>
            <p className="cm-help">By law, only members who agreed can get automatic calls and messages.</p>
            <div className="ws-group" role="radiogroup" aria-label="How members agreed">
              {HOW.map(([k, label]) => (
                <button key={k} type="button" role="radio" aria-checked={how === k} className="ws-row cm-pick" onClick={() => setHow(k)}>
                  <span className="ws-row-main"><span className="ws-row-title">{label}</span></span><Tick on={how === k} />
                </button>
              ))}
            </div>
            <p className="cm-help">Not asked them yet? They can switch reminders on in their own app, under Settings.</p>
          </>
        )}

        {step === 2 && (members.loading ? <Spinner label="Loading members" /> : members.error ? <ErrorState error={members.error} onRetry={members.reload} /> : (
          <>
            {canAsk.length > 8 && <input className="input w-full" type="search" placeholder="Search members" aria-label="Search members" value={q} onChange={(e) => setQ(e.target.value)} />}
            <div className="ws-group">
              {!q && (
                <button type="button" role="checkbox" aria-checked={everyone} className="ws-row cm-pick" disabled={!open.length} onClick={() => setAgreed(everyone ? new Set() : new Set(open.map((m) => m.id)))}>
                  <span className="ws-row-main"><span className="ws-row-title">Everyone</span><span className="ws-row-sub">{num(open.length)} member{open.length === 1 ? '' : 's'}</span></span><Tick on={everyone} />
                </button>
              )}
              {shown.slice(0, 200).map((m) => (
                <button key={m.id} type="button" role="checkbox" aria-checked={agreed.has(m.id)} disabled={stopped(m)} className="ws-row cm-pick" onClick={() => setAgreed((s) => flip(s, m.id))}>
                  <span className="ws-row-main"><span className="ws-row-title">{m.name}</span>{stopped(m) && <span className="ws-row-sub">Asked not to be contacted</span>}</span><Tick on={agreed.has(m.id)} />
                </button>
              ))}
              {shown.length === 0 && <div className="ws-row ws-row--static"><span className="ws-row-sub">{q ? 'No member by that name.' : 'No members with a mobile number yet.'}</span></div>}
            </div>
            {shown.length > 200 && <p className="cm-help">Showing the first 200. Search to find someone.</p>}
            {noPhone > 0 && <p className="cm-help">{num(noPhone)} not shown, because {noPhone === 1 ? 'their mobile number is' : 'their mobile numbers are'} missing.</p>}
            <button type="button" role="checkbox" aria-checked={sure} className="cm-sure" onClick={() => setSure(!sure)}>
              <Tick on={sure} />
              <span>My gym is a registered business and the members I picked agreed to automatic calls, SMS and WhatsApp. Anyone who asks to stop will be left alone, and I won’t use this to mislead or harass.</span>
            </button>
          </>
        ))}

        {step === 3 && (
          <>
            <div className="ws-group">
              {Object.entries(KIND).map(([k, v]) => (
                <button key={k} type="button" role="checkbox" aria-checked={kinds.has(k)} className="ws-row cm-pick" onClick={() => setKinds((s) => flip(s, k))}>
                  <Tile icon={v.icon} tone={v.hue} size={36} />
                  <span className="ws-row-main"><span className="ws-row-title">{v.label}</span><span className="ws-row-sub">{v.hint}</span></span><Tick on={kinds.has(k)} />
                </button>
              ))}
            </div>
            <p className="cm-help">Members get a short, friendly AI call. The words and timing are ready; you can change them any time.</p>
          </>
        )}
        {err && <div role="alert" className="cm-err">{err}</div>}
      </div>
    </Sheet>
  );
}
