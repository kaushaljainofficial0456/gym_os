/**
 * MEMBER: READ AND SIGN ONE DOCUMENT.
 *
 *   1. Read it. A text document is shown in full; the sign button waits
 *      until it has been scrolled to the end (or fits on screen). A PDF is
 *      downloaded and opened first.
 *   2. Type your full name, tick the exact consent sentence the server
 *      records, and optionally draw a signature.
 *   3. The server records the acceptance against this exact version and
 *      returns the record, which can be downloaded as a PDF.
 *
 * If the gym publishes a new version while this page is open, signing is
 * refused (409 version_changed) and the new version is loaded to read.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, downloadFile } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, ErrorState, Spinner, Button } from '../../components/UI.jsx';
import { DocStatus, errText, fmtDay, fmtWhen, reasonText, fileNameFor } from '../../components/documents/docShared.jsx';

export default function DocumentSign() {
  const { documentId } = useParams();
  const nav = useNavigate();
  const { data, loading, error, reload } = useFetch(() => api(`/documents/mine/${documentId}`), [documentId]);
  const [done, setDone] = useState(null);
  const [notice, setNotice] = useState('');

  if (error) {
    if (error.status === 404) {
      return (
        <div className="space-y-6 max-w-2xl">
          <PageHeader onBack={() => nav('/app/client/documents')} title="Document not available" sub="It may have been withdrawn by your gym, or it is not one you need to sign." />
          <Link className="btn-secondary" to="/app/client/documents">Back to documents</Link>
        </div>
      );
    }
    return <ErrorState error={error} onRetry={reload} />;
  }
  if (loading && !data) return <div className="py-16 grid place-items-center"><Spinner /></div>;

  const { document: doc, version } = data;
  const signed = data.status === 'SIGNED';
  const sub = [doc.kindLabel, `version ${version.versionNumber}`, version.publishedAt ? `published ${fmtDay(version.publishedAt)}` : null].filter(Boolean).join(' · ');

  return (
    <div className="space-y-5 max-w-2xl">
      <PageHeader onBack={() => nav('/app/client/documents')} title={doc.title} sub={sub} />
      {doc.description && <p className="text-sm">{doc.description}</p>}
      {done ? (
        <SignedPanel doc={doc} version={version} signatureId={done.signatureId} already={done.alreadySigned} signedAt={done.signature?.signedAt} />
      ) : (
        <>
          <div className="flex items-center gap-2 flex-wrap text-sm">
            <DocStatus status={data.status} />
            <span className="t-sub">
              {signed ? `You signed this on ${fmtDay(data.signature.signedAt)}${data.signature.expiresAt ? `. Renew by ${fmtDay(data.signature.expiresAt)}` : ''}.` : reasonText(data.status, data.reason)}
              {!signed && data.dueOn ? ` Please sign by ${fmtDay(data.dueOn)}.` : ''}
            </span>
          </div>
          {signed ? (
            <>
              <Reader doc={doc} version={version} documentId={documentId} onRead={() => {}} signed />
              <SignedPanel doc={doc} version={version} signatureId={data.signature.id} already />
            </>
          ) : (
            <>
              {notice && <p className="text-sm" role="alert" style={{ color: 'var(--warn)' }}>{notice}</p>}
              {/* Keyed by version: a new version starts reading from scratch. */}
              <SignFlow key={version.id} data={data} documentId={documentId} onSigned={setDone}
                onVersionChanged={() => { setNotice('Your gym has just updated this document. Please read the new version before signing.'); reload({ silent: true }); }} />
            </>
          )}
        </>
      )}
    </div>
  );
}

/* ─────────────── reading ─────────────── */

function Reader({ doc, version, documentId, onRead, signed = false, fileUrl = null }) {
  const box = useRef(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  // A text document counts as read once its end has been on screen.
  const check = useCallback(() => {
    const el = box.current;
    if (el && el.scrollTop + el.clientHeight >= el.scrollHeight - 24) onRead();
  }, [onRead]);
  useEffect(() => { if (version.format === 'TEXT') check(); }, [version.id, version.format, check]);

  if (version.format === 'PDF') {
    const open = async () => {
      setBusy(true); setProblem('');
      try { await downloadFile(fileUrl || `/documents/mine/${documentId}/file`, version.fileName || fileNameFor(doc.title, `v${version.versionNumber}`)); onRead(); }
      catch (e) { setProblem(errText(e)); }
      finally { setBusy(false); }
    };
    return (
      <Card>
        <p className="text-sm mb-3">{signed ? 'This document is a PDF.' : 'This document is a PDF. Download it and read it in full before you sign.'}</p>
        <Button variant="secondary" loading={busy} onClick={open}>Download the PDF</Button>
        {problem && <p className="text-sm mt-2" role="alert" style={{ color: 'var(--bad)' }}>{problem}</p>}
      </Card>
    );
  }
  return (
    <div ref={box} onScroll={check} tabIndex={0} aria-label={`${doc.title}, full text`} className="card p-4 text-sm"
      style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6, maxHeight: '55vh', overflowY: 'auto' }}>
      {version.bodyText}
    </div>
  );
}

/* ─────────────── signing ─────────────── */

/**
 * Read, then sign. Also used outside this page, with the same rules:
 *  - the "Before you train" sheet (components/HealthDeclarationGate.jsx),
 *    for the waiver linked to the health form -- the member's own URLs;
 *  - desk signing (components/documents/DeskSignModal.jsx): the member signs
 *    on the gym's device; signUrl/fileUrl point at the staff in-person
 *    routes and extraBody carries memberPresent.
 * Defaults are this page's own URLs, so the member page is unchanged.
 */
