import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { useQueryAction } from '../../components/trainer/useQueryAction.js';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { useFetch, GOAL_LABEL, STATUS_META, kg1 } from '../../utils.js';
import { ErrorState, Empty, Modal, StatusChip, PageSkeleton, Avatar, Card } from '../../components/UI.jsx';
import Chips from '../../components/trainer/Chips.jsx';
import Select from '../../components/Select.jsx';
import { PASSWORD_MIN_LENGTH } from '../../passwordPolicy.js';

// "24 Oct" from an ISO date; anything that is not one is shown as it is.
const shortDay = (v) => {
  if (!v) return '—';
  if (!/^\d{4}-\d\d-\d\d/.test(String(v))) return v;
  return new Date(`${String(v).slice(0, 10)}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

const STATUS_FILTERS = ['ALL', 'ON_TRACK', 'NEEDS_ATTENTION', 'AT_RISK', 'INACTIVE'];


/** MEMBERSHIP, IN WORDS. The roster showed how someone was TRAINING and
 *  nothing about whether they were paid up -- the first thing an owner
 *  scans for. "No membership" is stated rather than left blank, because
 *  blank reads as a loading bug and is genuinely different from lapsed. */
function MembershipPill({ membership }) {
  if (!membership) {
    return <span style={{ fontSize: 13.5, color: 'var(--faint)' }}>No membership</span>;
  }
  const owing = ['pending', 'overdue', 'failed'].includes(membership.paymentStatus);
  const days = membership.endDate
    ? Math.round((Date.parse(`${membership.endDate}T00:00:00Z`) - Date.now()) / 86400000)
    : null;

  /* THE END DATE WINS OVER THE STATUS COLUMN.
     Nothing in this app expires a subscription on a schedule, so rows sit
     at status 'active' long after they have run out -- the seed has one
     that ended in April still marked active. Trusting the column would
     print "Active" in green next to a membership five months dead, which
     is the single most expensive thing this pill could get wrong. The
     date is a fact; the column is a stale opinion. */
  const lapsed = membership.status === 'active' && days != null && days < 0;
  const expiring = membership.status === 'active' && days != null && days >= 0 && days <= 30;

  const tone = owing || lapsed ? 'var(--bad)'
    : expiring ? 'var(--warn)'
      : membership.status === 'active' ? 'var(--good)' : 'var(--mute)';
  const label = owing
    ? 'Not paid'
    : lapsed ? 'Ended'
      : expiring ? days === 0 ? 'Ends today' : `Ends in ${days} day${days === 1 ? '' : 's'}`
        : membership.status.charAt(0).toUpperCase() + membership.status.slice(1);

  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: tone }} aria-hidden="true" />
      <span className="font-semibold" style={{ fontSize: 13.5, color: tone }}>{label}</span>
    </span>
  );
}

export default function Clients() {
  const { isOwner } = useAuth();
  const { data, loading, error, reload } = useFetch(() => api('/clients'), [], { keep: '/clients' });
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('ALL');
  const [sort, setSort] = useState('status');
  const [trainerId, setTrainerId] = useState('ALL');
  const [money, setMoney] = useState('ALL');
  const [showFilters, setShowFilters] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  useQueryAction('new', () => setCreateOpen(true));
  /* Home's to-do rows land on the roster already filtered: "Renew" opens
     the memberships ending soon (?money=EXPIRING), "See them" the inactive
     clients (?status=INACTIVE). Unknown values are ignored. */
  useQueryAction('status', (v) => { if (STATUS_FILTERS.includes(v)) setStatus(v); });
  useQueryAction('money', (v) => { if (['ALL', 'OWING', 'EXPIRING', 'NONE'].includes(v)) setMoney(v); });

  /* The trainers who actually have clients here, built from the roster
     rather than fetched -- a filter listing coaches with nobody assigned
     is four options that all return an empty list. */
  const trainerOptions = useMemo(() => {
    const seen = new Map();
    for (const c of data?.clients || []) {
      if (c.trainerId && c.trainerName && !seen.has(c.trainerId)) seen.set(c.trainerId, c.trainerName);
    }
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [data]);

  /* THE SORT CONTROL DID NOTHING. `sort` was declared and bound to the
     select, and then never read -- this memo filtered and returned, so
     picking "Sort: Adherence" re-rendered the identical list. Four dead
     options on a roster screen, which is exactly where a trainer needs
     to ask "who is slipping" and sort by adherence to find out.

     Status order is by urgency, not alphabet: at-risk first, because the
     point of the default view is what needs doing. Nulls always sort to
     the END regardless of direction -- a client with no adherence data
     is not the worst performer, they are unmeasured, and letting them
     occupy the top of an ascending sort buries the people who actually
     need attention. */
  const filtered = useMemo(() => {
    let rows = data?.clients || [];
    // Email too: half of finding a client is having their address from a
    // payment or a message, not their exact spelling.
    if (q) {
      const needle = q.toLowerCase();
      rows = rows.filter((c) => (c.name || '').toLowerCase().includes(needle)
        || (c.email || '').toLowerCase().includes(needle));
    }
    if (status !== 'ALL') rows = rows.filter((c) => c.status === status);
    if (trainerId !== 'ALL') {
      rows = trainerId === 'NONE'
        ? rows.filter((c) => !c.trainerId)
        : rows.filter((c) => c.trainerId === trainerId);
    }
    if (money !== 'ALL') {
      rows = rows.filter((c) => {
        const m = c.membership;
        if (money === 'NONE') return !m;
        if (!m) return false;
        if (money === 'OWING') {
          if (['pending', 'overdue', 'failed'].includes(m.paymentStatus)) return true;
          // A membership past its end date is money to collect too, even
          // when the row still claims to be active -- see MembershipPill.
          return m.status === 'active' && m.endDate
            && Date.parse(`${m.endDate}T00:00:00Z`) < Date.now();
        }
        if (money === 'EXPIRING') {
          if (m.status !== 'active' || !m.endDate) return false;
          const days = (Date.parse(`${m.endDate}T00:00:00Z`) - Date.now()) / 86400000;
          return days >= 0 && days <= 30;
        }
        return true;
      });
    }

    const URGENCY = { AT_RISK: 0, NEEDS_ATTENTION: 1, ON_TRACK: 2, INACTIVE: 3, NO_ACCOUNT: 4 };
    const nullsLast = (a, b, pick, dir = 1) => {
      const x = pick(a); const y = pick(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (x - y) * dir;
    };

    const out = [...rows];
    if (sort === 'name') {
      out.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    } else if (sort === 'adherence') {
      // Ascending: the people slipping are the ones worth looking at.
      out.sort((a, b) => nullsLast(a, b, (c) => c.adherence, 1));
    } else if (sort === 'change') {
      out.sort((a, b) => nullsLast(a, b, (c) => c.change7, 1));
    } else {
      out.sort((a, b) => (URGENCY[a.status] ?? 9) - (URGENCY[b.status] ?? 9)
        || String(a.name || '').localeCompare(String(b.name || '')));
    }
    return out;
  }, [data, q, status, sort, trainerId, money]);

  // An owner runs a gym of members; a trainer coaches clients. Same list,
  // each in their own word.
  const noun = isOwner ? 'member' : 'client';
  const picked = (money !== 'ALL') + (trainerId !== 'ALL') + (sort !== 'status');

  if (loading) return <PageSkeleton variant="list" label="Loading clients" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;

  return (
    <div className="space-y-5">
      <div className="flex items-end justify-between flex-wrap gap-3 anim-fadeUp">
        <div>
          <h1 className="t-title">{isOwner ? 'Members' : 'Clients'}</h1>
          <p className="t-sub mt-1.5">{filtered.length === data.clients.length ? `${data.clients.length} ${isOwner ? 'members' : 'clients'}` : `${filtered.length} of ${data.clients.length} shown`}</p>
        </div>
        <button className="btn-primary" onClick={() => setCreateOpen(true)} data-tour="trainer-clients-new">New {noun}</button>
      </div>

      <div className="grid gap-3">
        <div className="flex gap-2">
          <input className="input flex-1 min-w-0" type="search" placeholder="Search name or email" aria-label={`Search ${noun}s`}
                 value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" className={showFilters || picked ? 'btn-secondary' : 'btn-ghost'} aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>Filter{picked ? ` · ${picked}` : ''}</button>
        </div>
        {showFilters && (
          <Card className="p-4 grid gap-3 sm:grid-cols-3">
            <div><span className="field-label block mb-1.5">Membership</span>
              <Select aria-label="Filter by membership" value={money} onChange={setMoney}
                options={[['ALL', 'Any'], ['OWING', 'Not paid'], ['EXPIRING', 'Ending in 30 days'], ['NONE', 'No membership']].map(([value, label]) => ({ value, label }))} /></div>
            {/* Built from the roster itself, so it never offers a coach with nobody assigned. */}
            {trainerOptions.length > 0 && isOwner && (
              <div><span className="field-label block mb-1.5">Trainer</span>
                <Select aria-label="Filter by trainer" value={trainerId} onChange={setTrainerId}
                  options={[{ value: 'ALL', label: 'Any' }, ...trainerOptions.map(([id, name]) => ({ value: id, label: name })), { value: 'NONE', label: 'No trainer' }]} /></div>
            )}
            <div><span className="field-label block mb-1.5">Show first</span>
              <Select aria-label={`Sort ${noun}s`} value={sort} onChange={setSort}
                options={[['status', 'Who needs help'], ['name', 'Name, A to Z'], ['adherence', 'Following plan least'], ['change', 'Weight change']].map(([value, label]) => ({ value, label }))} /></div>
            {picked > 0 && <button type="button" className="btn-ghost justify-self-start" onClick={() => { setMoney('ALL'); setTrainerId('ALL'); setSort('status'); }}>Clear filters</button>}
          </Card>
        )}
        {/* A status nobody has is not worth a button. */}
        <Chips label="Show" value={status} onChange={setStatus}
          options={STATUS_FILTERS.filter((v) => v === 'ALL' || v === status || data.clients.some((c) => c.status === v)).map((v) => [v, v === 'ALL' ? 'All' : STATUS_META[v].label])} />
      </div>

      {!filtered.length && (
        <Empty title={data.clients.length ? 'Nobody matches' : `No ${noun}s yet`}
          hint={data.clients.length ? 'Pick All, or clear the filter.' : `Add your first ${noun} to get started.`}
          action={!data.clients.length && <button className="btn-primary" onClick={() => setCreateOpen(true)}>New {noun}</button>} />
      )}

      {/* ROWS ON A PHONE, TABLE ON A COMPUTER. A table is the right shape
          for comparing many rows at once and the wrong one for a screen
          that fits two columns. */}
      <div className="sm:hidden" data-tour="trainer-clients-list">
        {filtered.length > 0 && <div className="ws-group ws-people">
        {filtered.map((c) => (
          <Link key={c.id} to={`/app/trainer/clients/${c.id}`} className="ws-row">
            <Avatar name={c.name} size={38} />
            <span className="ws-row-main">
              <span className="ws-row-title truncate">{c.name}</span>
              <span className="ws-row-sub"><MembershipPill membership={c.membership} /></span>
            </span>
            {/* "On track" on every row is noise; the others are the point. */}
            {c.status !== 'ON_TRACK' && <StatusChip status={c.status} />}
            <ChevronRight className="ws-row-chev" size={18} strokeWidth={2} aria-hidden="true" />
          </Link>
        ))}
        </div>}
      </div>

      <Card className={`!p-0 overflow-hidden hidden${filtered.length ? ' sm:block' : ''}`}>
        {/* Seven columns that fit a laptop. Eleven did not: Status was cut
            off at the right edge and weights wrapped onto two lines. The
            status now rides with the name, and "last workout" and "last
            check-in" are one "last active". */}
        <div className="overflow-x-auto">
          <table className="w-full text-left min-w-[680px]">
            <thead>
              <tr style={{ borderBottom: '1px solid var(--line)' }}>
                <th className="pl-5 pr-3 py-3.5">{isOwner ? 'Member' : 'Client'}</th>
                {!isOwner && <th className="px-3 py-3.5">Goal</th>}
                {!isOwner && <th className="px-3 py-3.5">Weight</th>}
                <th className="px-3 py-3.5 whitespace-nowrap">Following plan</th>
                <th className="px-3 py-3.5 whitespace-nowrap">Last active</th>
                <th className="px-3 py-3.5">Trainer</th>
                <th className="pl-3 pr-5 py-3.5">Membership</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((c) => {
                const last = [c.lastWorkout, c.lastCheckin].filter(Boolean).sort().pop();
                return (
                  <tr key={c.id} className="transition-colors hover:bg-[rgb(var(--tint-rgb)/.04)]" style={{ borderBottom: '1px solid var(--line)' }}>
                    <td className="pl-5 pr-3 py-3">
                      <Link to={`/app/trainer/clients/${c.id}`} className="flex items-center gap-3 group min-w-0">
                        <Avatar name={c.name} size={38} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[15px] font-semibold group-hover:underline" style={{ color: 'var(--ink)' }}>{c.name}</span>
                            <StatusChip status={c.status} />
                          </div>
                          <div className="text-[13px] truncate max-w-[260px]" style={{ color: 'var(--faint)' }}>{c.email}</div>
                        </div>
                      </Link>
                    </td>
                    {!isOwner && <td className="px-3 py-3 text-[14px] whitespace-nowrap" style={{ color: 'var(--mute)' }}>{GOAL_LABEL[c.goal] || c.goal}</td>}
                    {!isOwner && <td className="px-3 py-3 text-[14px] tabular-nums whitespace-nowrap">
                      <span className="font-semibold" style={{ color: 'var(--ink)' }}>{kg1(c.currentWeight)}</span>
                      {c.targetWeight != null && <span style={{ color: 'var(--faint)' }}> → {kg1(c.targetWeight)}</span>}
                      <span style={{ color: 'var(--faint)' }}> kg</span>
                    </td>}
                    {/* Absence is stated as absence, not drawn as a 0% bar. */}
                    <td className="px-3 py-3">
                      {c.adherence == null ? (
                        <span className="text-[13px]" style={{ color: 'var(--faint)' }}>No data</span>
                      ) : (
                        <div className="flex items-center gap-2.5">
                          <div className="w-16 h-1.5 rounded-full overflow-hidden" style={{ background: 'rgb(var(--tint-rgb) / .1)' }}>
                            <div className="h-full rounded-full" style={{ width: `${Math.min(100, c.adherence)}%`, background: c.adherence >= 70 ? 'var(--good)' : c.adherence >= 40 ? 'var(--warn)' : 'var(--bad)' }} />
                          </div>
                          <span className="text-[13px] tabular-nums" style={{ color: 'var(--mute)' }}>{Math.round(c.adherence)}%</span>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-[14px] whitespace-nowrap" style={{ color: 'var(--mute)' }}>{shortDay(last)}</td>
                    <td className="px-3 py-3 text-[14px] max-w-[160px] truncate" title={c.trainerName || undefined} style={{ color: c.trainerName ? 'var(--mute)' : 'var(--faint)' }}>
                      {c.trainerName || 'Unassigned'}
                    </td>
                    <td className="pl-3 pr-5 py-3 whitespace-nowrap"><MembershipPill membership={c.membership} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <CreateClient noun={noun} open={createOpen} onClose={() => setCreateOpen(false)} onDone={() => { setCreateOpen(false); reload({ silent: true }); }} />
    </div>
  );
}

function CreateClient({ open, onClose, onDone, noun }) {
  const [form, setForm] = useState({ name: '', email: '', password: '', age: '', height_cm: '', goal: 'FAT_LOSS', start_weight: '', target_weight: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      await api('/clients', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name, email: form.email, goal: form.goal,
          age: form.age ? Number(form.age) : undefined,
          height_cm: form.height_cm ? Number(form.height_cm) : undefined,
          password: form.password || undefined,
          start_weight: form.start_weight ? Number(form.start_weight) : undefined,
          target_weight: form.target_weight ? Number(form.target_weight) : undefined
        })
      });
      onDone();
    } catch (ex) {
      setErr(ex.message || `Could not add this ${noun}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={`New ${noun}`}>
      <form onSubmit={submit} className="space-y-4">
        {/* Labels above every field: placeholders vanish as soon as you
            type, and a half-filled form became a column of unnamed boxes. */}
        <label className="block"><span className="field-label block mb-1.5">Full name</span>
          <input className="input" placeholder="Full name" value={form.name} onChange={set('name')} required autoComplete="off" />
        </label>
        <label className="block"><span className="field-label block mb-1.5">Email (their login)</span>
          <input className="input" type="email" placeholder="Email (login)" value={form.email} onChange={set('email')} required autoComplete="off" />
        </label>
        <label className="block"><span className="field-label block mb-1.5">Temporary password</span>
          <input className="input" type="password" value={form.password} onChange={set('password')} required minLength={PASSWORD_MIN_LENGTH} autoComplete="new-password" />
          <span className="block text-[13px] mt-1.5" style={{ color: 'var(--mute)' }}>At least {PASSWORD_MIN_LENGTH} characters, not a common one like 12345678. They can change it in Settings.</span>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="field-label block mb-1.5">Age</span>
            <input className="input" type="number" inputMode="numeric" placeholder="Age" value={form.age} onChange={set('age')} />
          </label>
          <label className="block"><span className="field-label block mb-1.5">Height (cm)</span>
            <input className="input" type="number" inputMode="numeric" placeholder="Height cm" value={form.height_cm} onChange={set('height_cm')} />
          </label>
        </div>
        <div><span className="field-label block mb-1.5">Goal</span>
          <Select aria-label="Goal" value={form.goal} onChange={(v) => set('goal')({ target: { value: v } })}
            options={Object.entries(GOAL_LABEL).map(([value, label]) => ({ value, label }))} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="field-label block mb-1.5">Current weight (kg)</span>
            <input className="input" type="number" inputMode="decimal" placeholder="Start weight (kg)" value={form.start_weight} onChange={set('start_weight')} />
          </label>
          <label className="block"><span className="field-label block mb-1.5">Goal weight (kg)</span>
            <input className="input" type="number" inputMode="decimal" placeholder="Target weight (kg)" value={form.target_weight} onChange={set('target_weight')} />
          </label>
        </div>
        {err && <div className="field-error" role="alert">{err}</div>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Saving…' : `Add ${noun}`}</button>
      </form>
    </Modal>
  );
}
