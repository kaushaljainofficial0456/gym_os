/** What you share in this community, what it is called, and leaving it. */
import { useState } from 'react';
import { api } from '../../api.js';
import { Avatar, Button, Sheet } from '../UI.jsx';
import { useRoom } from './room.js';
import { Choice, Field, Toggle, Wrong } from './bits.jsx';
import Look from './look.jsx';

const change = (path, method, body) => api(path, { method, body: JSON.stringify(body) });

function Gym({ open, onClose }) {
  const { room, o, say, ask, gone, reloadOverview } = useRoom();
  const [seen, setSeen] = useState(o.preferences?.prVisibility || 'everyone');
  const [wrong, setWrong] = useState('');
  const set = async (next) => {
    const was = seen;
    setSeen(next); setWrong('');
    try { await room.preferences({ pr_visibility: next }); reloadOverview(); } catch (e) { setSeen(was); setWrong(e.message || 'Could not save that'); }
  };
  const leave = async () => {
    if (!await ask({ title: `Leave ${o.name}?`, body: 'You drop off the ranks and stop seeing the feed. You can join again at any time.', confirmLabel: 'Leave' })) return;
    try { await room.leave(); say('You left the community'); onClose(); gone(); } catch (e) { setWrong(e.message || 'Could not leave'); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Community settings" sub={o.name}>
      <div className="cm-form">
        <Choice label="Who sees your records" options={[{ value: 'everyone', label: 'Everyone here' }, { value: 'followers', label: 'My followers' }, { value: 'nobody', label: 'Only me' }]} value={seen} onChange={set} />
        <p className="pg-hint">Your workouts stay private unless you share them. Health data is never shared.</p>
        <Wrong>{wrong}</Wrong>
        <div className="cm-acts"><button type="button" data-tone="bad" onClick={leave}>Leave community</button></div>
      </div>
    </Sheet>
  );
}

function Group({ open, onClose }) {
  const { room, o, members, say, ask, gone, reloadOverview, reloadTogether, reloadList } = useRoom();
  const c = o.community; const you = c.you; const can = you.permissions || {};
  const [name, setName] = useState(c.name);
  const [about, setAbout] = useState(c.description || '');
  const [theme, setTheme] = useState(c.theme);
  const [mark, setMark] = useState(c.mark);
  const [mine, setMine] = useState({ share_stats: you.shareStats, show_gym: you.showGym, muted: you.muted });
  const [step, setStep] = useState(null); // 'owner' | 'delete'
  const [next, setNext] = useState(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState('');
  const dirty = can.edit && (name.trim() !== c.name || about.trim() !== (c.description || '') || theme !== c.theme || (mark || null) !== (c.mark || null));
  const run = async (fn) => {
    setBusy(true); setWrong('');
    try { await fn(); } catch (e) { setWrong(e.message || 'Could not do that. Try again.'); }
    setBusy(false);
  };
  const set = async (key, on) => {
    setMine((m) => ({ ...m, [key]: on })); setWrong('');
    try { await change(`${room.base}/me`, 'PATCH', { [key]: on }); reloadOverview(); reloadTogether(); members.reload({ silent: true }); } catch (e) {
      setMine((m) => ({ ...m, [key]: !on })); setWrong(e.message || 'Could not save that');
    }
  };
  const save = () => run(async () => {
    await change(room.base, 'PATCH', { name: name.trim(), description: about.trim() || null, theme, mark });
    say('Saved'); reloadOverview(); reloadList(); onClose();
  });
  const alone = o.memberCount === 1;
  const leave = async () => {
    if (!await ask({ title: `Leave ${c.name}?`, body: alone ? 'You are the only member, so the group is deleted.' : 'Workouts you shared here are removed from it. Your own history stays.', confirmLabel: 'Leave' })) return;
    run(async () => { const r = await room.leave(); say(r.deleted ? `${c.name} was deleted` : `You left ${c.name}`); onClose(); gone(); });
  };
  const hand = () => run(async () => { await room.transfer(next); say('Ownership handed over'); reloadOverview(); reloadList(); onClose(); });
  const wipe = () => run(async () => { await change(room.base, 'DELETE', { confirm_name: typed }); say(`${c.name} was deleted`); onClose(); gone(); });
  const others = (members.data?.list || []).filter((m) => !m.isYou);

  if (step === 'owner') {
    return (
      <Sheet open={open} onClose={onClose} onBack={() => setStep(null)} title="Who should own this group?" footer={<Button className="btn-block btn-lg" loading={busy} disabled={!next} onClick={hand}>Hand over</Button>}>
        <div className="cm-form">
          <ul className="cm-list" role="radiogroup" aria-label="New owner">
            {others.map((m) => <li key={m.clientId} data-you={next === m.clientId || undefined}><button type="button" role="radio" aria-checked={next === m.clientId} onClick={() => setNext(m.clientId)}><Avatar name={m.name} size={36} /><b>{m.name}</b></button></li>)}
          </ul>
          <Wrong>{wrong}</Wrong>
        </div>
      </Sheet>
    );
  }
  if (step === 'delete') {
    return (
      <Sheet open={open} onClose={onClose} onBack={() => setStep(null)} title={`Delete ${c.name}?`}
        footer={<Button variant="danger" className="btn-block btn-lg" loading={busy} disabled={typed.trim().toLowerCase() !== c.name.trim().toLowerCase()} onClick={wipe}>Delete group</Button>}>
        <div className="cm-form">
          <p className="cm-text">It goes for everyone and cannot be undone. Members keep their own workouts.</p>
          <Field label="Type the group’s name to confirm" value={typed} onChange={setTyped} placeholder={c.name} autoComplete="off" />
          <Wrong>{wrong}</Wrong>
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet open={open} onClose={onClose} title="Group settings" sub={c.name} footer={dirty && <Button className="btn-block btn-lg" loading={busy} disabled={name.trim().length < 2} onClick={save}>Save changes</Button>}>
      <div className="cm-form">
        <div className="cm-toggles">
          <Toggle on={mine.share_stats} label="Share my stats" hint="Your workouts, streak and records in numbers. Off takes you out of ranks and duels." onChange={(on) => set('share_stats', on)} />
          <Toggle on={mine.show_gym} label="Show my gym" hint="Beside your name in this group." onChange={(on) => set('show_gym', on)} />
          <Toggle on={mine.muted} label="Mute notifications" onChange={(on) => set('muted', on)} />
        </div>
        {can.edit && (
          <>
            <Field label="Name" value={name} onChange={setName} max={40} autoComplete="off" />
            <Field label="About" hint="Optional" value={about} onChange={setAbout} max={160} autoComplete="off" />
            <Look theme={theme} mark={mark} onTheme={setTheme} onMark={setMark} />
          </>
        )}
        <Wrong>{wrong}</Wrong>
        <div className="cm-acts">
          {can.transfer && others.length > 0 && <button type="button" onClick={() => setStep('owner')}>Make someone else the owner</button>}
          {(!can.transfer || alone) && <button type="button" data-tone="bad" disabled={busy} onClick={leave}>Leave group</button>}
          {can.delete && <button type="button" data-tone="bad" onClick={() => setStep('delete')}>Delete group</button>}
        </div>
        {can.transfer && !alone && <p className="pg-hint">To leave, make someone else the owner first.</p>}
      </div>
    </Sheet>
  );
}

export default function SettingsSheet(props) {
  const { room } = useRoom();
  return room.kind === 'gym' ? <Gym {...props} /> : <Group {...props} />;
}
