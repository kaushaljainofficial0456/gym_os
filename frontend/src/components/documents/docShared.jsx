/**
 * GYM DOCUMENTS -- pieces shared by the Manager Portal screens and the
 * member app: status labels, date formatting, the PDF picker, and the
 * staff signature-record dialog.
 *
 * Status comes from the server (services/documents/status.js); nothing here
 * decides who has signed what. Wording is deliberate: an "electronic
 * acceptance record", never a claim of legal validity.
 */
import { useEffect, useState } from 'react';
import { api, downloadFile } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Modal, Spinner, ErrorState, Button } from '../UI.jsx';

export const MEMBER_STATUS = {
  SIGNED: ['Signed', 'badge-good'],
  PENDING: ['Needs signature', 'badge-warn'],
  OUTDATED: ['Sign again', 'badge-warn'],
  EXPIRED: ['Expired', 'badge-bad'],
};
export const SIGNATURE_STATUS = {
  VALID: ['Current', 'badge-good'],
  SUPERSEDED: ['Replaced', ''],
  REVOKED: ['Revoked', 'badge-bad'],
};
export const VERSION_STATUS = {
  DRAFT: ['Draft', 'badge-accent'],
  PUBLISHED: ['Live', 'badge-good'],
  SUPERSEDED: ['Previous', ''],
};
export const KIND_OPTIONS = [['WAIVER', 'Waiver'], ['CONTRACT', 'Contract'], ['POLICY', 'Policy']];
export const RENEWAL_OPTIONS = [['', 'Never expires'], ['6', 'Every 6 months'], ['12', 'Every year'], ['24', 'Every 2 years']];

/** Status carries a dot AND a label (never colour alone). */
export function Badge({ meta }) {
  const [label, cls] = meta || ['—', ''];
  return <span className={`badge ${cls}`}>{label}</span>;
}
export const DocStatus = ({ status }) => <Badge meta={MEMBER_STATUS[status]} />;

/** Why a member has to act, in a sentence. */
export function reasonText(status, reason) {
  if (status === 'PENDING') return 'Not signed yet.';
  if (status === 'EXPIRED') return 'The signature has expired and needs renewing.';
  if (status === 'OUTDATED') return reason === 'renewal_requested' ? 'The gym asked for this to be signed again.' : 'The document was updated and needs signing again.';
  return '';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDay(v) {
  if (!v) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y, m, d] = v.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; }
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? '—' : `${t.getDate()} ${MONTHS[t.getMonth()]} ${t.getFullYear()}`;
}
export function fmtWhen(v) {
  if (!v) return '—';
  const t = new Date(v);
  if (Number.isNaN(t.getTime())) return '—';
  return t.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export const shortHash = (h) => (h ? `${h.slice(0, 12)}…` : '—');
export const fileSize = (n) => (n == null ? '' : n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const errText = (e) => e?.data?.error || e?.message || 'Something went wrong. Please try again.';

/** `value`, but only once it has stopped changing for `ms` (search boxes). */
export function useDebounced(value, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export const PDF_MAX_BYTES = 3 * 1024 * 1024;
/** Read a picked PDF as a data URL, refusing anything the server would. */
export function readPdf(file) {
  return new Promise((resolve, reject) => {
    if (!file) { reject(new Error('Choose a PDF file.')); return; }
    if (file.type && file.type !== 'application/pdf') { reject(new Error('Only PDF files can be uploaded.')); return; }
    if (file.size > PDF_MAX_BYTES) { reject(new Error('The PDF is larger than 3 MB. Compress it and try again.')); return; }
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^;]*;/, 'data:application/pdf;'));
    r.onerror = () => reject(new Error('That file could not be read.'));
    r.readAsDataURL(file);
  });
}

/** A file name safe for a download. */
export const fileNameFor = (...parts) => `${parts.filter(Boolean).join('-').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').slice(0, 80)}.pdf`;

/**
 * STAFF: one signature record -- the evidence, its integrity check, the
 * record PDF, and (with documents.manage) revoking a current signature.
 */
