import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useFetch, formatInTz } from '../utils.js';
import { SkeletonBlock } from '../components/Skeleton.jsx';
import { ROLE_LABEL, DEVICE_LABEL, ago } from './People.jsx';

const dayLabel = (day) => formatInTz(`${day}T12:00:00Z`, undefined, { time: false });

export default function PersonDetail() {
  const { id } = useParams();
  const { data, loading, error } = useFetch(() => api(`/console/users/${encodeURIComponent(id)}`), [id]);
  if (loading) return <SkeletonBlock height={280} />;
  if (error) return <div><Link to="/people">All people</Link><div className="error-text">{error.message}</div></div>;
  const p = data.person;
  const activeDays = p.days.filter((d) => d.active).length;

  return (
    <div>
      <div className="page-header">
        <Link to="/people">All people</Link>
        <h1 style={{ marginTop: 8 }}>{p.name}</h1>
        <p>{ROLE_LABEL[p.role] || p.role} · last active {ago(p.lastActiveAt).toLowerCase()}</p>
      </div>
      <div className="two-col">
        <div className="card">
          <h2>Account</h2>
          <dl className="kv" style={{ margin: 0 }}>
            <dt>Email</dt><dd style={{ overflowWrap: 'anywhere' }}>{p.email} <span className={`badge ${p.emailVerified ? 'good' : 'mute'}`}>{p.emailVerified ? 'Verified' : 'Not verified'}</span></dd>
            <dt>Phone</dt><dd>{p.phone || 'Not given'}</dd>
            <dt>Gym</dt><dd>{p.gym ? <Link to={`/gyms/${p.gym.id}`}>{p.gym.name}</Link> : p.independent ? 'Training alone' : 'No gym yet'}</dd>
            <dt>Joined</dt><dd>{formatInTz(p.joinedAt)}</dd>
            <dt>How they joined</dt><dd>{p.joinedSelf ? `Signed up with ${p.signupMethod === 'google' ? 'Google' : 'email'}` : 'Added or invited'}</dd>
            {p.setupFinished !== null && <><dt>Profile setup</dt><dd>{p.setupFinished ? 'Finished' : 'Not finished'}</dd></>}
            <dt>Account</dt><dd>{p.enabled ? 'On' : 'Switched off'}</dd>
          </dl>
        </div>
        <div className="card">
          <h2>Use</h2>
          <dl className="kv" style={{ margin: 0 }}>
            <dt>Last active</dt><dd>{p.lastActiveAt ? formatInTz(p.lastActiveAt) : 'No activity yet'}</dd>
            <dt>Active days</dt><dd>{activeDays} of the last 30</dd>
            <dt>Sign-ins</dt><dd>{p.signIns}</dd>
            {p.usage.map((u) => <div key={u.label} style={{ display: 'contents' }}><dt>{u.label}</dt><dd>{u.count}</dd></div>)}
          </dl>
          <div className="day-strip" role="img" aria-label={`Active on ${activeDays} of the last 30 days`}>
            {p.days.map((d) => <span key={d.day} className={d.active ? 'on' : ''} title={`${dayLabel(d.day)}: ${d.active ? 'active' : 'not seen'}`} />)}
          </div>
          <div className="day-axis faint"><span>{dayLabel(p.days[0].day)}</span><span>Today</span></div>
        </div>
      </div>
      <div className="card" style={{ marginTop: 18 }}>
        <h2>Latest sign-ins</h2>
        {!p.recentSignIns.length && <p className="muted" style={{ margin: 0 }}>None recorded. People stay signed in for a week, and a new account is signed in without a separate sign-in.</p>}
        {p.recentSignIns.length > 0 && (
          <div className="table-scroll"><table>
            <thead><tr><th>When</th><th>Device</th><th>With</th></tr></thead>
            <tbody>{p.recentSignIns.map((s) => (
              <tr key={s.at}><td>{formatInTz(s.at)}</td><td>{DEVICE_LABEL[s.client] || 'Unknown'}</td><td>{s.method === 'google' ? 'Google' : s.method === 'password' ? 'Password' : s.method || '—'}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
