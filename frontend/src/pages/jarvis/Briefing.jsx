/**
 * THE MORNING BRIEFING -- what needs the owner today, at the top of the
 * Jarvis page, and how it reaches them every morning (WhatsApp from the
 * gym's own line, or here in the app).
 *
 * The numbers come from the server (GET /api/jarvis/briefing), read
 * through the same routes as the rest of the app. Each line opens the list
 * behind it by asking Jarvis. When the briefing can't go to WhatsApp, the
 * settings say exactly why, and what would fix it.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import JIcon from './icons.jsx';
import Icon from '../../components/Icon.jsx';

const TIMES = Array.from({ length: 16 }, (_, i) => `${String(5 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
export function timeText(t) {
  const h = Number(String(t).slice(0, 2));
  const m = String(t).slice(3);
  return `${h % 12 || 12}${m === '00' ? '' : `:${m}`} ${h < 12 ? 'am' : 'pm'}`;
}

function useBriefing() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setError(''); setData(await api('/jarvis/briefing')); } catch (e) { setError(e.message || 'Could not load the briefing.'); }
  }, []);
  useEffect(() => { load(); }, [load]);
  return { data, error, load, setData };
}

function howItComes(d) {
  const s = d.setting;
  if (!s.on) return 'Get this every morning on WhatsApp';
  if (s.via === 'app') return `Ready here every morning from ${timeText(s.time)}`;
  if (d.whatsapp.canSend) return `On your WhatsApp every morning at ${timeText(s.time)}`;
  return `Every morning at ${timeText(s.time)} · not on WhatsApp yet`;
}

/** The card: one line per thing that needs the owner, each opening its list. */
export function BriefingCard({ onAsk, onSettings, disabled }) {
  const { data } = useBriefing();
  if (!data?.card?.rows?.length) return null;
  const { card } = data;
  return (
    <section className="jv-brief" aria-label="Today's briefing">
      <header className="jv-brief-head">
        <span className="jv-brief-mark" aria-hidden="true"><Icon name="sparkle" size={16} strokeWidth={2} /></span>
        <div className="jv-brief-titles">
          <h2 className="jv-brief-title">{card.greeting} Here&rsquo;s today.</h2>
          <button type="button" className="jv-brief-how" onClick={onSettings}>{howItComes(data)}</button>
        </div>
      </header>
      <div className="jv-brief-rows" role="list">
        {card.rows.map((r) => (
          <button key={r.key} type="button" role="listitem" className={`jv-brief-row${r.count === 0 ? ' is-clear' : ''}`} onClick={() => onAsk(r.ask)} disabled={disabled}>
            {r.count !== null && r.count !== undefined && <span className="jv-brief-count" aria-hidden="true">{r.count}</span>}
            <span className="jv-brief-text">
              <span className="jv-brief-line">{r.title}</span>
              {r.sub && <span className="jv-brief-sub">{r.sub}</span>}
            </span>
            <JIcon name="open" size={14} />
          </button>
        ))}
      </div>
      {card.missing?.length > 0 && <p className="jv-brief-note">Couldn&rsquo;t read: {card.missing.join(', ')}.</p>}
    </section>
  );
}

