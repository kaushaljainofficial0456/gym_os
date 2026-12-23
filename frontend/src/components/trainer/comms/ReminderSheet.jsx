/**
 * ONE REMINDER -- three plain questions: how, when, and what it says.
 *
 * The expert editor (Campaigns.jsx) asks for a sequence, a call quality, a
 * voice, attempts, gaps, budgets, a branch and an end date. A new reminder
 * gets sensible values for all of those here, and an existing one KEEPS
 * whatever was set there: this sheet only ever changes what it shows.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../../api.js';
import { Sheet, Spinner } from '../../UI.jsx';
import Select from '../../Select.jsx';
import Icon from '../../Icon.jsx';
import { useBrand } from '../../../brand/BrandProvider.jsx';
import { CHANNEL, KIND, Pill, PlaceholderChips, Switch, insertAtCursor, num, useApi } from './shared.jsx';
import { bestVoiceTier, needsSetup, readyMessages, sample } from './simple.js';
import { setReminder } from './quick.js';

/* The one timing choice each reminder needs. Everything else about its
   schedule (repeats, how many times) stays as it is. */
const WHEN = {
  payment_due: { key: 'start_after', choices: [0, 2, 5, 7], label: (n) => (n === 0 ? 'The day it is due' : `${n} days late`) },
  missed_visits: { key: 'after_days', choices: [5, 7, 10, 14, 21], label: (n) => `${n} days away` },
  onboarding: { key: 'after_days', choices: [2, 3, 5, 7], label: (n) => `${n} day${n === 1 ? '' : 's'} after joining` },
};
const BEFORE = [7, 3, 1, 0];
const beforeLabel = (n) => (n === 0 ? 'On the last day' : `${n} day${n === 1 ? '' : 's'} before`);
const withCurrent = (choices, v) => (v == null || choices.includes(v) ? choices : [...choices, v].sort((a, b) => a - b));

