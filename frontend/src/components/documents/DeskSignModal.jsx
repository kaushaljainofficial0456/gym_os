/**
 * SIGN AT THE DESK (docs/GYM_OPERATIONS.md §14.4): a member reads and signs a
 * gym document on the gym's device, in person.
 *
 * Staff open it (members.edit), confirm the member is here, and hand the
 * device over. The member reads the document and types THEIR OWN name -- the
 * same read-then-sign flow as the member app (SignFlow, DocumentSign.jsx).
 * The server records the signature as the member's, marked DESK with the
 * staff account that opened it, and adds "I am signing in person on the
 * gym's device" to the consent sentence.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Modal, Spinner, ErrorState, Button } from '../UI.jsx';
import { SignFlow } from '../../pages/client/DocumentSign.jsx';
import { DocStatus } from './docShared.jsx';

export default function DeskSignModal({ clientId, documentId, memberName, onClose, onSigned }) {
  const base = `/documents/clients/${clientId}/${documentId}/sign-in-person`;
  const { data, error, reload } = useFetch(() => api(base), [base]);
  const [present, setPresent] = useState(false);
  const [handedOver, setHandedOver] = useState(false);
  const [notice, setNotice] = useState('');
  const who = memberName || 'the member';

  let body;
  if (error) body = <ErrorState error={error} onRetry={reload} />;
  else if (!data) body = <div className="py-8 grid place-items-center"><Spinner /></div>;
  else if (data.status === 'SIGNED') {
    body = (
      <div className="grid gap-3">
        <div className="flex items-center gap-2"><DocStatus status="SIGNED" /><span className="t-sub text-sm">{who} has already signed this version.</span></div>
        <div><Button variant="secondary" onClick={onClose}>Close</Button></div>
      </div>
    );
  } else if (!handedOver) {
    body = (
      <div className="grid gap-4">
        <p className="text-sm">
          {who} reads &ldquo;{data.document.title}&rdquo; on this device and signs it with their own name.
          Staff must not sign for them.
        </p>
        <label className="flex items-start gap-3 text-sm" style={{ cursor: 'pointer' }}>
          <input type="checkbox" className="mt-1" checked={present} onChange={(e) => setPresent(e.target.checked)} />
          <span>{who} is here with me and will read and sign this themselves.</span>
        </label>
        <div className="flex gap-2 flex-wrap">
          <Button disabled={!present} onClick={() => setHandedOver(true)}>Hand the device over</Button>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </div>
    );
  } else {
    body = (
      <>
        {notice && <p className="text-sm mb-3" role="alert" style={{ color: 'var(--warn)' }}>{notice}</p>}
        <SignFlow key={data.version.id} data={data} documentId={documentId}
          signUrl={base} fileUrl={`${base}/file`} extraBody={{ memberPresent: true }}
          onSigned={(out) => onSigned?.(out)}
          onVersionChanged={() => { setNotice('The gym has just updated this document. Please read the new version before signing.'); reload({ silent: true }); }} />
      </>
    );
  }

  return (
    <Modal open wide onClose={onClose} title={data ? `Sign at the desk · ${data.document.title}` : 'Sign at the desk'}
      sub={handedOver ? `For ${who} to read and sign.` : undefined}>
      {body}
    </Modal>
  );
}
