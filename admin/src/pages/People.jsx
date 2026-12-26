import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, downloadCsv } from '../api.js';
import { useFetch, formatInTz } from '../utils.js';
import { useToast } from '../components/Toast.jsx';
import StatCard from '../components/StatCard.jsx';
import DayBars from '../components/DayBars.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { SelectField } from '../components/pick/index.js';
import { SkeletonCards, SkeletonRows } from '../components/Skeleton.jsx';

const PAGE_SIZE = 50;
export const ROLE_LABEL = { CLIENT: 'Member', TRAINER: 'Trainer', GYM_OWNER: 'Gym owner', MANAGER: 'Manager' };
export const DEVICE_LABEL = { android: 'Android', ios: 'iPhone or iPad', web: 'Computer', other: 'Other', none: 'Unknown' };

export function ago(iso) {
  if (!iso) return 'Never';
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (mins < 15) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days} day${days === 1 ? '' : 's'} ago` : formatInTz(iso, undefined, { time: false });
}

const SOURCE_LABEL = { direct: 'Direct or unknown', instagram: 'Instagram', facebook: 'Facebook', whatsapp: 'WhatsApp', youtube: 'YouTube', linkedin: 'LinkedIn', x: 'X (Twitter)', google: 'Google', bing: 'Bing', other: 'Other' };
const PAGE_LABEL = { home: 'Home page', login: 'Sign in', signup: 'Sign up', independent: 'Train alone', 'setup-org': 'Gym sign-up', demo: 'Demo', other: 'Other' };

const gymText = (p) => p.gym?.name || (p.independent ? 'Training alone' : 'No gym yet');
const share = (map, labels) => Object.entries(map).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
  .map(([k, n]) => `${labels[k] || k} ${n}`).join(' · ') || 'Nothing recorded yet';

export default function People() {
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(0);
  const [days, setDays] = useState(30);
  const [exporting, setExporting] = useState(false);
  const toast = useToast();
  const nav = useNavigate();

  // One request when typing pauses, not one per letter.
  useEffect(() => {
    const t = setTimeout(() => { setSearch(typed.trim()); setPage(0); }, 300);
    return () => clearTimeout(t);
  }, [typed]);

  const filters = new URLSearchParams();
  if (search) filters.set('search', search);
  if (role) filters.set('role', role);
  if (status) filters.set('status', status);
  const query = filters.toString();

  const { data: sum, error: sumError } = useFetch(() => api(`/console/users/summary?days=${days}`), [days]);
  const { data, loading, error } = useFetch(
    () => api(`/console/users?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}${query ? `&${query}` : ''}`), [query, page]);
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  const exportCsv = async () => {
    setExporting(true);
    try { await downloadCsv(`/console/users/export.csv${query ? `?${query}` : ''}`, 'people.csv'); toast.success('People CSV downloaded'); }
    catch (e) { toast.error(e.message || 'Export failed'); }
    finally { setExporting(false); }
  };

  const period = (
    <div className="search-row">
      <div className="seg" role="radiogroup" aria-label="Period shown in the charts">
        {[7, 30, 90].map((d) => (
          <label key={d}><input type="radio" name="days" checked={days === d} onChange={() => setDays(d)} /><span>{d} days</span></label>
        ))}
      </div>
    </div>
  );

  return (
    <div>
      <div className="page-header">
        <h1>People</h1>
        <p>Who visits the website, who has a Barbell account, and how much they use it. Demo gym members, administrators and deleted accounts are not counted.</p>
      </div>

      {sumError && <div className="error-text">{sumError.message}</div>}
      {!sum && !sumError && <SkeletonCards count={6} />}
      {sum && (
        <>
          <h2 className="section-title">Website visitors</h2>
          <div className="kpi-grid">
            <StatCard icon="users" label="Visitors today" value={sum.visits.today} />
            <StatCard icon="trend" label="Visitors in 7 days" value={sum.visits.week} />
            <StatCard icon="clock" label="Visitors in 30 days" value={sum.visits.month} />
          </div>
          {period}
          <div className="two-col" style={{ marginBottom: 26 }}>
            <div className="card"><h2>Visitors per day</h2><DayBars data={sum.visits.series} field="visits" unit="visitors" /></div>
            <div className="card">
              <h2>Where they came from</h2>
              <dl className="kv" style={{ margin: 0 }}>
                <dt>Source</dt><dd>{share(sum.visits.bySource, SOURCE_LABEL)}</dd>
                <dt>First page</dt><dd>{share(sum.visits.byPage, PAGE_LABEL)}</dd>
                <dt>Device</dt><dd>{share(sum.visits.byDevice, DEVICE_LABEL)}</dd>
              </dl>
              <p className="faint" style={{ margin: '14px 0 0' }}>
                {sum.visits.since ? `Counted since ${formatInTz(sum.visits.since, undefined, { time: false })}. ` : 'Counting starts with the next visitor. '}
                People who are not signed in, once per person per day, so someone who returns tomorrow counts again. Numbers are close, not exact.
              </p>
            </div>
          </div>

          <h2 className="section-title">Accounts</h2>
          <div className="kpi-grid">
            <StatCard icon="users" label="Total accounts" value={sum.total} />
            <StatCard icon="plus" label="Joined today" value={sum.signups.today} description={`${sum.signups.week} in 7 days · ${sum.signups.month} in 30 days`} />
            <StatCard icon="bolt" label="Active today" value={sum.active.today} />
            <StatCard icon="trend" label="Active in 7 days" value={sum.active.week} />
            <StatCard icon="clock" label="Active in 30 days" value={sum.active.month} />
            <StatCard icon="user" label="No activity yet" value={sum.neverUsed} description="Has an account, never seen using it" />
          </div>

          <div className="two-col" style={{ marginBottom: 18 }}>
            <div className="card"><h2>New accounts per day</h2><DayBars data={sum.series} field="signups" unit="new" /></div>
            <div className="card"><h2>People active per day</h2><DayBars data={sum.series} field="active" unit="active" /></div>
          </div>

          <div className="card">
            <h2>Who they are</h2>
            <dl className="kv" style={{ margin: 0 }}>
              <dt>Role</dt><dd>{share(sum.byRole, { CLIENT: 'Members', TRAINER: 'Trainers', GYM_OWNER: 'Gym owners', MANAGER: 'Managers' })}</dd>
              <dt>Signed up with</dt><dd>{share(sum.byMethod, { local: 'Email', google: 'Google' })}</dd>
              <dt>Devices, 30 days</dt><dd>{share(sum.byDevice, DEVICE_LABEL)}</dd>
              <dt>Deleted accounts</dt><dd>{sum.deletedAccounts}</dd>
            </dl>
            <p className="faint" style={{ margin: '14px 0 0' }}>
              {sum.trackingSince
                ? `Every visit has counted as activity since ${formatInTz(sum.trackingSince, undefined, { time: false })}. Before that, only sign-ins, sign-ups and things people logged were recorded, so older days read low.`
                : 'Visits start counting as activity from now. Until then, only sign-ins, sign-ups and things people logged are shown.'}
            </p>
          </div>
        </>
      )}

      <div className="search-row" style={{ flexWrap: 'wrap' }}>
        <input className="input" aria-label="Search people" placeholder="Name, email, phone or gym…" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <SelectField style={{ width: 'auto' }} aria-label="Role" value={role} onChange={(e) => { setRole(e.target.value); setPage(0); }}>
          <option value="">All roles</option>
          {Object.entries(ROLE_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </SelectField>
        <SelectField style={{ width: 'auto' }} aria-label="Activity" value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }}>
          <option value="">Any activity</option>
          <option value="active7">Active in 7 days</option>
          <option value="quiet">Used it, quiet for 7 days</option>
          <option value="never">No activity yet</option>
        </SelectField>
        <button className="btn ghost" style={{ marginLeft: 'auto' }} onClick={exportCsv} disabled={exporting}>{exporting ? 'Preparing CSV…' : 'Export CSV'}</button>
      </div>

      {error && <div className="error-text">{error.message}</div>}
      {loading && !data && <div className="card"><SkeletonRows rows={6} cols={6} /></div>}
      {data && !data.people.length && (
        <div className="card"><EmptyState icon="users" title="No one here" description={query ? 'No account matches these filters.' : 'People who sign up will appear here.'} /></div>
      )}
      {data && data.people.length > 0 && (
        <div className="card table-scroll" aria-busy={loading}>
          <table>
            <thead><tr><th>Person</th><th>Phone</th><th>Role</th><th>Gym</th><th>Joined</th><th>Last active</th><th className="num">Sign-ins</th></tr></thead>
            <tbody>
              {data.people.map((p) => (
                <tr key={p.id} className="row-link" onClick={() => nav(`/people/${p.id}`)}>
                  <td><Link to={`/people/${p.id}`} onClick={(e) => e.stopPropagation()}>{p.name}</Link><div className="faint">{p.email}</div></td>
                  <td>{p.phone || '—'}</td>
                  <td>{ROLE_LABEL[p.role] || p.role}{!p.enabled && <> <span className="badge bad">Off</span></>}</td>
                  <td>{gymText(p)}</td>
                  <td>{formatInTz(p.joinedAt, undefined, { time: false })}<div className="faint">{p.joinedSelf ? `Signed up with ${p.signupMethod === 'google' ? 'Google' : 'email'}` : 'Added or invited'}</div></td>
                  <td>{ago(p.lastActiveAt)}</td>
                  <td className="num">{p.signIns}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="pager">
            <span>{data.total} {data.total === 1 ? 'person' : 'people'} · page {page + 1} of {pages}</span>
            <div className="pager-btns">
              <button className="btn ghost sm" onClick={() => setPage((n) => n - 1)} disabled={page === 0}>Previous</button>
              <button className="btn ghost sm" onClick={() => setPage((n) => n + 1)} disabled={page + 1 >= pages}>Next</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