export function SignFlow({ data, documentId, onSigned, onVersionChanged, signUrl = null, fileUrl = null, extraBody = null }) {
  const { document: doc, version } = data;
  const [read, setRead] = useState(false);
  const [name, setName] = useState('');
  const [agree, setAgree] = useState(false);
  const [ink, setInk] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const markRead = useCallback(() => setRead(true), []);

  const nameOk = name.trim().length >= 2;
  const ready = read && nameOk && agree;

  const sign = async () => {
    if (!ready) return;
    setBusy(true); setProblem('');
    try {
      const out = await api(signUrl || `/documents/mine/${documentId}/sign`, {
        method: 'POST',
        body: JSON.stringify({ versionId: version.id, signerName: name.trim(), agree: true, signatureImage: ink || null, ...(extraBody || {}) }),
      });
      onSigned(out);
    } catch (e) {
      setBusy(false);
      if (e.status === 409 && e.data?.code === 'version_changed') { onVersionChanged(); return; }
      setProblem(errText(e));
    }
  };

  return (
    <div className="space-y-5">
      <Reader doc={doc} version={version} documentId={documentId} onRead={markRead} fileUrl={fileUrl} />
      {!read && <p className="t-sub text-sm">{version.format === 'PDF' ? 'Download and read the PDF to continue.' : 'Scroll to the end of the document to continue.'}</p>}
      <Card>
        <fieldset disabled={!read || busy} className="space-y-4" style={{ border: 0, padding: 0, margin: 0, minWidth: 0, opacity: read ? 1 : 0.55 }}>
          <legend className="t-card mb-1">Sign</legend>
          <label className="field">
            <span className="field-label">Your full name</span>
            <input className="input" autoComplete="name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="Type your full name" />
            <span className="field-hint">Typing your name here counts as your signature.</span>
          </label>
          <SignaturePad onChange={setInk} />
          <label className="flex items-start gap-3 text-sm" style={{ cursor: 'pointer' }}>
            <input type="checkbox" className="mt-1" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>{data.consentText}</span>
          </label>
          {problem && <p className="text-sm" role="alert" style={{ color: 'var(--bad)' }}>{problem}</p>}
          <Button loading={busy} disabled={!ready} onClick={sign}>Sign document</Button>
          <p className="t-sub text-xs">We record your name, the time, this version of the document, and the device you signed on. You can download a copy afterwards.</p>
        </fieldset>
      </Card>
    </div>
  );
}

/** An optional drawn signature, as a PNG data URL (null when blank). */
function SignaturePad({ onChange }) {
  const canvas = useRef(null);
  const drawing = useRef(false);
  const [has, setHas] = useState(false);

  const paper = useCallback(() => {
    const c = canvas.current;
    const ctx = c?.getContext?.('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111111';
    return ctx;
  }, []);
  useEffect(() => { paper(); }, [paper]);

  const at = (e) => {
    const c = canvas.current;
    const r = c.getBoundingClientRect();
    return [((e.clientX - r.left) / (r.width || 1)) * c.width, ((e.clientY - r.top) / (r.height || 1)) * c.height];
  };
  const down = (e) => {
    const ctx = canvas.current?.getContext?.('2d');
    if (!ctx) return;
    e.preventDefault();
    canvas.current.setPointerCapture?.(e.pointerId);
    drawing.current = true;
    const [x, y] = at(e);
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 0.1, y + 0.1); ctx.stroke();
  };
  const move = (e) => {
    if (!drawing.current) return;
    const ctx = canvas.current.getContext('2d');
    const [x, y] = at(e);
    ctx.lineTo(x, y); ctx.stroke();
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    setHas(true);
    onChange(canvas.current.toDataURL('image/png'));
  };
  const clear = () => { paper(); setHas(false); onChange(null); };

  return (
    <div className="field">
      <span className="field-label">Draw your signature<span style={{ color: 'var(--faint)', fontWeight: 500 }}> · optional</span></span>
      <canvas ref={canvas} width={600} height={200} aria-label="Signature pad: draw with your finger or mouse" role="img"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up}
        style={{ width: '100%', maxWidth: 600, aspectRatio: '3 / 1', touchAction: 'none', borderRadius: 12, border: '1px solid var(--line)', background: '#fff', cursor: 'crosshair' }} />
      <div><button type="button" className="btn-ghost btn-sm" onClick={clear} disabled={!has}>Clear</button></div>
    </div>
  );
}

/* ─────────────── done ─────────────── */

function SignedPanel({ doc, version, signatureId, already, signedAt }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const copy = async () => {
    setBusy(true); setProblem('');
    try { await downloadFile(`/documents/mine/signatures/${signatureId}/record.pdf`, fileNameFor(doc.title, `v${version.versionNumber}`, 'signed')); }
    catch (e) { setProblem(errText(e)); }
    finally { setBusy(false); }
  };
  return (
    <Card>
      <div className="t-card mb-1">{already ? 'Signed' : 'Thank you, it is signed'}</div>
      <p className="t-sub text-sm mb-3">{already ? 'Your acceptance of this version is on record.' : `Your acceptance of version ${version.versionNumber} was recorded${signedAt ? ` on ${fmtWhen(signedAt)}` : ''}.`}</p>
      <div className="flex gap-2 flex-wrap">
        <Button variant="secondary" loading={busy} onClick={copy}>Download signed copy</Button>
        <Link className="btn-ghost" to="/app/client/documents">Back to documents</Link>
      </div>
      {problem && <p className="text-sm mt-2" role="alert" style={{ color: 'var(--bad)' }}>{problem}</p>}
    </Card>
  );
}