/** When and where the briefing comes, and whether WhatsApp can take it. */
export function BriefingSettings() {
  const { data, error, load, setData } = useBriefing();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  if (error && !data) return <p className="jv-set-sub" role="alert">{error}</p>;
  if (!data) return <p className="jv-set-sub">Loading…</p>;
  const s = data.setting;
  const w = data.whatsapp;

  const save = async (patch) => {
    setBusy(true); setNote('');
    try {
      const next = { on: s.on, time: s.time, via: s.via, language: s.language, ...patch };
      const r = await api('/jarvis/briefing/settings', { method: 'PUT', body: JSON.stringify(next) });
      setData((d) => ({ ...d, setting: r.setting }));
      await load();
    } catch (e) { setNote(e.message || 'Could not save.'); } finally { setBusy(false); }
  };
  const approve = async () => {
    setBusy(true); setNote('');
    try {
      const r = await api('/jarvis/briefing/template', { method: 'POST', body: JSON.stringify({ language: s.language }) });
      setNote(r.template.status === 'approved' ? (w.mode === 'test' ? "Test mode: WhatsApp's approval was simulated." : 'WhatsApp approved the briefing message.') : r.template.status === 'pending' ? 'Sent to WhatsApp for approval. That takes from a few minutes to a day.' : `WhatsApp: ${r.template.status}${r.template.reason ? ` (${r.template.reason})` : ''}.`);
      await load();
    } catch (e) { setNote(e.message || 'Could not ask WhatsApp.'); } finally { setBusy(false); }
  };
  const sendNow = async () => {
    setBusy(true); setNote('');
    try {
      const r = await api('/jarvis/briefing/send', { method: 'POST', body: '{}' });
      setNote(r.job.simulated ? "Test mode: simulated, not really sent." : ['failed', 'skipped'].includes(r.job.status) ? `It didn't go: ${r.job.error || 'WhatsApp did not take it'}.` : `Sent to your WhatsApp, number ending ${w.phoneEnd}.`);
      await load();
    } catch (e) { setNote(e.message || 'Could not send it.'); } finally { setBusy(false); }
  };
  const canAsk = w.mode !== 'off' && (!w.template || ['draft', 'rejected'].includes(w.template.status)) && /approval|turned/.test(w.why || '');
  const times = TIMES.includes(s.time) ? TIMES : [...TIMES, s.time].sort();

  return (
    <div className="jv-voice-set">
      <label className="jv-set-row">
        <span className="jv-set-text">
          <span className="jv-set-title">Morning briefing</span>
          <span className="jv-set-sub">Memberships ending, money due, enquiries to call, members not seen in a week, and yesterday&rsquo;s money and check-ins. Read from your gym&rsquo;s own data; it never changes anything.</span>
        </span>
        <input type="checkbox" className="jv-switch" checked={s.on} disabled={busy} onChange={(e) => save({ on: e.target.checked })} />
      </label>
      {s.on && (
        <>
          <label className="jv-set-field">
            <span className="jv-set-title">Time</span>
            <select className="jv-select" value={s.time} disabled={busy} onChange={(e) => save({ time: e.target.value })}>
              {times.map((t) => <option key={t} value={t}>{timeText(t)}</option>)}
            </select>
          </label>
          <label className="jv-set-field">
            <span className="jv-set-title">Where</span>
            <select className="jv-select" value={s.via} disabled={busy} onChange={(e) => save({ via: e.target.value })}>
              <option value="whatsapp">On my WhatsApp</option>
              <option value="app">Here in the app only</option>
            </select>
          </label>
          {s.via === 'whatsapp' && (
            <label className="jv-set-field">
              <span className="jv-set-title">Language</span>
              <select className="jv-select" value={s.language} disabled={busy} onChange={(e) => save({ language: e.target.value })}>
                <option value="en">English</option>
                <option value="hi">Hindi</option>
              </select>
            </label>
          )}
          {s.via === 'whatsapp' && (w.canSend ? (
            <p className="jv-set-hint" role="note">
              Goes to your number ending {w.phoneEnd} from the gym&rsquo;s WhatsApp line{w.mode === 'test' ? ' (test mode: simulated)' : ''}. One WhatsApp message a day from your AI Communication balance.
              {data.sentToday && <> Today&rsquo;s: {data.sentToday.status}.</>}
            </p>
          ) : (
            <p className="jv-set-hint" role="note"><strong>Not on WhatsApp yet:</strong> {w.why}. Until then it&rsquo;s at the top of this page every morning.</p>
          ))}
          {s.via === 'whatsapp' && canAsk && (
            <button type="button" className="btn-secondary jv-test-voice" onClick={approve} disabled={busy}>Ask WhatsApp to approve the briefing message</button>
          )}
          {s.via === 'whatsapp' && w.canSend && (
            <button type="button" className="btn-secondary jv-test-voice" onClick={sendNow} disabled={busy}><JIcon name="send" size={15} /> Send me today&rsquo;s now</button>
          )}
        </>
      )}
      {note && <p className="jv-set-sub" role="status">{note}</p>}
      <p className="jv-set-sub">Or just say it: &ldquo;send me a morning briefing on WhatsApp at 8&rdquo;, &ldquo;stop the morning briefing&rdquo;.</p>
    </div>
  );
}
