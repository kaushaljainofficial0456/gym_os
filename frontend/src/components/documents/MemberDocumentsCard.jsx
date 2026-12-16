/**
 * The Documents card on a member's page in the Manager Portal: which
 * waivers, contracts and policies apply to them, whether each is signed,
 * and every signature they ever made (with its record).
 *
 * Shown only to staff with documents.view or documents.manage; the server
 * checks that again on GET /api/documents/clients/:clientId.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, Spinner } from '../UI.jsx';
import { Badge, DocStatus, SIGNATURE_STATUS, SignatureRecordModal, errText, fmtDay, reasonText } from './docShared.jsx';
import DeskSignModal from './DeskSignModal.jsx';

/** canDesk (members.edit): offer "Sign at the desk" for documents the member
 *  still has to sign -- the member signs on the gym's device themselves. */
export default function MemberDocumentsCard({ clientId, memberName, canManage, canDesk = false, onChanged }) {
  const { data, loading, error, reload } = useFetch(() => api(`/documents/clients/${clientId}`), [clientId]);
  const [record, setRecord] = useState(null);
  const [desk, setDesk] = useState(null);

  return (
    <Card>
      <div className="flex items-center gap-2 mb-1">
        <div className="mp-section-title flex-1" style={{ marginBottom: 0 }}>Documents</div>
        {data?.counts?.total > 0 && <span className="t-sub text-sm">{data.counts.SIGNED} of {data.counts.total} signed</span>}
      </div>
      {error ? (
        <p className="text-sm mt-2" role="alert">{errText(error)} <button className="btn-ghost btn-sm" onClick={() => reload()}>Retry</button></p>
      ) : loading && !data ? <div className="py-4 grid place-items-center"><Spinner /></div> : !data.items.length && !data.history.length ? (
        <p className="t-sub text-sm mt-2">No documents for this member to sign.</p>
      ) : (
        <div className="grid gap-3 mt-2">
          {data.items.length > 0 && (
            <ul className="grid gap-2 text-sm">
              {data.items.map((it) => (
                <li key={it.document.id} className="flex items-center gap-2 flex-wrap">
                  <Link to={`/manager/documents/${it.document.id}`} className="font-semibold truncate" style={{ color: 'var(--ink)' }}>{it.document.title}</Link>
                  <DocStatus status={it.status} />
                  <span className="t-sub flex-1 min-w-0 truncate">
                    {it.status === 'SIGNED' ? `signed ${fmtDay(it.signature.signedAt)}${it.signature.expiresAt ? ` · renews ${fmtDay(it.signature.expiresAt)}` : ''}` : reasonText(it.status, it.reason)}
                    {it.dueOn && it.status !== 'SIGNED' ? ` · ${it.overdue ? 'was due' : 'due'} ${fmtDay(it.dueOn)}` : ''}
                  </span>
                  {it.signature && <button className="btn-ghost btn-sm" onClick={() => setRecord(it.signature.id)}>Record</button>}
                  {canDesk && it.status !== 'SIGNED' && <button className="btn-ghost btn-sm" onClick={() => setDesk(it.document.id)}>Sign at the desk</button>}
                </li>
              ))}
            </ul>
          )}
          {data.history.length > 0 && (
            <details>
              <summary className="text-sm cursor-pointer" style={{ color: 'var(--accent)' }}>Signing history ({data.history.length})</summary>
              <ul className="grid gap-1.5 mt-3 text-sm">
                {data.history.map((h) => (
                  <li key={h.id} className="flex items-center gap-2 flex-wrap">
                    <span className="truncate">{h.documentTitle} · version {h.versionNumber}</span>
                    <Badge meta={SIGNATURE_STATUS[h.status]} />
                    <span className="t-sub flex-1">{fmtDay(h.signedAt)}</span>
                    <button className="btn-ghost btn-sm" onClick={() => setRecord(h.id)}>Record</button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {desk && (
        <DeskSignModal clientId={clientId} documentId={desk} memberName={memberName} onClose={() => setDesk(null)}
          onSigned={() => { setDesk(null); reload({ silent: true }); onChanged?.('Signed at the desk'); }} />
      )}
      {record && (
        <SignatureRecordModal signatureId={record} canManage={canManage} onClose={() => setRecord(null)}
          onChanged={(msg) => { reload({ silent: true }); onChanged?.(msg); }} />
      )}
    </Card>
  );
}
