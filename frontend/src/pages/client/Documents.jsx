/**
 * MEMBER: MY DOCUMENTS -- the waivers, contracts and policies my gym asks
 * me to accept, what still needs signing, and a copy of everything I have
 * signed.
 *
 * Status comes from the server; this page only lists it. Members of no gym
 * (independent accounts) and accounts that are not on the gym's member
 * list get a plain explanation instead of an empty list.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, downloadFile } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, ErrorState, Empty, Spinner } from '../../components/UI.jsx';
import { Badge, DocStatus, SIGNATURE_STATUS, errText, fmtDay, reasonText, fileNameFor } from '../../components/documents/docShared.jsx';

export default function Documents() {
  const { data, loading, error, reload } = useFetch(() => api('/documents/mine'), []);
  const [problem, setProblem] = useState('');

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <div className="py-16 grid place-items-center"><Spinner /></div>;

  if (!data.enabled) {
    return (
      <div className="space-y-6 max-w-2xl">
        <PageHeader title="Documents" sub="Waivers and agreements from your gym" />
        <Empty icon="clipboard" title={data.reason === 'no_gym' ? 'No gym documents' : 'Nothing to sign yet'}
          hint={data.reason === 'no_gym' ? 'Documents appear here when you train with a gym that uses them.' : 'Your gym has not added you as a member yet. Ask the front desk if you think this is wrong.'} />
      </div>
    );
  }

  const todo = data.items.filter((i) => i.status !== 'SIGNED');
  const done = data.items.filter((i) => i.status === 'SIGNED');
  const record = (h) => downloadFile(`/documents/mine/signatures/${h.id}/record.pdf`, fileNameFor(h.documentTitle, `v${h.versionNumber}`, 'signed'))
    .then(() => setProblem(''), (e) => setProblem(errText(e)));

  return (
    <div className="space-y-6 max-w-2xl">
      <PageHeader title="Documents" sub={todo.length ? `${todo.length} to sign` : 'Waivers and agreements from your gym'} />
      {problem && <p className="text-sm" role="alert" style={{ color: 'var(--bad)' }}>{problem}</p>}

      {!data.items.length && !data.history.length ? (
        <Empty icon="clipboard" title="Nothing to sign" hint="Your gym has not asked you to sign anything." />
      ) : (
        <>
          {todo.length > 0 && (
            <section className="space-y-3" aria-label="To sign">
              <h2 className="t-micro">To sign</h2>
              {todo.map((it) => <DocRow key={it.document.id} it={it} />)}
            </section>
          )}
          {done.length > 0 && (
            <section className="space-y-3" aria-label="Signed">
              <h2 className="t-micro">Signed</h2>
              {done.map((it) => <DocRow key={it.document.id} it={it} />)}
            </section>
          )}
          {data.history.length > 0 && (
            <Card>
              <details>
                <summary className="text-sm cursor-pointer" style={{ color: 'var(--accent)' }}>Everything you have signed ({data.history.length})</summary>
                <ul className="grid gap-2 mt-3 text-sm">
                  {data.history.map((h) => (
                    <li key={h.id} className="flex items-center gap-2 flex-wrap">
                      <span className="min-w-0 truncate">{h.documentTitle} · version {h.versionNumber}</span>
                      <Badge meta={SIGNATURE_STATUS[h.status]} />
                      <span className="t-sub flex-1">{fmtDay(h.signedAt)}</span>
                      <button className="btn-ghost btn-sm" onClick={() => record(h)}>Download copy</button>
                    </li>
                  ))}
                </ul>
              </details>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function DocRow({ it }) {
  const signed = it.status === 'SIGNED';
  return (
    <Link to={`/app/client/documents/${it.document.id}`} className="card p-4 flex items-center gap-3" style={{ color: 'var(--ink)' }}>
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-2 flex-wrap">
          <span className="font-semibold truncate">{it.document.title}</span>
          <DocStatus status={it.status} />
        </span>
        <span className="t-sub text-sm block mt-0.5">
          {it.document.kindLabel}
          {signed ? ` · signed ${fmtDay(it.signature.signedAt)}${it.signature.expiresAt ? ` · renew by ${fmtDay(it.signature.expiresAt)}` : ''}` : ` · ${reasonText(it.status, it.reason)}`}
          {!signed && it.dueOn ? ` ${it.overdue ? 'It was due' : 'Please sign by'} ${fmtDay(it.dueOn)}.` : ''}
        </span>
      </span>
      <span className={signed ? 'btn-ghost btn-sm' : 'btn-primary btn-sm'} aria-hidden="true">{signed ? 'View' : 'Read and sign'}</span>
    </Link>
  );
}
