/**
 * GYM SETTINGS -- the gym's name, its sign-up code, the live-crowd switch,
 * what clients may change in their workouts, and the community. Lives on
 * Setup & billing; it used to sit in the middle of the Payments page,
 * between the revenue chart and the payments table, where nobody looking
 * for it would think to check.
 *
 * Every field has a visible label: they were placeholders, which vanish
 * the moment you type, leaving a column of unlabelled boxes.
 */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { useFetch } from '../../utils.js';
import { Card, ErrorState } from '../UI.jsx';
import Select from '../Select.jsx';
import Switch from './Switch.jsx';

const MODE_HELP = {
  hybrid: 'The trainer writes the plan, and the member can adjust it.',
  prescribed: 'Members follow the plan as written.',
  custom: 'Members build their own workouts.',
};

function Toggle({ checked, onChange, label }) {
  return (
    <div className="flex items-center justify-between gap-3 min-h-[48px] text-[15px]" style={{ color: 'var(--ink)' }}>
      <span aria-hidden="true">{label}</span>
      <Switch on={!!checked} onChange={(on) => onChange(on ? 1 : 0)} label={label} />
    </div>
  );
}

export default function GymSettingsCard({ heading = true }) {
  const { user } = useAuth();
  const settings = useFetch(() => api('/admin/settings'));
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => { if (settings.data?.settings) setForm((f) => f || settings.data.settings); }, [settings.data]);
  useEffect(() => { if (!note) return undefined; const h = setTimeout(() => setNote(''), 2600); return () => clearTimeout(h); }, [note]);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  // orgSlug from /auth/login, org_slug from /auth/me after a refresh: the
  // API is not consistently camelCased, so both are read.
  const code = user?.orgSlug || user?.org_slug;

  const save = async () => {
    setSaving(true);
    try {
      await api('/admin/settings', { method: 'PUT', body: JSON.stringify({ ...form, crowd_capacity: Number(form.crowd_capacity) || 150 }) });
      setNote('Saved');
      settings.reload({ silent: true });
    } catch (e) { setNote(e.message || 'Could not save'); }
    setSaving(false);
  };

  return (
    <Card className="p-5 sm:p-6">
      {heading && <h2 className="ws-section-title">Gym settings</h2>}
      {settings.error ? <div className="mt-3"><ErrorState error={settings.error} onRetry={settings.reload} /></div> : null}

      {code && (
        <div className="mt-4 rounded-2xl p-4 flex items-center justify-between flex-wrap gap-3" style={{ border: '1px solid var(--line)', background: 'rgb(var(--tint-rgb) / .03)' }}>
          <div className="min-w-0">
            <div className="text-[13px] font-semibold" style={{ color: 'var(--mute)' }}>Gym code. Members type it to join</div>
            <div className="text-[20px] font-extrabold tracking-tight mt-0.5" style={{ color: 'var(--ink)' }}>{code}</div>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => { navigator.clipboard?.writeText(code); setNote('Gym code copied'); }}>Copy code</button>
        </div>
      )}

      {form && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-5 mt-5">
          <div className="space-y-4">
            <label className="block">
              <span className="field-label">Gym name</span>
              <input className="input mt-1.5" value={form.brand_name || ''} onChange={(e) => set('brand_name')(e.target.value)} />
            </label>
            <label className="block">
              <span className="field-label">Tagline</span>
              <input className="input mt-1.5" placeholder="Train hard, recover smarter" value={form.tagline || ''} onChange={(e) => set('tagline')(e.target.value)} />
            </label>
            <label className="block">
              <span className="field-label">Gym capacity (people)</span>
              <input className="input mt-1.5" type="number" min={1} value={form.crowd_capacity ?? ''} onChange={(e) => set('crowd_capacity')(e.target.value)} />
            </label>
            <Toggle checked={form.crowd_enabled} onChange={set('crowd_enabled')} label="Show members how busy the gym is" />
          </div>

          <div className="space-y-4">
            <label className="block">
              <span className="field-label">Who decides the workouts?</span>
              <span className="block mt-1.5">
                <Select aria-label="Who decides the workouts?" value={form.workout_mode_default} onChange={set('workout_mode_default')}
                  options={[['hybrid', 'Trainer and member'], ['prescribed', 'Trainer only'], ['custom', 'Member only']].map(([value, label]) => ({ value, label, hint: MODE_HELP[value] }))} />
              </span>
              <span className="block text-[13px] mt-1.5" style={{ color: 'var(--mute)' }}>{MODE_HELP[form.workout_mode_default] || ''}</span>
            </label>
            <div>
              <Toggle checked={form.allow_substitute} onChange={set('allow_substitute')} label="Members can swap exercises" />
              <Toggle checked={form.allow_add_exercise} onChange={set('allow_add_exercise')} label="Members can add exercises" />
              <Toggle checked={form.allow_edit_targets} onChange={set('allow_edit_targets')} label="Members can change sets, reps and weight" />
              <Toggle checked={form.community_enabled} onChange={set('community_enabled')} label="Gym community" />
              <Toggle checked={form.community_leaderboard_enabled} onChange={set('community_leaderboard_enabled')} label="Leaderboard" />
            </div>
          </div>

          <div className="md:col-span-2 flex items-center gap-3 flex-wrap">
            <button type="button" className="btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save settings'}</button>
            {note && <span role="status" className="text-[14px] font-semibold" style={{ color: 'var(--mute)' }}>{note}</span>}
          </div>
        </div>
      )}
    </Card>
  );
}
