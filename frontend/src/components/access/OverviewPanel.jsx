/**
 * OVERVIEW -- is it working, and what needs doing. Everything here leads to
 * the section that deals with it; nothing is configured on this screen.
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Empty } from '../UI.jsx';
import { Pill, Label, Loading, LoadError, When, DEVICE_STATE } from './shared.jsx';
import { ScanRow } from './AttendancePanel.jsx';

const REFRESH_MS = 20_000;

function Tile({ label, value, sub, onClick, tone }) {
  return (
    <button type="button" className="card p-4 text-left w-full" onClick={onClick} style={{ minHeight: 92 }}>
      <div className="text-[12.5px]" style={{ color: 'var(--mute)' }}>{label}</div>
      <div className="text-[26px] font-black tabular-nums leading-tight" style={{ color: tone || 'var(--ink)' }}>{value}</div>
      <div className="text-[12px]" style={{ color: 'var(--mute)' }}>{sub}</div>
    </button>
  );
}

export default function OverviewPanel({ go, can, onAddDevice }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const [o, e] = await Promise.all([api('/admin/access/overview'), api('/admin/access/events?limit=6')]);
      setData({ ...o, recent: e.events || [] });
      setError('');
    } catch (e) { setError(e.message || 'Could not load the overview.'); }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  // A failed refresh keeps the last good numbers on screen and says so.
  if (error && !data) return <LoadError message={error} onRetry={load} />;
  if (!data) return <Loading />;
  const { devices, members, today, warnings, recent } = data;

  if (!devices.total && !warnings.length) {
    return (
      <Empty icon="shield" title="No device connected yet"
             hint={can.connect ? 'Connect your fingerprint, face or card machine and members are marked present when they scan.'
               : 'Ask the gym owner to connect the fingerprint, face or card machine.'}
             action={can.connect ? <button className="btn btn-primary" onClick={onAddDevice}>Add a device</button> : null} />
    );
  }
  return (
    <div className="space-y-4">
      {error && <div className="text-[12.5px]" role="alert" style={{ color: 'var(--warn)' }}>Could not refresh. Showing the last numbers.</div>}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile label="Devices online" value={`${devices.online} of ${devices.total}`} sub={devices.offline ? `${devices.offline} not online` : 'All working'}
              tone={devices.offline ? 'var(--warn)' : undefined} onClick={() => go('devices')} />
        <Tile label="Members mapped" value={members.mapped} sub={members.unmapped ? `${members.unmapped} not mapped` : 'Everyone is mapped'} onClick={() => go('members')} />
        <Tile label="Present today" value={today.present} sub={`${today.inside} inside now`} onClick={() => go('attendance')} />
        <Tile label="Scans today" value={today.entries + today.exits} sub={`${today.entries} in, ${today.exits} out${today.unmapped ? `, ${today.unmapped} not mapped` : ''}`} onClick={() => go('attendance')} />
      </div>

      {warnings.length > 0 && (
        <section aria-label="Needs attention" className="card" style={{ padding: 0 }}>
          <div className="px-4 pt-4"><Label>Needs attention</Label></div>
          {warnings.map((w) => (
            <div key={w.key} className="px-4 py-3 flex items-center gap-3" style={{ borderTop: '1px solid var(--line)' }}>
              <span className="rounded-full shrink-0" aria-hidden="true" style={{ width: 8, height: 8, background: w.level === 'info' ? 'var(--faint)' : 'var(--warn)' }} />
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold" style={{ color: 'var(--ink)' }}>{w.title}</div>
                <div className="text-[13px] leading-snug" style={{ color: 'var(--mute)' }}>{w.detail}</div>
              </div>
              <button className="btn btn-sm shrink-0" onClick={() => go(w.key === 'unmatched' ? 'attendance' : w.section, w.key === 'unmatched' ? { status: 'UNMATCHED' } : undefined)}>View</button>
            </div>
          ))}
        </section>
      )}

      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <section aria-label="Devices" className="card" style={{ padding: 0 }}>
          <div className="px-4 pt-4"><Label right={<button className="btn-ghost btn-sm" onClick={() => go('devices')}>All devices</button>}>Devices</Label></div>
          {devices.list.slice(0, 5).map((d) => {
            const s = DEVICE_STATE[d.health.state];
            return (
              <div key={d.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2" style={{ borderTop: '1px solid var(--line)' }}>
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--ink)' }}>{d.name}</div>
                  <div className="text-[12.5px]" style={{ color: 'var(--mute)' }}>Last scan <When at={d.lastEventAt} fallback="none yet" /></div>
                </div>
                <Pill tone={s.tone}>{s.label}</Pill>
              </div>
            );
          })}
        </section>
        <section aria-label="Recent scans" className="card" style={{ padding: 0 }}>
          <div className="px-4 pt-4"><Label right={<button className="btn-ghost btn-sm" onClick={() => go('attendance')}>All scans</button>}>Recent scans</Label></div>
          {recent.length === 0
            ? <div className="px-4 pb-4 text-[13px]" style={{ color: 'var(--mute)' }}>No scans yet. The first one appears here within seconds.</div>
            : recent.map((e) => <ScanRow key={e.id} e={e} compact />)}
        </section>
      </div>
    </div>
  );
}
