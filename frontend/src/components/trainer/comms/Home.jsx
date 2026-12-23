/**
 * AI REMINDERS -- everything a gym owner needs, on one screen.
 *
 * This used to be nine tabs (overview, campaigns, messages, voices,
 * members, call backs, history, plans, settings), and an owner had to
 * understand all of them before one member was reminded. Now it is three
 * questions, in order of what needs the owner:
 *
 *   Is it on?               one switch (or one button, before it is set up)
 *   Who wants to talk to me?  their name, Call, Done
 *   What do we remind about?  four ready-made reminders, a switch each
 *
 * Everything else still exists. What an owner opens now and then is a row
 * at the bottom; what only an expert needs is behind Advanced.
 */
import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { api } from '../../../api.js';
import { ErrorState, PageSkeleton, Toast } from '../../UI.jsx';
import Icon from '../../Icon.jsx';
import { CHANNEL, KIND, ModeBanner, PlatformBanner, Switch, Tile, num, useApi, when } from './shared.jsx';
import { balanceLeft, clock, daysText, emptyReminders, needsSetup } from './simple.js';
import { setReminder, startReminder } from './quick.js';
import SetupSheet from './SetupSheet.jsx';
import ReminderSheet from './ReminderSheet.jsx';

export function NavRow({ icon, tone, title, sub, value, warn, onClick }) {
  return (
    <button type="button" className="ws-row" onClick={onClick}>
      <Tile icon={icon} tone={tone} size={36} />
      <span className="ws-row-main"><span className="ws-row-title">{title}</span>{sub && <span className={`ws-row-sub${warn ? ' cm-warn' : ''}`}>{sub}</span>}</span>
      {value && <span className="ws-row-value">{value}</span>}
      <ChevronRight className="ws-row-chev" size={18} strokeWidth={2} aria-hidden="true" />
    </button>
  );
}

const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

