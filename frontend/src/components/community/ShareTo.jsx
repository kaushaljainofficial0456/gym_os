/**
 * Where a finished workout goes. It starts with nothing chosen: no "share
 * everywhere" and no remembered choice, so nobody posts to a group they
 * forgot about. Records are their own choice, because many people will show
 * a workout and keep the numbers to themselves.
 */
import { useState } from 'react';
import Icon from '../Icon.jsx';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Button, ErrorState, Sheet, Skeleton } from '../UI.jsx';
import { Choice, Toggle, Wrong } from './bits.jsx';
import { IdentityMark } from './identity.jsx';
import '../../pages/client/community.css';

export default function ShareTo({ workoutId, onClose, onShared, toast }) {
  const url = `/communities/share-targets?workout_id=${encodeURIComponent(workoutId)}`;
  const { data, error, reload } = useFetch(() => api(url), [url]);
  const [picked, setPicked] = useState([]);
  const [records, setRecords] = useState(false);
  const [audience, setAudience] = useState('everyone');
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState('');

  const places = data ? [
    ...(data.gym?.available && data.gym.joined ? [{ key: 'gym', name: data.gym.name, theme: 'gym', done: data.gym.shared }] : []),
    ...data.communities.map((c) => ({ key: c.id, name: c.name, theme: c.theme, mark: c.mark, done: c.sharedWorkout })),
  ] : [];
  const chosen = places.filter((p) => picked.includes(p.key));
  const toGroup = chosen.some((p) => p.key !== 'gym');
  const toggle = (key) => setPicked((l) => (l.includes(key) ? l.filter((k) => k !== key) : [...l, key]));

  const share = async () => {
    setBusy(true); setWrong('');
    const sent = await Promise.allSettled(chosen.map((p) => (p.key === 'gym'
      ? api('/community/shares', { method: 'POST', body: JSON.stringify({ workout_id: workoutId, visibility: audience }) })
      : api(`/communities/${p.key}/shares`, { method: 'POST', body: JSON.stringify({ workout_id: workoutId, include_workout: true, include_prs: records }) }))));
    setBusy(false);
    const failed = chosen.filter((_, i) => sent[i].status === 'rejected').map((p) => p.name);
    if (failed.length === chosen.length) { setWrong(`Could not share with ${failed.join(', ')}. Try again.`); return; }
    const done = chosen.filter((p) => !failed.includes(p.name)).map((p) => p.name).join(', ');
    toast?.(failed.length ? `Shared with ${done}. ${failed.join(', ')} did not work.` : `Shared with ${done}`);
    onShared?.();
    onClose();
  };

  return (
    <Sheet open onClose={onClose} title="Share this workout" sub={data?.workout?.name}
      footer={places.some((p) => !p.done) && (
        <Button className="btn-block btn-lg" loading={busy} disabled={!chosen.length} onClick={share}>
          {chosen.length > 1 ? `Share with ${chosen.length} communities` : 'Share'}
        </Button>
      )}>
      <div className="cm-form">
        {error && !data ? <ErrorState error={error} onRetry={reload} /> : !data ? <Skeleton lines={4} /> : !places.length ? (
          <p className="pg-hint">You are not in a community yet. Join your gym’s, or start a group, on the Community page.</p>
        ) : (
          <div className="cm-picks" role="group" aria-label="Share with">
            {places.map((p) => (
              <button key={p.key} type="button" role="checkbox" aria-checked={p.done || picked.includes(p.key)} disabled={p.done} onClick={() => toggle(p.key)}>
                <IdentityMark name={p.name} theme={p.theme} mark={p.mark} size={38} />
                <span><b>{p.name}</b>{p.done && <small>Already shared</small>}</span>
                <i aria-hidden="true"><Icon name="check" size={14} strokeWidth={3} /></i>
              </button>
            ))}
          </div>
        )}
        {picked.includes('gym') && <Choice label={`Who sees it in ${data.gym.name}`} options={[{ value: 'everyone', label: 'Everyone in the gym' }, { value: 'followers', label: 'My followers' }]} value={audience} onChange={setAudience} />}
        {data?.prCount > 0 && toGroup && <Toggle on={records} label={data.prCount === 1 ? 'Include the record' : `Include ${data.prCount} records`} hint="In your groups, as a post of their own." onChange={setRecords} />}
        <Wrong>{wrong}</Wrong>
      </div>
    </Sheet>
  );
}
