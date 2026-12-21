/**
 * HOME -- the next step to take, what happened today, and the reminders
 * that are running. Kept short on purpose: everything else is a tab away.
 */
import { useState } from 'react';
import { api } from '../../../api.js';
import { Card, ErrorState, PageSkeleton, Toast } from '../../UI.jsx';
import Icon from '../../Icon.jsx';
import { CHANNEL, KIND, Tag, Tile, SectionHead, num, useApi, useOptimistic } from './shared.jsx';

export function ModeBanner({ setup }) {
  if (!setup || setup.mode === 'live') return null;
  const test = setup.mode === 'test';
  return (
    <div className="rounded-2xl p-4 flex gap-3 items-start" style={{ background: test ? 'var(--m-training-bg)' : 'var(--m-strength-bg)', border: '1px solid var(--line)' }} role="status">
      <Icon name={test ? 'sparkle' : 'clock'} size={18} style={{ color: test ? 'var(--m-training)' : 'var(--m-strength)', marginTop: 2 }} />
      <div className="text-[14px]" style={{ color: 'var(--ink)' }}>
        {test
          ? <><b>Test mode.</b> Calls and messages are simulated. Nothing reaches a real phone.</>
          : <><b>Not live yet.</b> You can set everything up now. Sending starts once Barbell connects the phone and WhatsApp providers.</>}
      </div>
    </div>
  );
}

const CHANNEL_NAMES = { call: 'voice calls', agent: 'AI conversations', sms: 'SMS', whatsapp: 'WhatsApp' };

/** Barbell paused sending for every gym (or one channel) from the admin console. */
export function PlatformBanner({ platform }) {
  if (!platform || (!platform.paused && !platform.channels?.length)) return null;
  const what = platform.paused ? 'all automated calls and messages' : platform.channels.map((c) => CHANNEL_NAMES[c] || c).join(', ');
  return (
    <div className="rounded-2xl p-4 flex gap-3 items-start" style={{ background: 'var(--m-strength-bg)', border: '1px solid var(--line)' }} role="status">
      <Icon name="clock" size={18} style={{ color: 'var(--m-strength)', marginTop: 2 }} />
      <div className="text-[14px]" style={{ color: 'var(--ink)' }}>
        <b>Paused by Barbell.</b> Sending {what} is on hold for all gyms. Your campaigns, settings and balance are kept.
      </div>
    </div>
  );
}