export default function ReminderSheet({ kind, campaign, overview, go, onClose, onSaved, onNeedSetup }) {
  const { brand } = useBrand();
  const rules = useApi('/followups/rules');
  const scripts = useApi('/followups/scripts');
  const waList = useApi('/followups/templates');
  const smsList = useApi('/followups/sms-templates');
  const prefs = useApi('/followups/settings');
  const all = [rules, scripts, waList, smsList, prefs];
  const failed = all.find((x) => x.error);
  const loaded = all.every((x) => x.data);
  const defaults = rules.data?.defaults[kind] || {};
  const groups = scripts.data?.groups || [];
  const settings = prefs.data;
  const wa = readyMessages(waList.data?.templates, kind, (t) => t.status === 'approved');
  const sms = readyMessages(smsList.data?.templates, kind, (t) => t.status === 'active' && t.dlt_template_id);

  // Only what the owner changed is kept; the rest is the reminder as saved.
  const [edits, setEdits] = useState({});
  const [words, setWords] = useState(null);        // the owner's own wording, once they change it
  const [editing, setEditing] = useState(false);
  const [starters, setStarters] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState({ msg: '', bad: false });
  const box = useRef(null);
  const c = useMemo(() => ({
    ...(campaign || {
      name: KIND[kind].label, kind, config: rules.data?.defaults[kind] || {}, sequence: [{ channel: 'call', after_hours: 0 }],
      language: overview.settings.language || 'en', voice_tier: bestVoiceTier(overview.products, overview.wallet),
    }),
    ...edits,
  }), [campaign, kind, rules.data, edits, overview]);
  const set = (p) => setEdits((x) => ({ ...x, ...p }));
  const cfg = (p) => set({ config: { ...c.config, ...p } });

  const main = c.sequence[0].channel;
  const ready = { call: true, whatsapp: wa.length > 0, sms: sms.length > 0 };
  const backup = c.sequence[1]?.channel;
  const canBackup = main === 'call' && (ready.whatsapp ? 'whatsapp' : ready.sms ? 'sms' : null);

  // What a call says: the gym's saved words in this language, else the ready-made ones.
  const group = groups.find((g) => g.group_id === c.script_group_id)
    || groups.find((g) => g.channel_type === 'voice' && g.purpose === kind);
  const variant = group?.variants.find((v) => v.language === c.language);
  useEffect(() => { let on = true; api(`/followups/starters?language=${c.language}`).then((r) => on && setStarters(r.starters)).catch(() => {}); return () => { on = false; }; }, [c.language]);
  const saved = variant?.body || starters?.[kind] || '';
  const text = words ?? saved;
  const template = main === 'whatsapp' ? wa.find((t) => t.id === c.template_group_id) || wa[0] : main === 'sms' ? sms.find((t) => t.id === c.sms_group_id) || sms[0] : null;

  const pickHow = (ch) => {
    const rest = ch === 'call' ? c.sequence.slice(1).filter((x) => x.channel !== 'call' && x.channel !== 'agent') : [];
    set({ sequence: [{ channel: ch, after_hours: 0 }, ...rest], template_group_id: ch === 'whatsapp' ? c.template_group_id || wa[0]?.id : c.template_group_id, sms_group_id: ch === 'sms' ? c.sms_group_id || sms[0]?.id : c.sms_group_id });
  };
  const setBackup = (on) => set({
    sequence: on ? [c.sequence[0], { channel: canBackup, after_hours: 4 }] : [c.sequence[0]],
    ...(on && canBackup === 'whatsapp' ? { template_group_id: c.template_group_id || wa[0].id } : {}),
    ...(on && canBackup === 'sms' ? { sms_group_id: c.sms_group_id || sms[0].id } : {}),
  });

  const body = useMemo(() => ({
    name: c.name, kind, config: c.config, sequence: c.sequence.map((s, i) => ({ channel: s.channel, after_hours: i ? s.after_hours || 0 : 0 })),
    per_day: c.per_day ?? 1, gap_hours: c.gap_hours ?? 3, language: c.language, voice_tier: c.voice_tier || 'standard', agent_tier: c.agent_tier || 'advanced',
    voice_id: c.voice_id || null, script_group_id: c.script_group_id || group?.group_id || null, sms_group_id: c.sms_group_id || null, template_group_id: c.template_group_id || null,
    agent_id: c.agent_id || null, ends_on: c.ends_on || null, branch_id: c.branch_id || null, ...(c.budget && Object.keys(c.budget).length ? { budget: c.budget } : {}),
  }), [c, group, kind]);
  useEffect(() => {
    if (!loaded) return undefined;
    const t = setTimeout(() => { api('/followups/rules/preview', { method: 'POST', body: JSON.stringify(body) }).then(setPreview).catch(() => setPreview(null)); }, 350);
    return () => clearTimeout(t);
  }, [body, loaded]);

  const save = async () => {
    if (!campaign && needsSetup(overview)) { onNeedSetup(); return; }
    setBusy('save'); setNote({ msg: '' });
    try {
      const out = { ...body };
      if (c.sequence.some((s) => s.channel === 'call') && (words != null || !variant)) {
        const { script } = await api('/followups/scripts', { method: 'POST', body: JSON.stringify({ group_id: group?.group_id || null, name: KIND[kind].label, purpose: kind, channel_type: 'voice', language: c.language, body: text, approve: true }) });
        out.script_group_id = script.group_id;
      }
      if (campaign) {
        await api(`/followups/rules/${campaign.id}`, { method: 'PUT', body: JSON.stringify(out) });
        onSaved('Saved');
      } else {
        const r = await api('/followups/rules', { method: 'POST', body: JSON.stringify(out) });
        await setReminder(r.campaign.id, true);
        onSaved(`${KIND[kind].label}: on`);
      }
    } catch (e) { setNote({ msg: e.message, bad: true }); setBusy(''); }
  };
  const tryIt = async () => {
    setBusy('try'); setNote({ msg: '' });
    try {
      await api('/followups/test', { method: 'POST', body: JSON.stringify({ channel: 'call', language: c.language, kind, script_id: variant?.id, voice_id: c.voice_id || null, voice_tier: c.voice_tier || 'standard' }) });
      setNote({ msg: overview.setup.mode === 'live' ? 'Calling your phone now.' : 'Practice call made. See it under History.' });
    } catch (e) { setNote({ msg: e.message, bad: true }); } finally { setBusy(''); }
  };
  const write = async () => {
    setBusy('write');
    try { const r = await api('/followups/scripts/draft', { method: 'POST', body: JSON.stringify({ purpose: KIND[kind].label, channel_type: 'voice', language: c.language }) }); setWords(r.text); } catch (e) { setNote({ msg: e.message, bad: true }); } finally { setBusy(''); }
  };

  const W = WHEN[kind];
  const before = new Set(c.config.before || []);
  const spoken = new Set([...(settings?.settings.languages?.voice || []), 'en', 'hi', c.language]);
  const languages = (settings?.languages || []).filter((l) => spoken.has(l.code)).map((l) => ({ value: l.code, label: l.native !== l.name ? `${l.name} · ${l.native}` : l.name }));
  const gym = settings?.settings.gym_display_name || brand?.gymName;
  const usesCall = c.sequence.some((s) => s.channel === 'call');

  return (
    <Sheet open onClose={onClose} title={c.name} sub={KIND[kind].hint}
      footer={loaded && (
        <div className="cm-foot">
          <button type="button" className="btn-primary flex-1" disabled={!!busy || (usesCall && !text.trim())} onClick={save}>{busy === 'save' ? 'Saving…' : campaign ? 'Save' : 'Turn on'}</button>
        </div>
      )}>
      {failed ? <p className="cm-err" role="alert">{failed.error.message}</p> : !loaded ? <Spinner label="Loading" /> : (
      <div className="space-y-6">
        <section>
          <h3 className="cm-label">How</h3>
          <div className="cm-choices" role="radiogroup" aria-label="How to reach them">
            {(main === 'agent' ? ['agent', 'call', 'whatsapp', 'sms'] : ['call', 'whatsapp', 'sms']).map((ch) => (
              <button key={ch} type="button" role="radio" aria-checked={main === ch} disabled={ready[ch] === false} className="cm-choice" onClick={() => main !== ch && pickHow(ch)}>
                <Icon name={CHANNEL[ch].icon} size={18} strokeWidth={1.8} style={{ color: `var(--m-${CHANNEL[ch].hue})` }} />
                <span><span className="cm-choice-t">{CHANNEL[ch].label}</span>{ready[ch] === false && <span className="cm-choice-s">Needs setup</span>}</span>
              </button>
            ))}
          </div>
          {(!ready.whatsapp || !ready.sms) && <p className="cm-help mt-2">{!ready.whatsapp && !ready.sms ? 'WhatsApp and SMS need' : ready.sms ? 'WhatsApp needs' : 'SMS needs'} a message approved first. <button type="button" className="cm-link" onClick={() => go('messages')}>Set up</button></p>}
          {(backup || canBackup) && main === 'call' && (
            <div className="cm-line"><span>If they don’t pick up, send {CHANNEL[backup || canBackup].label} too</span><Switch on={!!backup} label={`Also send ${CHANNEL[backup || canBackup].label}`} onChange={setBackup} /></div>
          )}
        </section>

        <section>
          <h3 className="cm-label">When</h3>
          <div className="flex flex-wrap gap-2">
            {W ? withCurrent(W.choices, c.config[W.key]).map((n) => <Pill key={n} on={c.config[W.key] === n} onClick={() => cfg({ [W.key]: n })}>{W.label(n)}</Pill>)
              : [...new Set([...BEFORE, ...before])].sort((a, b) => b - a).map((n) => (
                <Pill key={n} on={before.has(n)} onClick={() => { const next = new Set(before); if (next.has(n)) next.delete(n); else next.add(n); if (next.size) cfg({ before: [...next].sort((a, b) => b - a) }); }}>{beforeLabel(n)}</Pill>
              ))}
          </div>
          {kind === 'membership_ending' && (
            <div className="cm-line"><span>Keep reminding after it ends</span>
              <Switch on={(c.config.after_max ?? 0) > 0} label="Keep reminding after it ends" onChange={(on) => cfg({ after_max: on ? defaults.after_max : 0, after_every: c.config.after_every || defaults.after_every })} /></div>
          )}
        </section>

        <section>
          <h3 className="cm-label">What it says</h3>
          {main === 'agent' ? <p className="cm-help">This reminder is a two-way AI conversation. <button type="button" className="cm-link" onClick={() => go('voices')}>Change what it knows</button></p>
            : template ? (
              <>
                <p className="cm-said">{sample(template.body, gym)}</p>
                {(main === 'whatsapp' ? wa : sms).length > 1 && (
                  <div className="mt-2"><Select aria-label="Message" value={template.id} onChange={(v) => set(main === 'whatsapp' ? { template_group_id: v } : { sms_group_id: v })} options={(main === 'whatsapp' ? wa : sms).map((t) => ({ value: t.id, label: t.name }))} /></div>
                )}
              </>
            ) : (
              <>
                {editing ? (
                  <div className="space-y-2">
                    <textarea ref={box} className="input w-full cm-text" aria-label="What the call says" value={text} maxLength={900} onChange={(e) => setWords(e.target.value)} />
                    <PlaceholderChips placeholders={['name', 'gym', ...(kind === 'membership_ending' ? ['end_date', 'plan'] : kind === 'payment_due' ? ['amount_due'] : kind === 'missed_visits' ? ['days_absent'] : ['days_since_joining'])]} onPick={(p) => setWords(insertAtCursor(box.current, text, p))} />
                  </div>
                ) : <p className="cm-said">{text ? sample(text, gym) : 'Loading…'}</p>}
                <div className="cm-acts">
                  {editing
                    ? <><button type="button" className="btn btn-sm" disabled={!!busy} onClick={write}><Icon name="sparkle" size={14} /> {busy === 'write' ? 'Writing…' : 'Write it for me'}</button><button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>Done</button></>
                    : <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}><Icon name="note" size={14} /> Change words</button>}
                  {variant && words == null && !editing && overview.setup.mode !== 'off' && <button type="button" className="btn btn-sm" disabled={!!busy} onClick={tryIt}><Icon name="phone" size={14} /> {busy === 'try' ? 'Calling…' : 'Try it on my phone'}</button>}
                  {languages.length > 1 && <div className="cm-lang"><Select aria-label="Language of the call" value={c.language} onChange={(v) => { set({ language: v }); setWords(null); setEditing(false); }} options={languages} /></div>}
                </div>
              </>
            )}
        </section>

        {preview && <p className="cm-help" role="status">{preview.count > 0 ? <><b>{num(preview.count)} member{preview.count === 1 ? '' : 's'}</b> would hear from you today.</> : 'Nobody is due today.'}</p>}
        {note.msg && <p className={note.bad ? 'cm-err' : 'cm-help'} role={note.bad ? 'alert' : 'status'}>{note.msg}</p>}
      </div>
      )}
    </Sheet>
  );
}
