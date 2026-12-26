/**
 * SETTINGS, IN TWO PAGES.
 *
 *   Calling hours and language   what an owner changes: when, which days,
 *                                which language, a monthly limit
 *   Expert settings (`expert`)   everything else a gym rarely touches:
 *                                limits per member, languages per channel,
 *                                voices, call wording, SMS registration and
 *                                the confirmation given at setup
 */
import { useEffect, useState } from 'react';
import { api } from '../../../api.js';
import { Card, ErrorState, PageSkeleton, Toast } from '../../UI.jsx';
import Select from '../../Select.jsx';
import { Field, Pill, SectionHead, Stepper, Tag, useApi } from './shared.jsx';
import { TimeField } from '../../pick/index.js';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const CHANNEL_LANGS = [['voice', 'AI calls'], ['agent', 'AI conversations'], ['sms', 'SMS'], ['whatsapp', 'WhatsApp']];
const LINE_KEYS = [['disclosure', 'Opening notice'], ['press1', 'Key 1'], ['press9', 'Key 9'], ['after1', 'After key 1'], ['after2', 'After key 2'], ['after9', 'After key 9'], ['agentIntro', 'AI agent opening']];

export default function Settings({ view }) {
  const s = useApi('/followups/settings');
  const voices = useApi('/followups/voices');
  const [f, setF] = useState(null);
  const [toast, setToast] = useState({ msg: '' });
  const [lineLang, setLineLang] = useState('en');
  useEffect(() => { if (s.data && !f) setF(s.data.settings); }, [s.data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (s.loading || !f) return <PageSkeleton label="Loading settings" />;
  if (s.error) return <ErrorState error={s.error} onRetry={s.reload} />;
  const langs = s.data.languages;
  const set = (p) => setF((x) => ({ ...x, ...p }));

  const save = async (patch, msg = 'Saved') => {
    try { const r = await api('/followups/settings', { method: 'PUT', body: JSON.stringify(patch) }); setF(r.settings); setToast({ msg }); } catch (e) { setToast({ msg: e.message, tone: 'error' }); }
  };
  const toggleLang = (ch, code) => {
    const cur = new Set(f.languages?.[ch] || []);
    if (cur.has(code)) { if (cur.size > 1) cur.delete(code); } else cur.add(code);
    set({ languages: { ...f.languages, [ch]: [...cur] } });
  };
  const lines = f.lines?.[lineLang] || {};
  const defaults = s.data.default_lines[lineLang];

  if (view !== 'expert') {
    // The main language is always one the calls and messages may use.
    const withMain = Object.fromEntries(['voice', 'agent', 'sms', 'whatsapp'].map((ch) => [ch, [...new Set([...(f.languages?.[ch] || []), f.language])]]));
    return (
      <div className="cm-form">
        <Card className="p-5 space-y-6">
          <div className="grid grid-cols-2 gap-4">
            <Field label="From"><TimeField required className="w-full" value={f.window_start} min="09:00" max="21:00" onChange={(e) => set({ window_start: e.target.value })} /></Field>
            <Field label="Until"><TimeField required className="w-full" value={f.window_end} min="09:00" max="21:00" onChange={(e) => set({ window_end: e.target.value })} /></Field>
          </div>
          <Field label="Days" hint="Never before 9 am or after 9 pm: that is the law.">
            <div className="flex flex-wrap gap-1.5">
              {DAYS.map((d, i) => <Pill key={d} on={f.days_mask[i] === '1'} onClick={() => set({ days_mask: f.days_mask.slice(0, i) + (f.days_mask[i] === '1' ? '0' : '1') + f.days_mask.slice(i + 1) })}>{d}</Pill>)}
            </div>
          </Field>
          <Field label="Language" hint="For new reminders. A member who picked another language in their app gets that one.">
            <Select aria-label="Language" value={f.language} onChange={(v) => set({ language: v })} options={langs.map((l) => ({ value: l.code, label: (l.native !== l.name ? `${l.name} · ${l.native}` : l.name) }))} />
          </Field>
          <Field label="Most to spend in a month (₹)" hint="Reminders pause for the month when they reach it.">
            <input type="number" inputMode="numeric" min={0} className="input w-full" placeholder="No limit" value={f.monthly_cap_inr ?? ''} onChange={(e) => set({ monthly_cap_inr: e.target.value === '' ? null : Number(e.target.value) })} />
          </Field>
          <button type="button" className="btn-primary w-full" onClick={() => save({ window_start: f.window_start, window_end: f.window_end, days_mask: f.days_mask, monthly_cap_inr: f.monthly_cap_inr, language: f.language, languages: withMain })}>Save</button>
        </Card>
        {toast.msg && <Toast message={toast.msg} tone={toast.tone} onDone={() => setToast({ msg: '' })} />}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section>
        <SectionHead title="Limits" />
        <Card className="p-5 space-y-5">
          <div className="flex flex-wrap gap-6">
            <Field label="Calls to one member in a day"><Stepper value={f.max_per_day} min={1} max={3} onChange={(v) => set({ max_per_day: v })} label="calls" /></Field>
            <Field label="Calls and messages in a week"><Stepper value={f.max_per_week} min={1} max={21} onChange={(v) => set({ max_per_week: v })} label="contacts" /></Field>
          </div>
          <button type="button" className="btn-primary" onClick={() => save({ max_per_day: f.max_per_day, max_per_week: f.max_per_week })}>Save</button>
        </Card>
      </section>

      <section>
        <SectionHead title="Languages and voices" />
        <Card className="p-5 space-y-5">
          {CHANNEL_LANGS.map(([ch, label]) => (
            <Field key={ch} label={label}>
              <div className="flex flex-wrap gap-1.5">{langs.map((l) => <Pill key={l.code} on={(f.languages?.[ch] || []).includes(l.code)} onClick={() => toggleLang(ch, l.code)}>{l.name}</Pill>)}</div>
            </Field>
          ))}
          <div className="space-y-2">
            <div className="text-[14px] font-semibold" style={{ color: 'var(--ink)' }}>Default voice for each call quality and language</div>
            {(voices.data?.tiers || []).filter((t) => t.available).map((t) => (
              <div key={t.id} className="space-y-2 pb-2">
                <div className="text-[13px] font-semibold" style={{ color: 'var(--mute)' }}>{t.name}</div>
                {[...new Set([...(f.languages?.voice || []), f.language])].map((code) => {
                  const key = `${t.id}:${code}`;
                  return (
                    <div key={key} className="flex items-center gap-3">
                      <span className="w-28 text-[14px]" style={{ color: 'var(--ink)' }}>{langs.find((l) => l.code === code)?.name}</span>
                      <div className="w-64"><Select aria-label={`${t.name} voice for ${code}`} value={f.voices?.[key] || ''} onChange={(v) => set({ voices: { ...f.voices, [key]: v } })} placeholder="Pick a voice"
                        options={(voices.data?.saved || []).filter((v) => v.provider === t.provider).map((v) => ({ value: v.provider_voice_id, label: v.name }))} /></div>
                    </div>
                  );
                })}
              </div>
            ))}
            {(voices.data?.saved || []).length === 0 && <p className="text-[13px]" style={{ color: 'var(--mute)' }}>Add voices under Voices and AI agents first.</p>}
          </div>
          <Field label="How calls name your gym" hint="Leave empty to use your gym’s name."><input className="input w-full max-w-sm" value={f.gym_display_name || ''} maxLength={60} onChange={(e) => set({ gym_display_name: e.target.value })} /></Field>
          <button type="button" className="btn-primary" onClick={() => save({ languages: f.languages, voices: f.voices || {}, gym_display_name: f.gym_display_name || null })}>Save</button>
        </Card>
      </section>

      <section>
        <SectionHead title="What every call says" />
        <Card className="p-5 space-y-4">
          <p className="text-[14px]" style={{ color: 'var(--mute)' }}>These lines wrap every voice message. Reword them if they sound off in your area. The stop option (key 9) is always offered.</p>
          <div className="w-64"><Select aria-label="Language of the lines" value={lineLang} onChange={setLineLang} options={langs.map((l) => ({ value: l.code, label: l.name }))} /></div>
          {LINE_KEYS.map(([k, label]) => (
            <Field key={k} label={label}>
              <input className="input w-full" maxLength={300} placeholder={defaults[k]} value={lines[k] || ''}
                onChange={(e) => set({ lines: { ...(f.lines || {}), [lineLang]: { ...lines, [k]: e.target.value } } })} />
            </Field>
          ))}
          <button type="button" className="btn-primary" onClick={() => save({ lines: f.lines || {} })}>Save</button>
        </Card>
      </section>

      <section>
        <SectionHead title="SMS sender" />
        <Card className="p-5 space-y-4">
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="Sender header" hint="The 6-letter header registered on DLT, e.g. IRONFG."><input className="input w-full" value={f.sms_header || ''} maxLength={11} onChange={(e) => set({ sms_header: e.target.value.toUpperCase() })} /></Field>
            <Field label="DLT entity id" hint="Your Principal Entity id from the DLT portal."><input className="input w-full" value={f.dlt_entity_id || ''} maxLength={30} onChange={(e) => set({ dlt_entity_id: e.target.value })} /></Field>
          </div>
          <button type="button" className="btn-primary" onClick={() => save({ sms_header: f.sms_header || null, dlt_entity_id: f.dlt_entity_id || null })}>Save</button>
        </Card>
      </section>

      <Compliance current={f.compliance} onSaved={(c) => { set({ compliance: c }); setToast({ msg: 'Checklist confirmed' }); }} />
      {toast.msg && <Toast message={toast.msg} tone={toast.tone} onDone={() => setToast({ msg: '' })} />}
    </div>
  );
}

function Compliance({ current, onSaved }) {
  const [c, setC] = useState({ business_registered: !!current?.business_registered, dlt_registered: !!current?.dlt_registered, whatsapp_optin_collected: !!current?.whatsapp_optin_collected, consent_basis: current?.consent_basis || '', accepted_terms: !!current?.accepted_terms });
  const [err, setErr] = useState('');
  const set = (p) => setC((x) => ({ ...x, ...p }));
  const save = async () => {
    setErr('');
    try { const r = await api('/followups/compliance', { method: 'PUT', body: JSON.stringify({ ...c, accepted_terms: true }) }); onSaved(r.compliance); } catch (e) { setErr(e.message); }
  };
  const Check = ({ k, children }) => (
    <label className="flex gap-3 items-start text-[14px]" style={{ color: 'var(--ink)' }}>
      <input type="checkbox" className="mt-1" checked={!!c[k]} onChange={(e) => set({ [k]: e.target.checked })} /><span>{children}</span>
    </label>
  );
  return (
    <section>
      <SectionHead title="What you confirmed" action={current?.accepted_terms ? <Tag tone="good">Confirmed {current.at ? new Date(current.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''}</Tag> : <Tag tone="warn">Needed</Tag>} />
      <Card className="p-5 space-y-4">
        <p className="text-[14px]" style={{ color: 'var(--mute)' }}>Automatic calls and messages are regulated in India. Barbell uses registered business lines and stops for anyone who asks; these points are yours to confirm.</p>
        <Check k="business_registered">My gym is a registered business, and I am authorised to contact its members.</Check>
        <Check k="dlt_registered">If I use SMS: my gym (or Barbell for me) is registered on DLT with the sender header and templates I use.</Check>
        <Check k="whatsapp_optin_collected">If I use WhatsApp: members agreed to receive WhatsApp messages from my gym.</Check>
        <Field label="How members agreed to be contacted" hint="e.g. a clause in the membership form they sign, or the switch in the app.">
          <input className="input w-full" value={c.consent_basis} maxLength={400} onChange={(e) => set({ consent_basis: e.target.value })} />
        </Field>
        <Check k="accepted_terms">I will contact only members who agreed, stop when anyone asks, keep to calling hours, and not use these features to mislead or harass.</Check>
        {err && <div role="alert" className="text-[14px]" style={{ color: 'var(--bad)' }}>{err}</div>}
        <button type="button" className="btn-primary" disabled={!c.business_registered || !c.accepted_terms || c.consent_basis.trim().length < 5} onClick={save}>Confirm</button>
      </Card>
    </section>
  );
}