export function SignatureRecordModal({ signatureId, canManage, onClose, onChanged }) {
  const { data: r, loading, error, reload } = useFetch(() => api(`/documents/signatures/${signatureId}`), [signatureId]);
  const [revoking, setRevoking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const download = async () => {
    setProblem('');
    try { await downloadFile(`/documents/signatures/${signatureId}/record.pdf`, fileNameFor('acceptance-record', r?.member?.name, r?.document?.title)); }
    catch (e) { setProblem(errText(e)); }
  };
  const revoke = async () => {
    if (reason.trim().length < 3) { setProblem('Say why the signature is being revoked.'); return; }
    setBusy(true); setProblem('');
    try {
      await api(`/documents/signatures/${signatureId}/revoke`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
      setRevoking(false); setReason('');
      reload({ silent: true });
      onChanged?.('Signature revoked. The member will be asked to sign again.');
    } catch (e) { setProblem(errText(e)); } finally { setBusy(false); }
  };

  const row = (k, v) => (
    <div className="flex gap-3 py-1.5 text-sm" style={{ borderBottom: '1px solid var(--line)' }}>
      <span className="t-sub shrink-0" style={{ width: 150 }}>{k}</span>
      <span className="min-w-0 break-words">{v || '—'}</span>
    </div>
  );
  const intact = r && r.integrity.evidenceIntact && r.integrity.versionMatches;

  return (
    <Modal open wide onClose={onClose} title="Acceptance record" sub={r ? `${r.member.name} · ${r.document.title}` : null}
      footer={r && (
        <div className="flex gap-2 justify-end flex-wrap">
          {canManage && r.status === 'VALID' && !revoking && <button className="btn-danger-quiet mr-auto" onClick={() => setRevoking(true)}>Revoke signature</button>}
          <button className="btn-secondary" onClick={onClose}>Close</button>
          <button className="btn-primary" onClick={download}>Download record (PDF)</button>
        </div>
      )}>
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !r ? <Spinner /> : (
        <div className="grid gap-4">
          <div className="flex items-center gap-2 flex-wrap">
            <Badge meta={SIGNATURE_STATUS[r.status]} />
            <span className={`badge ${intact ? 'badge-good' : 'badge-bad'}`}>{intact ? 'Integrity check passed' : 'Integrity check failed'}</span>
          </div>
          {!intact && <p className="text-sm" role="alert">The stored record no longer matches the fingerprint taken when it was signed. Treat it as unreliable and ask the member to sign again.</p>}
          <div>
            {row('Document', `${r.document.title} (${r.document.kindLabel})`)}
            {row('Version', r.version ? `Version ${r.version.versionNumber}` : '—')}
            {row('Name typed', r.signerName)}
            {row('Member account', [r.member.name, r.signerEmail || r.member.email].filter(Boolean).join(' · '))}
            {row('Accepted', fmtWhen(r.signedAt))}
            {row('Renewal due', r.expiresAt ? fmtDay(r.expiresAt) : 'Does not expire')}
            {row('IP address', r.ip)}
            {row('Device', r.userAgent)}
            {r.status === 'SUPERSEDED' && row('Replaced', fmtWhen(r.supersededAt))}
            {r.status === 'REVOKED' && row('Revoked', `${fmtWhen(r.revokedAt)} — ${r.revokeReason || ''}`)}
          </div>
          {/* Full fingerprints, to compare with the downloaded record. Also
              the one focusable thing in this scrolling body, so keyboard
              users can scroll it. */}
          <details className="text-sm">
            <summary className="cursor-pointer" style={{ color: 'var(--accent)' }}>Fingerprints · {shortHash(r.contentSha256)}</summary>
            <dl className="grid gap-1 mt-2" style={{ fontSize: '.75rem' }}>
              <dt className="t-sub">Document content (SHA-256)</dt><dd><code className="break-all">{r.contentSha256}</code></dd>
              <dt className="t-sub">Whole record (SHA-256)</dt><dd><code className="break-all">{r.evidenceSha256}</code></dd>
            </dl>
          </details>
          <div>
            <div className="t-micro mb-1">Statement the member agreed to</div>
            <blockquote className="text-sm" style={{ borderLeft: '3px solid var(--line)', paddingLeft: 12, fontStyle: 'italic' }}>{r.consentText}</blockquote>
          </div>
          {r.signatureImage && (
            <div>
              <div className="t-micro mb-1">Drawn signature</div>
              <img src={r.signatureImage} alt={`Signature of ${r.signerName}`} style={{ maxWidth: 260, background: '#fff', borderRadius: 8, border: '1px solid var(--line)' }} />
            </div>
          )}
          {revoking && (
            <div className="grid gap-2 rounded-xl p-3" style={{ border: '1px solid var(--line)' }}>
              <label className="field">
                <span className="field-label">Why is this signature being revoked?</span>
                <input className="input" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. signed on behalf of someone else" autoFocus />
                <span className="field-hint">The member keeps a copy of this record and is asked to sign again.</span>
              </label>
              <div className="flex gap-2 justify-end">
                <button className="btn-secondary btn-sm" onClick={() => { setRevoking(false); setProblem(''); }} disabled={busy}>Cancel</button>
                <Button variant="danger" size="sm" loading={busy} onClick={revoke}>Revoke</Button>
              </div>
            </div>
          )}
          {problem && <p className="field-error" role="alert">{problem}</p>}
          <p className="t-sub" style={{ fontSize: '.75rem' }}>An electronic acceptance record, kept exactly as it was made. It is not a certified digital signature.</p>
        </div>
      )}
    </Modal>
  );
}
