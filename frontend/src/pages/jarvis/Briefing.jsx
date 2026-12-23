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
import { Button } from '../../components/UI.jsx';
import Select from '../../components/Select.jsx';
import Switch from '../../components/trainer/Switch.jsx';
import JIcon from './icons.jsx';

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
  if (!s.on) return 'Get this every morning';
  if (s.via === 'app' || !d.whatsapp.canSend) return `Every morning at ${timeText(s.time)}`;
  return `On WhatsApp at ${timeText(s.time)}`;
}

/** The card: a row for each thing that needs the owner, opening its list;
 *  whatever is fine is said in one line, not counted out as zeros. */
export function BriefingCard({ onAsk, onSettings, disabled }) {
  const { data } = useBriefing();
  if (!data?.card?.rows?.length) return null;
  const { card } = data;
  const todo = card.rows.filter((r) => r.count > 0);
  const fine = card.rows.filter((r) => !(r.count > 0)).map((r) => r.title);
  return (
    <section className="jv-today" aria-label="Today's briefing">
      <div className="jv-today-head">
        <h2 className="jv-label">Today</h2>
        <button type="button" className="jv-text-btn" onClick={onSettings}>{howItComes(data)}</button>
      </div>
      {todo.length > 0 && (
        <ul className="jv-rows">
          {todo.map((r) => (
            <li key={r.key}>
              <button type="button" className="jv-row" onClick={() => onAsk(r.ask)} disabled={disabled}>
                <span className="jv-row-main">
                  <span className="jv-row-title">{r.title}</span>
                  {r.sub && <span className="jv-row-sub">{r.sub}</span>}
                </span>
                <JIcon name="next" size={16} className="jv-row-go" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {fine.length > 0 && <p className="jv-today-fine">{fine.join('. ')}.</p>}
      {card.missing?.length > 0 && <p className="jv-note is-warn">Couldn&rsquo;t read: {card.missing.join(', ')}.</p>}
    </section>
  );
}

/** When and where the briefing comes, and whether WhatsApp can take it. */
export function BriefingSettings() {
  const { data, error, load, setData } = useBriefing();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  if (error && !data) return <p className="jv-note is-bad" role="alert">{error}</p>;
  if (!data) return <p className="jv-note">Loading…</p>;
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
    <div className="jv-stack">
      <div className="jv-set">
        <div className="jv-set-row">
          <span className="jv-row-main">
            <span className="jv-row-title" id="jv-brief-on">Every morning</span>
            <span className="jv-row-sub">Memberships ending, money due, enquiries to call, members not seen in a week, and yesterday&rsquo;s money and check-ins.</span>
          </span>
          <Switch labelledBy="jv-brief-on" on={s.on} disabled={busy} onChange={(on) => save({ on })} />
        </div>
        {s.on && (
          <>
            <div className="jv-set-row">
              <span className="jv-row-title">Time</span>
              <Select aria-label="Time" value={s.time} disabled={busy} onChange={(time) => save({ time })} options={times.map((t) => ({ value: t, label: timeText(t) }))} />
            </div>
            <div className="jv-set-row">
              <span className="jv-row-title">Where</span>
              <Select aria-label="Where" value={s.via} disabled={busy} onChange={(via) => save({ via })} options={[{ value: 'whatsapp', label: 'On my WhatsApp' }, { value: 'app', label: 'Here in the app' }]} />
            </div>
            {s.via === 'whatsapp' && (
              <div className="jv-set-row">
                <span className="jv-row-title">Language</span>
                <Select aria-label="Language" value={s.language} disabled={busy} onChange={(language) => save({ language })} options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'Hindi' }]} />
              </div>
            )}
          </>
        )}
      </div>
      {s.on && s.via === 'whatsapp' && (w.canSend ? (
        <p className="jv-note" role="note">
          Goes to your number ending {w.phoneEnd} from the gym&rsquo;s WhatsApp line{w.mode === 'test' ? ' (test mode: simulated)' : ''}. It uses one WhatsApp message a day from your AI reminders balance.
          {data.sentToday && <> Today&rsquo;s: {data.sentToday.status}.</>}
        </p>
      ) : (
        <p className="jv-warn" role="note"><JIcon name="alert" size={17} /> <span>Not on WhatsApp yet: {w.why}. Until then it&rsquo;s on this page every morning.</span></p>
      ))}
      {s.on && s.via === 'whatsapp' && (canAsk || w.canSend) && (
        <div className="jv-actions">
          {canAsk && <Button variant="secondary" onClick={approve} disabled={busy}>Ask WhatsApp to approve the message</Button>}
          {w.canSend && <Button variant="secondary" onClick={sendNow} disabled={busy}>Send me today&rsquo;s now</Button>}
        </div>
      )}
      {note && <p className="jv-note" role="status">{note}</p>}
      <p className="jv-note">Or just say it: &ldquo;send me a morning briefing on WhatsApp at 8&rdquo;, &ldquo;stop the morning briefing&rdquo;.</p>
    </div>
  );
}