export default function Overview({ go }) {
  const { data, loading, error, reload } = useApi('/followups/overview');
  const [toast, setToast] = useState('');
  const [over, optimistic] = useOptimistic();
  if (loading) return <PageSkeleton label="Loading AI Communication" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const d = data;
  const statusOf = (c) => over[c.id] || c.status;

  // The switch moves at once; the server catches up behind it.
  const toggle = (c) => {
    const next = statusOf(c) === 'active' ? 'paused' : 'active';
    optimistic(c.id, next, async () => {
      await api(`/followups/rules/${c.id}/status`, { method: 'POST', body: JSON.stringify({ status: next }) });
      await reload();
    }).catch((e) => {
      setToast(e.message);
      if (/compliance|checklist/i.test(e.message)) go('settings');
    });
  };

  const s = d.settings;
  const test = d.setup?.mode === 'test';
  const waReady = !!s.whatsapp_connected || test;
  const feeOn = d.campaigns.some((c) => c.kind === 'payment_due' && statusOf(c) === 'active');
  // Four steps, in the order an owner does them. WhatsApp reminders are
  // included in the plan, so buying comes later, not first.
  const steps = [
    { done: waReady, label: test ? 'Connect your WhatsApp (not needed in test mode)' : 'Connect your WhatsApp and add your UPI id', tab: 'settings' },
    { done: d.reach.whatsapp > 0, label: 'Mark which members agreed to get WhatsApp messages', tab: 'members' },
    { done: feeOn, label: 'Turn on fee reminders', tab: 'campaigns' },
    { done: !!s.compliance?.accepted_terms && s.enabled, label: 'Confirm the checklist and switch on', tab: 'settings' },
  ];
  const next = steps.find((x) => !x.done);
  const included = d.included || null;

  return (
    <div className="space-y-6">
      <ModeBanner setup={d.setup} />
      <PlatformBanner platform={d.platform} />

      {next ? (
        <Card className="p-5">
          <SectionHead title="Get started" action={<span className="text-[13px]" style={{ color: 'var(--mute)' }}>{steps.filter((x) => x.done).length} of {steps.length} done</span>} />
          <ol className="space-y-1">
            {steps.map((x, i) => (
              <li key={x.label}>
                <button type="button" onClick={() => go(x.tab)} className="w-full flex items-center gap-3 py-2.5 text-left rounded-xl">
                  <span className="w-7 h-7 rounded-full grid place-items-center text-[13px] font-bold shrink-0"
                    style={x.done ? { background: 'var(--m-body-bg)', color: 'var(--m-body)' } : { background: 'rgb(var(--tint-rgb) / .07)', color: 'var(--mute)' }}>
                    {x.done ? <Icon name="check" size={14} /> : i + 1}
                  </span>
                  <span className="flex-1 text-[15px]" style={{ color: x.done ? 'var(--mute)' : 'var(--ink)', textDecoration: x.done ? 'line-through' : 'none', fontWeight: x === next ? 600 : 400 }}>{x.label}</span>
                  {x === next && <span className="btn-primary btn-sm">Do this</span>}
                </button>
              </li>
            ))}
          </ol>
        </Card>
      ) : (
        <Card className="p-5 flex items-center gap-3">
          <Tile icon="check" tone="body" size={40} />
          <div>
            <div className="font-semibold text-[17px]" style={{ color: 'var(--ink)' }}>Reminders are running</div>
            <div className="text-[14px]" style={{ color: 'var(--mute)' }}>{d.in_hours ? 'Sending now, inside your hours.' : 'Paused until your sending hours start again.'}</div>
          </div>
        </Card>
      )}

      <section>
        <SectionHead title="Today" />
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
          <TodayTile icon="chat" tone="body" label="Reminders delivered" value={d.today.delivered} sub={`${num(d.today.messages)} sent${d.today.calls ? ` · ${num(d.today.connected)} calls answered` : ''}`} />
          <TodayTile icon="check" tone="recovery" label="Members replied" value={d.today.responses} sub={d.today.queued ? `${d.today.queued} still to send` : 'Replies and button taps'} />
          <button type="button" className="text-left col-span-2 lg:col-span-1" onClick={() => go('callbacks')}>
            <TodayTile icon="bell" tone="energy" label="Call these members back" value={d.callbacks_open} sub="They asked for a person, or said they paid" />
          </button>
        </div>
      </section>

      <section>
        <SectionHead title="Your reminders" action={<button type="button" className="btn btn-sm" onClick={() => go('campaigns')}>{d.campaigns.length ? 'Edit' : '+ Add'}</button>} />
        {d.campaigns.length === 0 ? (
          <Card className="p-5 text-[15px]" style={{ color: 'var(--mute)' }}>
            None yet. Start with <b style={{ color: 'var(--ink)' }}>Fees due</b>: members get a WhatsApp with a Pay now button until they pay.
          </Card>
        ) : (
          <Card className="divide-y" style={{ '--tw-divide-opacity': 1 }}>
            {d.campaigns.map((c) => (
              <div key={c.id} className="flex items-center gap-3 p-4" style={{ borderColor: 'var(--line)' }}>
                <Tile icon={KIND[c.kind].icon} tone={KIND[c.kind].hue} size={40} />
                <button type="button" className="flex-1 min-w-0 text-left" onClick={() => go('campaigns')}>
                  <div className="font-semibold truncate" style={{ color: 'var(--ink)' }}>{c.name}</div>
                  <div className="text-[13px] truncate" style={{ color: 'var(--mute)' }}>{c.sequence.map((x) => CHANNEL[x.channel].short).join(' → ')} · {c.schedule}</div>
                </button>
                <button type="button" role="switch" aria-checked={statusOf(c) === 'active'} aria-label={`${c.name} ${statusOf(c) === 'active' ? 'on' : 'off'}`}
                  disabled={!!over[c.id]} data-busy={!!over[c.id]} onClick={() => toggle(c)} className="cm-switch" data-on={statusOf(c) === 'active'} />
              </div>
            ))}
          </Card>
        )}
      </section>

      <Card className="p-4 text-[14px] space-y-3" style={{ color: 'var(--mute)' }}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <span>
            {included?.limit
              ? <><b className="tabular-nums" style={{ color: 'var(--ink)' }}>{num(included.used)} of {num(included.limit)}</b> free WhatsApp reminders used this month.</>
              : 'Your packs and usage are in Plans & usage.'}
          </span>
          <button type="button" className="btn btn-sm" onClick={() => go('plans')}>Plans & usage</button>
        </div>
        {/* Who can be reached, on every channel, in one line. */}
        <button type="button" className="w-full text-left flex items-center gap-x-4 gap-y-1.5 flex-wrap pt-3" style={{ borderTop: '1px solid var(--line)' }} onClick={() => go('members')}
          aria-label="Who you can reach. Open Members">
          <span style={{ color: 'var(--ink)', fontWeight: 600 }}>Can reach</span>
          {[['whatsapp', 'WhatsApp'], ['call', 'Calls'], ['sms', 'SMS']].map(([k, label]) => (
            <span key={k} className="tabular-nums">{label} <b style={{ color: 'var(--ink)' }}>{num(d.reach[k])}</b>/{num(d.reach.total)}</span>
          ))}
          {d.reach.no_permission > 0 && <Tag tone="warn">{num(d.reach.no_permission)} need permission</Tag>}
          {d.reach.opted_out > 0 && <Tag>{num(d.reach.opted_out)} asked to stop</Tag>}
          {d.reach.no_phone > 0 && <Tag>{num(d.reach.no_phone)} no mobile number</Tag>}
        </button>
      </Card>
      {toast && <Toast message={toast} tone="error" onDone={() => setToast('')} />}
    </div>
  );
}

function TodayTile({ icon, tone, label, value, sub }) {
  return (
    <Card className="p-4 h-full">
      <div className="flex items-center gap-2.5">
        <Tile icon={icon} tone={tone} size={32} />
        <div className="text-[13px] leading-tight" style={{ color: 'var(--mute)' }}>{label}</div>
      </div>
      <div className="text-[26px] font-bold tabular-nums mt-2" style={{ color: 'var(--ink)' }}>{num(value)}</div>
      <div className="text-[13px]" style={{ color: 'var(--mute)' }}>{sub}</div>
    </Card>
  );
}
