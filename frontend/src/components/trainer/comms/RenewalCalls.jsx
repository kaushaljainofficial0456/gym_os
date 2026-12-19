/**
 * RENEWAL CALLS -- the four-stage subscription workflow, as one card.
 *
 *   1  N days before it ends   your recording (no AI)
 *   2  M days before it ends   your second recording (no AI)
 *   3  K days after it ended   an AI conversation, only if still not renewed
 *   4  the follow-up call the member agrees to on that conversation
 *
 * It is saved as one campaign (PUT /followups/renewal-workflow) and runs
 * through the same planner, calling hours, permissions and limits as every
 * other campaign. Saved paused; the switch starts it.
 */
import { useState } from 'react';
import { api } from '../../../api.js';
import { Card, ErrorState, Modal } from '../../UI.jsx';
import Select from '../../Select.jsx';
import { Field, Stepper, Tag, Tile, TierPicker, useApi } from './shared.jsx';

export default function RenewalCalls({ go, onToast }) {
  const w = useApi('/followups/renewal-workflow');
  const [editing, setEditing] = useState(false);
  if (w.loading) return null;
  if (w.error) return <ErrorState error={w.error} onRetry={w.reload} />;
  const wf = w.data.workflow;
  const othersOn = (w.data.other_renewal_campaigns || []).filter((c) => c.status === 'active');

  const toggle = async () => {
    try {
      await api(`/followups/rules/${wf.id}/status`, { method: 'POST', body: JSON.stringify({ status: wf.status === 'active' ? 'paused' : 'active' }) });
      w.reload();
      onToast(wf.status === 'active' ? 'Renewal calls paused' : 'Renewal calls started', 'success');
    } catch (e) { onToast(e.message, 'error'); }
  };

  return (
    <>
      <Card className="p-5 flex gap-4 items-start flex-wrap sm:flex-nowrap">
        <Tile icon="card" tone="strength" size={44} />
        <div className="flex-1 min-w-[180px] space-y-1.5">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold" style={{ color: 'var(--ink)' }}>Renewal calls</span>
            {wf ? <Tag tone={wf.status === 'active' ? 'good' : 'mute'}>{wf.status === 'active' ? 'On' : 'Paused'}</Tag> : <Tag>Not set up</Tag>}
          </div>
          <p className="text-[14px]" style={{ color: 'var(--mute)' }}>
            {wf ? `${wf.schedule}.` : 'A prerecorded call 7 and 5 days before a membership ends, an AI conversation the day after if it is still not renewed, and only the follow-up calls the member agrees to.'}
          </p>
          {wf && othersOn.length > 0 && (
            <p className="text-[13px]" style={{ color: 'var(--warn, var(--mute))' }}>
              Pause {othersOn.map((c) => `“${c.name}”`).join(', ')} before switching this on: it calls the same members about their renewal.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
          <button type="button" className={wf ? 'btn btn-sm' : 'btn-primary'} onClick={() => setEditing(true)}>{wf ? 'Edit' : 'Set up'}</button>
          {wf && <button type="button" role="switch" aria-checked={wf.status === 'active'} aria-label={`Renewal calls ${wf.status === 'active' ? 'on' : 'off'}`} onClick={toggle} className="cm-switch" data-on={wf.status === 'active'} />}
        </div>
      </Card>
      {editing && (
        <RenewalEditor initial={wf} defaults={w.data.defaults} go={go} onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); w.reload(); onToast(wf ? 'Renewal calls saved' : 'Renewal calls saved. Switch them on when you are ready.', 'success'); }} />
      )}
    </>
  );
}