export default function Home({ go }) {
  const ov = useApi('/followups/overview');
  const [sheet, setSheet] = useState(null);     // { setup, first } | { kind, campaign }
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState({ msg: '', tone: 'success' });
  if (ov.loading && !ov.data) return <PageSkeleton label="Loading AI reminders" />;
  if (ov.error && !ov.data) return <ErrorState error={ov.error} onRetry={ov.reload} />;
  const d = ov.data;
  const s = d.settings;
  const setup = needsSetup(d);
  const reload = () => ov.reload({ silent: true });
  const say = (msg, tone = 'success') => setToast({ msg, tone });

  const run = async (key, fn, done) => {
    setBusy(key);
    try { await fn(); reload(); if (done) say(done); } catch (e) { say(e.message, 'error'); } finally { setBusy(''); }
  };
  const power = (on) => (setup ? setSheet({ setup: true }) : run('all', () => api('/followups/settings', { method: 'PUT', body: JSON.stringify({ enabled: on }) }), on ? 'Reminders are on' : 'Reminders are off'));
  const flip = (kind, campaign, on) => {
    if (on && setup) return setSheet({ setup: true, first: kind });
    return run(campaign?.id || kind, async () => {
      if (campaign) return setReminder(campaign.id, on);
      const { defaults } = await api('/followups/rules');
      return startReminder(kind, { language: s.language, defaults, products: d.products, wallet: d.wallet });
    }, on ? `${KIND[kind].label}: on` : `${KIND[kind].label}: off`);
  };

  const left = balanceLeft(d.wallet);
  const empty = s.enabled ? emptyReminders(d.campaigns, d.wallet) : [];
  const reach = Math.max(d.reach.call, d.reach.sms, d.reach.whatsapp);
  const rows = Object.keys(KIND).flatMap((kind) => {
    const mine = d.campaigns.filter((c) => c.kind === kind);
    return mine.length ? mine.map((c) => ({ kind, campaign: c })) : [{ kind, campaign: null }];
  });
  const balance = [left.call && plural(left.call, 'call minute'), left.whatsapp && `${num(left.whatsapp)} WhatsApp`, left.sms && `${num(left.sms)} SMS`].filter(Boolean).join(' · ');
  const t = d.today;

  return (
    <div className="cm-home">
      <ModeBanner setup={d.setup} />
      <PlatformBanner platform={d.platform} />

      {setup ? (
        <section className="cm-start">
          <Tile icon="phone" tone="training" size={52} />
          <h2 className="cm-start-title">Let AI call your members for you</h2>
          <p className="cm-start-sub">It reminds them to renew, pay their fee or come back to the gym. If someone wants to talk to you, their name shows up here.</p>
          <button type="button" className="btn-primary" onClick={() => setSheet({ setup: true })}>Set up in 3 steps</button>
        </section>
      ) : (
        <section className="cm-hero">
          <div className="cm-hero-main">
            <h2 className="cm-hero-title">Reminders are {s.enabled ? 'on' : 'off'}</h2>
            <p className="cm-hero-sub">{s.enabled ? `Members hear from you ${daysText(s.days_mask)}, ${clock(s.window_start)} to ${clock(s.window_end)}.` : 'Nobody is contacted while this is off.'}</p>
            {s.enabled && (t.calls + t.messages > 0) && (
              <p className="cm-hero-today">Today: {[t.calls > 0 && `${plural(t.calls, 'call')}, ${num(t.connected)} answered`, t.messages > 0 && plural(t.messages, 'message'), t.responses > 0 && plural(t.responses, 'reply', 'replies')].filter(Boolean).join(' · ')}</p>
            )}
          </div>
          <Switch on={s.enabled} disabled={busy === 'all'} label="AI reminders" onChange={power} />
        </section>
      )}

      {empty.length > 0 && (
        <button type="button" className="cm-note cm-note--btn" data-tone="warn" onClick={() => go('plans')}>
          <Icon name="wallet" size={18} />
          <span><b>Your balance has run out.</b> {empty.length === 1 ? `“${empty[0].name}” is` : `${empty.length} reminders are`} waiting. Top up to carry on.</span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      )}

      {d.callbacks_open > 0 && <CallBacks total={d.callbacks_open} go={go} onDone={(msg, tone) => { say(msg, tone); reload(); }} />}

      <section className="ws-group-wrap">
        <h2 className="ws-group-title">Remind members about</h2>
        <div className="ws-group">
          {rows.map(({ kind, campaign: c }) => {
            const on = c?.status === 'active';
            return (
              <div key={c?.id || kind} className="ws-row cm-rem" data-off={!on}>
                <button type="button" className="cm-rem-open" aria-label={`Change ${c?.name || KIND[kind].label}`} onClick={() => setSheet({ kind, campaign: c })}>
                  <Tile icon={KIND[kind].icon} tone={KIND[kind].hue} size={36} />
                  <span className="ws-row-main">
                    <span className="ws-row-title">{c?.name || KIND[kind].label}</span>
                    <span className="ws-row-sub">{on ? c.sequence.map((x) => CHANNEL[x.channel].label).join(', then ') : KIND[kind].hint}</span>
                  </span>
                </button>
                <Switch on={on} disabled={busy === (c?.id || kind)} label={c?.name || KIND[kind].label} onChange={(v) => flip(kind, c, v)} />
              </div>
            );
          })}
        </div>
        <p className="cm-help px-1.5">Tap a reminder to change when it goes out or what it says.</p>
      </section>

      <section className="ws-group">
        <NavRow icon="wallet" tone="body" title="Balance" sub={balance || 'Nothing left'} warn={!balance} value="Top up" onClick={() => go('plans')} />
        <NavRow icon="users" tone="recovery" title="Who can be contacted" sub={`${num(reach)} of ${plural(d.reach.total, 'member')}`} onClick={() => go('members')} />
        <NavRow icon="clock" tone="strength" title="History" sub="Every call and message" onClick={() => go('history')} />
        <NavRow icon="settings" tone="training" title="Calling hours and language" sub={`${clock(s.window_start)} to ${clock(s.window_end)}`} onClick={() => go('settings')} />
        <NavRow icon="grid" tone="recovery" title="Advanced" sub="Voices, WhatsApp and SMS setup" onClick={() => go('advanced')} />
      </section>

      {sheet?.setup && <SetupSheet overview={d} first={sheet.first} onClose={() => { setSheet(null); reload(); }} onDone={() => { setSheet(null); reload(); say('Reminders are on'); }} />}
      {sheet?.kind && <ReminderSheet kind={sheet.kind} campaign={sheet.campaign} overview={d} go={go} onNeedSetup={() => setSheet({ setup: true, first: sheet.kind })} onClose={() => setSheet(null)} onSaved={(msg) => { setSheet(null); reload(); say(msg); }} />}
      {toast.msg && <Toast message={toast.msg} tone={toast.tone} onDone={() => setToast({ msg: '' })} />}
    </div>
  );
}

/** Members who asked, on a call or WhatsApp, to talk to a person. */
function CallBacks({ total, go, onDone }) {
  const c = useApi('/followups/callbacks');
  const [busy, setBusy] = useState('');
  const list = (c.data?.callbacks || []).slice(0, 4);
  const close = async (cb) => {
    setBusy(cb.id);
    try { await api(`/followups/callbacks/${cb.id}`, { method: 'PUT', body: JSON.stringify({ status: 'completed' }) }); c.reload({ silent: true }); onDone(`${cb.member_name}: done`); } catch (e) { onDone(e.message, 'error'); } finally { setBusy(''); }
  };
  if (!list.length) return null;
  return (
    <section className="ws-group-wrap">
      <h2 className="ws-group-title">Want to talk to you</h2>
      <div className="ws-group">
        {list.map((cb) => (
          <div key={cb.id} className="ws-row ws-row--static cm-cb">
            <span className="ws-row-main"><span className="ws-row-title">{cb.member_name}</span><span className="ws-row-sub">{cb.reason || KIND[cb.kind]?.label || 'Asked for a call'} · {when(cb.created_at)}</span></span>
            <span className="cm-cb-acts">
              {cb.phone && <a className="btn btn-sm" href={`tel:${cb.phone}`} aria-label={`Call ${cb.member_name}`}><Icon name="phone" size={14} /> Call</a>}
              <button type="button" className="btn btn-sm" disabled={busy === cb.id} aria-label={`Done with ${cb.member_name}`} onClick={() => close(cb)}>Done</button>
            </span>
          </div>
        ))}
        {total > list.length && <button type="button" className="ws-row ws-row--nav cm-all" onClick={() => go('callbacks')}>See all {num(total)}</button>}
      </div>
    </section>
  );
}
