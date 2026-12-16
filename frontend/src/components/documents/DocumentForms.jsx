/**
 * GYM DOCUMENTS -- the staff forms: a document's settings, and a version's
 * content (typed text or an uploaded PDF). Used by the Manager Portal's
 * Documents list (create) and a document's own page (settings, versions).
 * The server validates everything again; these checks only save a trip.
 */
import { useState } from 'react';
import { Seg } from '../UI.jsx';
import { KIND_OPTIONS, RENEWAL_OPTIONS, readPdf, fileSize } from './docShared.jsx';

export const emptySettings = () => ({ kind: 'WAIVER', title: '', description: '', requirement: 'ALL_MEMBERS', renewalMonths: '', branchId: '', requiredForBooking: false, requiredForCheckin: false });

export function settingsFromDocument(d) {
  return {
    kind: d.kind, title: d.title, description: d.description || '', requirement: d.requirement,
    renewalMonths: d.renewalMonths ? String(d.renewalMonths) : '', branchId: d.branchId || '',
    requiredForBooking: !!d.requiredForBooking, requiredForCheckin: !!d.requiredForCheckin,
  };
}

/** The request body for a document's settings. */
export function settingsBody(f) {
  return {
    kind: f.kind,
    title: f.title.trim(),
    description: f.description.trim() || null,
    requirement: f.requirement,
    renewalMonths: f.renewalMonths ? Number(f.renewalMonths) : null,
    branchId: f.branchId || null,
    requiredForBooking: !!f.requiredForBooking,
    requiredForCheckin: !!f.requiredForCheckin,
  };
}

export function settingsError(f) {
  if (f.title.trim().length < 2) return 'Give the document a title.';
  return '';
}

function Field({ label, hint, children, optional }) {
  return (
    <label className="field">
      <span className="field-label">{label}{optional && <span style={{ color: 'var(--faint)', fontWeight: 500 }}> · optional</span>}</span>
      {children}
      {hint && <div className="field-hint">{hint}</div>}
    </label>
  );
}

export function SettingsFields({ f, setF, branches = [] }) {
  const on = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="mp-form">
      <Field label="Title"><input className="input" maxLength={160} value={f.title} onChange={on('title')} placeholder="e.g. Liability waiver" /></Field>
      <Field label="Type">
        <select className="input" value={f.kind} onChange={on('kind')}>{KIND_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </Field>
      <div className="mp-span">
        <Field label="Short description" optional hint="Shown to members above the document.">
          <input className="input" maxLength={300} value={f.description} onChange={on('description')} />
        </Field>
      </div>
      <div className="mp-span">
        <Field label="Who must sign it">
          <Seg value={f.requirement} onChange={(v) => setF({ ...f, requirement: v })}
            options={[{ value: 'ALL_MEMBERS', label: 'Every member' }, { value: 'ASSIGNED', label: 'Only members I choose' }]} />
        </Field>
      </div>
      <div className="mp-span">
        <label className="flex items-start gap-2 text-sm" style={{ cursor: 'pointer' }}>
          <input type="checkbox" checked={!!f.requiredForBooking} onChange={(e) => setF({ ...f, requiredForBooking: e.target.checked })} style={{ marginTop: 3 }} />
          <span>Must be signed before booking a class<span className="field-hint block">Members who have not signed it cannot book until they do.</span></span>
        </label>
      </div>
      <div className="mp-span">
        <label className="flex items-start gap-2 text-sm" style={{ cursor: 'pointer' }}>
          <input type="checkbox" checked={!!f.requiredForCheckin} onChange={(e) => setF({ ...f, requiredForCheckin: e.target.checked })} style={{ marginTop: 3 }} />
          <span>Must be signed before checking in with a QR code<span className="field-hint block">Members who have not signed it are refused at QR check-in until they do.</span></span>
        </label>
      </div>
      <Field label="Renewal" hint="After this, the member is asked to sign again.">
        <select className="input" value={f.renewalMonths} onChange={on('renewalMonths')}>{RENEWAL_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </Field>
      {branches.length > 0 && (
        <Field label="Branch" hint="Who must sign is gym-wide. If you pick a branch, the “before booking” and “before QR check-in” rules apply only at that branch.">
          <select className="input" value={f.branchId} onChange={on('branchId')}>
            <option value="">Whole gym</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </Field>
      )}
    </div>
  );
}

/**
 * The content of one version. value: { format: 'TEXT', bodyText } or
 * { format: 'PDF', fileDataUrl, fileName, fileSize } (fileDataUrl null when
 * an already-stored PDF is kept as it is).
 */
export function ContentEditor({ value, onChange, existingFile = null }) {
  const [readError, setReadError] = useState('');
  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setReadError('');
    try {
      const fileDataUrl = await readPdf(file);
      onChange({ format: 'PDF', fileDataUrl, fileName: file.name, fileSize: file.size });
    } catch (err) { setReadError(err.message); }
  };
  return (
    <div className="grid gap-3">
      <Seg value={value.format} onChange={(format) => onChange(format === 'TEXT' ? { format, bodyText: value.bodyText || '' } : { format, fileDataUrl: null, fileName: existingFile?.fileName || '', fileSize: existingFile?.fileSize ?? null })}
        options={[{ value: 'TEXT', label: 'Write text' }, { value: 'PDF', label: 'Upload PDF' }]} />
      {value.format === 'TEXT' ? (
        <label className="field">
          <span className="field-label">Document text</span>
          <textarea className="input" rows={12} maxLength={100000} value={value.bodyText || ''} onChange={(e) => onChange({ format: 'TEXT', bodyText: e.target.value })}
            placeholder="Write the full text members will read and accept." style={{ fontFamily: 'inherit', lineHeight: 1.55 }} />
          <span className="field-hint">Plain text. Line breaks are kept exactly as written.</span>
        </label>
      ) : (
        <div className="grid gap-2">
          <label className="btn-secondary" style={{ justifySelf: 'start', cursor: 'pointer' }}>
            {value.fileName ? 'Choose a different PDF' : 'Choose a PDF'}
            <input type="file" accept="application/pdf" onChange={pick} style={{ display: 'none' }} />
          </label>
          {value.fileName && <span className="text-sm">{value.fileName}{value.fileSize != null ? ` · ${fileSize(value.fileSize)}` : ''}{!value.fileDataUrl && existingFile ? ' (current file)' : ''}</span>}
          <span className="field-hint">PDF only, up to 3 MB. Members download and read it before signing.</span>
          {readError && <span className="field-error" role="alert">{readError}</span>}
        </div>
      )}
    </div>
  );
}

/** The request body for content, or null when nothing changed (a stored PDF kept). */
export function contentBody(v) {
  if (v.format === 'TEXT') return { format: 'TEXT', bodyText: v.bodyText || '' };
  return v.fileDataUrl ? { format: 'PDF', fileDataUrl: v.fileDataUrl, fileName: v.fileName || 'document.pdf' } : null;
}

export function contentError(v, { requireFile = true } = {}) {
  if (v.format === 'TEXT' && !String(v.bodyText || '').trim()) return 'Write the document text.';
  if (v.format === 'PDF' && requireFile && !v.fileDataUrl) return 'Choose a PDF file.';
  return '';
}

export const LEGAL_NOTE = 'Every acceptance is kept as an electronic record of who accepted which version, and when. This is not legal advice: have your waivers and contracts reviewed for where your gym operates.';