function RenewalEditor({ initial, defaults, go, onClose, onSaved }) {
  const [f, setF] = useState(() => ({
    first: initial?.first || { days_before: defaults.first, recording_id: '' },
    second: initial?.second || { days_before: defaults.second, recording_id: '' },
    after: initial?.after || { days_after: defaults.after, agent_id: '' },
    followups: initial ? initial.followups !== false : true,
    max_followups: initial?.max_followups ?? defaults.max_followups,
    voice_tier: initial?.voice_tier || 'standard',
    agent_tier: initial?.agent_tier || 'standard',
  }));
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const recordings = useApi('/followups/recordings');
  const agents = useApi('/followups/agents');
  const voices = useApi('/followups/voices');
  const cat = useApi('/followups/catalogue');
  const set = (k, patch) => setF((x) => ({ ...x, [k]: typeof patch === 'object' && !Array.isArray(patch) && x[k] && typeof x[k] === 'object' ? { ...x[k], ...patch } : patch }));
  const recs = (recordings.data?.recordings || []).filter((r) => r.status !== 'archived');
  const recOptions = recs.map((r) => ({ value: r.id, label: r.name, hint: `${Math.round(r.duration_secs)}s · ${r.language.toUpperCase()}` }));
  const agentOptions = (agents.data?.agents || []).map((a) => ({ value: a.id, label: a.name, hint: a.language.toUpperCase() }));

  const save = async () => {
    setErr('');
    if (!f.first.recording_id || !f.second.recording_id) return setErr('Pick a recording for both calls before the end date.');
    if (!f.after.agent_id) return setErr('Pick the AI agent for the call after the end date.');
    if (f.second.days_before >= f.first.days_before) return setErr('The second call must be closer to the end date than the first.');
    setSaving(true);
    try {
      await api('/followups/renewal-workflow', { method: 'PUT', body: JSON.stringify(f) });
      onSaved();
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };

  const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
  return (
    <Modal open onClose={onClose} title="Renewal calls" wide
      footer={(
        <div className="flex justify-end gap-2 w-full">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      )}>
      <div className="space-y-6">
        <p className="text-[14px]" style={{ color: 'var(--mute)' }}>
          Each call happens only on its own day, inside your calling hours, to members who gave permission for calls. Anyone who renews or pays in between is not called again.
        </p>

        <Stage n={1} title={`${days(f.first.days_before)} before it ends`} what="Prerecorded call: your recording plays, with the keypad menu (1 to talk to you, 9 to stop). No AI.">
          <Field label="Days before"><Stepper value={f.first.days_before} min={1} max={30} suffix={f.first.days_before === 1 ? 'day' : 'days'} label="days before" onChange={(v) => set('first', { days_before: v })} /></Field>
          <Field label="Recording" hint={<button type="button" className="underline" onClick={() => go('messages')}>Upload or record one</button>}>
            <Select aria-label="Recording for the first call" value={f.first.recording_id || ''} onChange={(v) => set('first', { recording_id: v })} placeholder={recs.length ? 'Pick a recording' : 'No recordings yet'} options={recOptions} />
          </Field>
        </Stage>

        <Stage n={2} title={`${days(f.second.days_before)} before it ends`} what="Prerecorded call with a second recording. Skipped if they renewed after the first.">
          <Field label="Days before"><Stepper value={f.second.days_before} min={0} max={29} suffix={f.second.days_before === 1 ? 'day' : 'days'} label="days before" onChange={(v) => set('second', { days_before: v })} /></Field>
          <Field label="Recording">
            <Select aria-label="Recording for the second call" value={f.second.recording_id || ''} onChange={(v) => set('second', { recording_id: v })} placeholder={recs.length ? 'Pick a recording' : 'No recordings yet'} options={recOptions} />
          </Field>
        </Stage>

        <Stage n={3} title={`${days(f.after.days_after)} after it ended`} what="AI conversation, only if the membership is still not renewed. It answers from your facts, offers a reminder call when they say they will renew later, and writes you a summary.">
          <Field label="Days after"><Stepper value={f.after.days_after} min={1} max={30} suffix={f.after.days_after === 1 ? 'day' : 'days'} label="days after" onChange={(v) => set('after', { days_after: v })} /></Field>
          <Field label="AI agent" hint={<button type="button" className="underline" onClick={() => go('voices')}>Create or change an agent</button>}>
            <Select aria-label="AI agent for the call after the end date" value={f.after.agent_id || ''} onChange={(v) => set('after', { agent_id: v })} placeholder="Pick an agent" options={agentOptions} />
          </Field>
        </Stage>

        <Stage n={4} title="Follow-up calls" what="Only when the member says yes to a reminder on the AI call. Never if they renewed, asked to stop, or it is outside your calling hours.">
          <div className="flex items-start gap-3">
            <button type="button" role="switch" aria-checked={f.followups} aria-label="Allow follow-up calls" className="cm-switch mt-0.5" data-on={f.followups} onClick={() => set('followups', !f.followups)} />
            <span className="text-[14px]" style={{ color: 'var(--ink)' }}>{f.followups ? 'The AI may book a follow-up the member agrees to' : 'No follow-up calls'}</span>
          </div>
          {f.followups && <Field label="At most, per renewal"><Stepper value={f.max_followups} min={1} max={5} suffix={f.max_followups === 1 ? 'call' : 'calls'} label="follow-up calls" onChange={(v) => set('max_followups', v)} /></Field>}
        </Stage>

        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Call quality (stages 1-2)">
            <TierPicker label="Call quality" value={f.voice_tier} onChange={(v) => set('voice_tier', v)} tiers={voices.data?.tiers || []} />
          </Field>
          <Field label="Conversation quality (stage 3)">
            <TierPicker label="Conversation quality" value={f.agent_tier} onChange={(v) => set('agent_tier', v)}
              tiers={(cat.data?.products || []).filter((p) => p.product === 'agent').map((p) => ({ id: p.tier, name: p.tier_name, tagline: p.tagline, available: p.available }))} />
          </Field>
        </div>
        {err && <div role="alert" className="text-[14px] font-semibold" style={{ color: 'var(--bad)' }}>{err}</div>}
      </div>
    </Modal>
  );
}

function Stage({ n, title, what, children }) {
  return (
    <section className="space-y-3">
      <div className="flex items-start gap-2.5">
        <span className="w-7 h-7 shrink-0 rounded-full grid place-items-center text-[13px] font-bold" style={{ background: 'var(--ink)', color: 'var(--bg)' }}>{n}</span>
        <div>
          <h3 className="text-[16px] font-semibold" style={{ color: 'var(--ink)' }}>{title}</h3>
          <p className="text-[13px]" style={{ color: 'var(--mute)' }}>{what}</p>
        </div>
      </div>
      <div className="grid sm:grid-cols-2 gap-4 sm:pl-9">{children}</div>
    </section>
  );
}
