/**
 * ONE DOCUMENT -- who has signed it, its versions, its settings.
 *
 *   Members   everyone it applies to, with their status; open a signature
 *             record; assign / unassign (chosen-members documents); ask
 *             members to sign again.
 *   Versions  every version ever published (kept forever) and the open
 *             draft: edit, publish (with or without asking for re-signing),
 *             delete the draft.
 *   Settings  title, type, who must sign, renewal; archive / restore.
 *
 * Reading needs documents.view; every change needs documents.manage. The
 * server checks both on every request; this screen only hides controls.
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, downloadFile } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty, Modal, Button, Toast, Seg, useConfirm } from '../../components/UI.jsx';
import { usePortal, Forbidden, Notice, Pager } from './portal.jsx';
import {
  Badge, DocStatus, VERSION_STATUS, SignatureRecordModal, useDebounced, errText, fmtDay, fmtWhen, shortHash, fileSize, fileNameFor, reasonText,
} from '../../components/documents/docShared.jsx';
import {
  SettingsFields, ContentEditor, settingsFromDocument, settingsBody, settingsError, contentBody, contentError,
} from '../../components/documents/DocumentForms.jsx';

const PAGE = 50;

export default function DocumentDetail() {
  const { id } = useParams();
  const portal = usePortal();
  const nav = useNavigate();
  const allowed = portal.can('documents.view', 'documents.manage');
  const { data: doc, loading, error, reload } = useFetch(() => (allowed ? api(`/documents/${id}`) : Promise.resolve(null)), [id, allowed]);
  const [tab, setTab] = useState('members');
  const [toast, setToast] = useState('');

  if (!allowed) return <Forbidden what="documents" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !doc) return <Spinner />;

  const canManage = portal.can('documents.manage');
  const live = !!doc.currentVersionId && doc.status === 'ACTIVE';
  const changed = (msg) => { setToast(msg); reload({ silent: true }); };
  const tabs = [{ value: 'members', label: 'Members' }, { value: 'versions', label: 'Versions' }, ...(canManage ? [{ value: 'settings', label: 'Settings' }] : [])];

  return (
    <div className="grid gap-5">
      <Toast message={toast} onDone={() => setToast('')} />
      <PageHeader onBack={() => nav('/manager/documents')} eyebrow={doc.kindLabel} title={doc.title}
        sub={doc.status === 'ARCHIVED' ? 'Archived: members are no longer asked to sign it. Signed records are kept.'
          : live ? `${doc.counts.SIGNED} of ${doc.counts.total} signed · ${doc.requirement === 'ALL_MEMBERS' ? 'every member' : 'chosen members'}`
            : 'Not published yet: members cannot see it.'} />
      <Seg value={tab} onChange={setTab} options={tabs} />
      {tab === 'members' && <MembersTab doc={doc} canManage={canManage} canOpenMember={portal.can('members.view')} onChanged={changed} />}
      {tab === 'versions' && <VersionsTab doc={doc} canManage={canManage} onChanged={changed} />}
      {tab === 'settings' && canManage && <SettingsTab doc={doc} onChanged={changed} />}
    </div>
  );
}

/* ─────────────── members ─────────────── */

const FILTERS = [['', 'All', 'total'], ['PENDING', 'Needs signature', 'PENDING'], ['OUTDATED', 'Sign again', 'OUTDATED'], ['EXPIRED', 'Expired', 'EXPIRED'], ['SIGNED', 'Signed', 'SIGNED']];

function MembersTab({ doc, canManage, canOpenMember, onChanged }) {
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const search = useDebounced(q.trim());
  const [page, setPage] = useState(1);
  const { data, loading, error, reload } = useFetch(
    () => api(`/documents/${doc.id}/members?limit=${PAGE}&offset=${(page - 1) * PAGE}${status ? `&status=${status}` : ''}${search ? `&q=${encodeURIComponent(search)}` : ''}`),
    [doc.id, status, search, page, doc.updatedAt]);
  const [record, setRecord] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [confirm, confirmDialog] = useConfirm();
  const live = !!doc.currentVersionId && doc.status === 'ACTIVE';
  const assigned = doc.requirement === 'ASSIGNED';
  const done = (msg) => { setDialog(null); reload({ silent: true }); onChanged(msg); };

  const unassign = async (m) => {
    if (!(await confirm({ title: `Remove ${m.name}?`, body: 'They will no longer be asked to sign this document. Anything they already signed is kept.', confirmLabel: 'Remove' }))) return;
    try { await api(`/documents/${doc.id}/assignments/${m.clientId}`, { method: 'DELETE' }); reload({ silent: true }); onChanged('Member removed from this document'); }
    catch (e) { onChanged(errText(e)); }
  };

  return (
    <div className="grid gap-4">
      {confirmDialog}
      {canManage && doc.status === 'ACTIVE' && (
        <div className="flex gap-2 flex-wrap">
          {assigned && <button className="btn-primary" onClick={() => setDialog('assign')}>Assign members</button>}
          {live && <button className="btn-secondary" onClick={() => setDialog('renew')}>Ask to sign again</button>}
        </div>
      )}
      {!live && <Notice tone="info">{doc.status === 'ARCHIVED' ? 'This document is archived.' : 'Publish a version so members can read and sign it.'}</Notice>}
      <div className="card p-4 grid gap-3">
        <div className="mp-tabs" role="tablist">
          {FILTERS.map(([k, l, c]) => <button key={k || 'all'} role="tab" aria-selected={status === k} onClick={() => { setStatus(k); setPage(1); }}>{l}{data && <b>{data.counts[c] || 0}</b>}</button>)}
        </div>
        <input className="input" type="search" placeholder="Search by name, email or phone" aria-label="Search members" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </div>
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : !data.items.length ? (
        <Empty icon="users" title={data.counts.total ? 'Nobody here' : assigned ? 'No members assigned yet' : 'No members yet'}
          hint={assigned && !data.counts.total ? 'Assign the members who need to sign this document.' : null} />
      ) : (
        <div className="card p-3 mp-list">
          {data.items.map((m) => (
            <div key={m.clientId} className="mp-row flex-wrap">
              <span className="mp-row-main">
                <span className="mp-row-title flex items-center gap-2 flex-wrap"><span className="truncate">{m.name}</span><DocStatus status={m.status} /></span>
                <span className="mp-row-sub block truncate">
                  {m.signature ? `Signed ${fmtDay(m.signature.signedAt)} (version ${m.signature.versionNumber})` : reasonText(m.status, m.reason)}
                  {m.status !== 'SIGNED' && m.signature ? ` · ${reasonText(m.status, m.reason)}` : ''}
                  {m.dueOn && m.status !== 'SIGNED' ? ` · ${m.overdue ? 'overdue, was due' : 'due'} ${fmtDay(m.dueOn)}` : ''}
                  {m.signature?.expiresAt && m.status === 'SIGNED' ? ` · renews ${fmtDay(m.signature.expiresAt)}` : ''}
                </span>
              </span>
              <span className="flex gap-1.5 flex-wrap">
                {m.signature && <button className="btn-secondary btn-sm" onClick={() => setRecord(m.signature.id)}>Record</button>}
                {canOpenMember && <Link className="btn-ghost btn-sm" to={`/manager/members/${m.clientId}`}>Member</Link>}
                {canManage && assigned && <button className="btn-ghost btn-sm" onClick={() => unassign(m)}>Remove</button>}
              </span>
            </div>
          ))}
        </div>
      )}
      {data && <Pager page={page} pages={Math.max(1, Math.ceil(data.total / PAGE))} total={data.total} onPage={setPage} noun="members" />}
      {record && <SignatureRecordModal signatureId={record} canManage={canManage} onClose={() => setRecord(null)} onChanged={(msg) => { reload({ silent: true }); onChanged(msg); }} />}
      {dialog === 'assign' && <AssignModal doc={doc} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'renew' && <RenewModal doc={doc} onClose={() => setDialog(null)} onDone={done} />}
    </div>
  );
}

function AssignModal({ doc, onClose, onDone }) {
  const [q, setQ] = useState('');
  const search = useDebounced(q.trim());
  const { data, loading, error } = useFetch(() => api(`/manager/members?pageSize=30&sort=name${search ? `&q=${encodeURIComponent(search)}` : ''}`), [search]);
  const [picked, setPicked] = useState(() => new Map());
  const [dueOn, setDueOn] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const toggle = (m) => setPicked((prev) => { const next = new Map(prev); if (next.has(m.id)) next.delete(m.id); else next.set(m.id, m.name); return next; });

  const save = async () => {
    if (!picked.size) { setProblem('Choose at least one member.'); return; }
    setBusy(true); setProblem('');
    try {
      const out = await api(`/documents/${doc.id}/assignments`, { method: 'POST', body: JSON.stringify({ clientIds: [...picked.keys()], dueOn: dueOn || null }) });
      onDone(`${out.assigned} member${out.assigned === 1 ? '' : 's'} assigned${out.alreadyAssigned ? ` (${out.alreadyAssigned} already had it)` : ''}`);
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };

  return (
    <Modal open wide onClose={onClose} title="Assign members" sub={doc.title}
      footer={(
        <div className="flex gap-2 justify-end items-center flex-wrap">
          <span className="t-sub mr-auto text-sm">{picked.size} selected</span>
          <button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <Button loading={busy} onClick={save}>Assign</Button>
        </div>
      )}>
      <div className="grid gap-3">
        <input className="input" type="search" placeholder="Search members" aria-label="Search members" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        {error ? <p className="field-error">{errText(error)}</p> : loading && !data ? <Spinner /> : !data.members.length ? <p className="t-sub text-sm">No members match.</p> : (
          <div className="grid gap-1" style={{ maxHeight: 320, overflowY: 'auto' }}>
            {data.members.map((m) => (
              <label key={m.id} className="mp-row" style={{ cursor: 'pointer' }}>
                <input type="checkbox" checked={picked.has(m.id)} onChange={() => toggle(m)} />
                <span className="mp-row-main"><span className="mp-row-title block truncate">{m.name}</span><span className="mp-row-sub block truncate">{m.phone || m.email}</span></span>
              </label>
            ))}
          </div>
        )}
        <label className="field" style={{ maxWidth: 240 }}>
          <span className="field-label">Sign by<span style={{ color: 'var(--faint)', fontWeight: 500 }}> · optional</span></span>
          <input className="input" type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
        </label>
        {problem && <Notice tone="bad">{problem}</Notice>}
      </div>
    </Modal>
  );
}

function RenewModal({ doc, onClose, onDone }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const save = async () => {
    setBusy(true); setProblem('');
    try {
      const out = await api(`/documents/${doc.id}/renewal-requests`, { method: 'POST', body: JSON.stringify({ note: note.trim() || null }) });
      onDone(out.affected ? `${out.affected} member${out.affected === 1 ? '' : 's'} asked to sign again` : 'Request saved. Nobody had a current signature to renew.');
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Ask everyone to sign again?" sub={doc.title}
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={save}>Ask to sign again</Button></div>}>
      <div className="grid gap-3">
        <p className="text-sm">Everyone who has signed the current version will be asked to sign it again, for example for an annual renewal. Their earlier signatures are kept as history.</p>
        <label className="field">
          <span className="field-label">Message to members<span style={{ color: 'var(--faint)', fontWeight: 500 }}> · optional</span></span>
          <input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Our annual waiver renewal" />
        </label>
        {problem && <Notice tone="bad">{problem}</Notice>}
      </div>
    </Modal>
  );
}

/* ─────────────── versions ─────────────── */

function VersionsTab({ doc, canManage, onChanged }) {
  const [editing, setEditing] = useState(null); // { version } | { new: true }
  const [publishing, setPublishing] = useState(null);
  const [open, setOpen] = useState(() => new Set());
  const [confirm, confirmDialog] = useConfirm();
  const [problem, setProblem] = useState('');
  const draft = doc.versions.find((v) => v.status === 'DRAFT');
  const current = doc.versions.find((v) => v.status === 'PUBLISHED');

  const remove = async (v) => {
    if (!(await confirm({ title: `Delete draft version ${v.versionNumber}?`, body: 'Published versions are not affected.', confirmLabel: 'Delete draft' }))) return;
    setProblem('');
    try { await api(`/documents/versions/${v.id}`, { method: 'DELETE' }); onChanged('Draft deleted'); }
    catch (e) { setProblem(errText(e)); }
  };
  const viewFile = (v) => downloadFile(`/documents/versions/${v.id}/file`, v.fileName || fileNameFor(doc.title, `v${v.versionNumber}`)).catch((e) => setProblem(errText(e)));
  const toggle = (vid) => setOpen((s) => { const n = new Set(s); if (n.has(vid)) n.delete(vid); else n.add(vid); return n; });

  return (
    <div className="grid gap-4">
      {confirmDialog}
      {canManage && doc.status === 'ACTIVE' && !draft && <div><button className="btn-primary" onClick={() => setEditing({ new: true })}>New version</button></div>}
      {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}
      <div className="grid gap-3">
        {doc.versions.map((v) => (
          <div key={v.id} className="card p-4 grid gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="t-card">Version {v.versionNumber}</span>
              <Badge meta={VERSION_STATUS[v.status]} />
              {v.status !== 'DRAFT' && v.versionNumber > 1 && <span className="badge badge-plain">{v.requiresResign ? 'Members re-signed' : 'Minor correction'}</span>}
            </div>
            <div className="t-sub text-sm">
              {v.format === 'PDF' ? `PDF · ${v.fileName || 'document.pdf'}${v.fileSize != null ? ` · ${fileSize(v.fileSize)}` : ''}` : 'Text'}
              {v.publishedAt ? ` · published ${fmtWhen(v.publishedAt)}` : ` · last edited ${fmtWhen(v.updatedAt)}`}
              {v.contentSha256 && v.status !== 'DRAFT' ? ` · fingerprint ${shortHash(v.contentSha256)}` : ''}
            </div>
            {v.changeNote && <div className="text-sm">“{v.changeNote}”</div>}
            {v.format === 'TEXT' && open.has(v.id) && (
              <div className="text-sm rounded-xl p-3" style={{ whiteSpace: 'pre-wrap', background: 'rgb(var(--tint-rgb) / .04)', maxHeight: 360, overflowY: 'auto' }}>{v.bodyText}</div>
            )}
            <div className="flex gap-2 flex-wrap">
              {v.format === 'TEXT'
                ? <button className="btn-ghost btn-sm" onClick={() => toggle(v.id)}>{open.has(v.id) ? 'Hide text' : 'Read text'}</button>
                : <button className="btn-ghost btn-sm" onClick={() => viewFile(v)}>Download PDF</button>}
              {canManage && v.status === 'DRAFT' && doc.status === 'ACTIVE' && (
                <>
                  <button className="btn-secondary btn-sm" onClick={() => setEditing({ version: v })}>Edit</button>
                  <button className="btn-primary btn-sm" onClick={() => setPublishing(v)}>Publish</button>
                  {current && <button className="btn-ghost btn-sm" onClick={() => remove(v)}>Delete draft</button>}
                </>
              )}
            </div>
          </div>
        ))}
      </div>
      {editing && <VersionModal doc={doc} version={editing.version} base={current} onClose={() => setEditing(null)} onDone={(msg) => { setEditing(null); onChanged(msg); }} />}
      {publishing && <PublishModal version={publishing} hasPrevious={!!current} onClose={() => setPublishing(null)} onDone={(msg) => { setPublishing(null); onChanged(msg); }} />}
    </div>
  );
}

function VersionModal({ doc, version, base, onClose, onDone }) {
  const start = version || base;
  const [content, setContent] = useState(() => (start?.format === 'PDF'
    ? { format: 'PDF', fileDataUrl: null, fileName: version ? start.fileName : '', fileSize: version ? start.fileSize : null }
    : { format: 'TEXT', bodyText: start?.bodyText || '' }));
  const [changeNote, setChangeNote] = useState(version?.changeNote || '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const keepsFile = !!version && version.format === 'PDF' && content.format === 'PDF' && !content.fileDataUrl;

  const save = async () => {
    const err = contentError(content, { requireFile: !keepsFile });
    if (err) { setProblem(err); return; }
    setBusy(true); setProblem('');
    const body = { content: contentBody(content), changeNote: changeNote.trim() || null };
    try {
      if (version) await api(`/documents/versions/${version.id}`, { method: 'PATCH', body: JSON.stringify(keepsFile ? { changeNote: body.changeNote } : body) });
      else await api(`/documents/${doc.id}/versions`, { method: 'POST', body: JSON.stringify(body) });
      onDone(version ? 'Draft saved' : 'Draft created. Publish it when it is ready.');
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };

  return (
    <Modal open wide onClose={onClose} title={version ? `Edit draft version ${version.versionNumber}` : 'New version'} sub="Published versions never change; this becomes a new one"
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={save}>Save draft</Button></div>}>
      <div className="grid gap-4">
        <ContentEditor value={content} onChange={setContent} existingFile={version?.format === 'PDF' ? version : null} />
        <label className="field">
          <span className="field-label">What changed<span style={{ color: 'var(--faint)', fontWeight: 500 }}> · optional</span></span>
          <input className="input" maxLength={300} value={changeNote} onChange={(e) => setChangeNote(e.target.value)} placeholder="e.g. Added the towel rule" />
        </label>
        {problem && <Notice tone="bad">{problem}</Notice>}
      </div>
    </Modal>
  );
}

function PublishModal({ version, hasPrevious, onClose, onDone }) {
  const [resign, setResign] = useState('yes');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const publish = async () => {
    setBusy(true); setProblem('');
    try {
      await api(`/documents/versions/${version.id}/publish`, { method: 'POST', body: JSON.stringify({ requiresResign: !hasPrevious || resign === 'yes' }) });
      onDone(hasPrevious && resign === 'no' ? 'Published. Existing signatures still count.' : 'Published. Members are asked to sign it.');
    } catch (e) { setProblem(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Publish version ${version.versionNumber}?`}
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={publish}>Publish</Button></div>}>
      <div className="grid gap-3">
        <p className="text-sm">Once published, this version is fixed: it cannot be edited or deleted. Members read and sign exactly this text or file.</p>
        {hasPrevious && (
          <>
            <Seg value={resign} onChange={setResign} options={[{ value: 'yes', label: 'Everyone signs again' }, { value: 'no', label: 'Minor correction' }]} />
            <p className="t-sub text-sm">{resign === 'yes'
              ? 'Members who signed an earlier version are asked to sign this one. Their earlier signatures are kept.'
              : 'Use only for small fixes like typos. Existing signatures keep counting.'}</p>
          </>
        )}
        {problem && <Notice tone="bad">{problem}</Notice>}
      </div>
    </Modal>
  );
}

/* ─────────────── settings ─────────────── */

function SettingsTab({ doc, onChanged }) {
  const { data: list } = useFetch(() => api('/documents'), []);
  const initial = useMemo(() => settingsFromDocument(doc), [doc]);
  const [f, setF] = useState(initial);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [confirm, confirmDialog] = useConfirm();

  const save = async () => {
    const err = settingsError(f);
    if (err) { setProblem(err); return; }
    setBusy('save'); setProblem('');
    try { await api(`/documents/${doc.id}`, { method: 'PATCH', body: JSON.stringify(settingsBody(f)) }); onChanged('Settings saved'); }
    catch (e) { setProblem(errText(e)); } finally { setBusy(''); }
  };
  const setStatus = async (archive) => {
    if (archive && !(await confirm({ title: 'Archive this document?', body: 'Members will no longer be asked to sign it. Everything already signed is kept, and you can restore it later.', confirmLabel: 'Archive' }))) return;
    setBusy('status'); setProblem('');
    try { await api(`/documents/${doc.id}/${archive ? 'archive' : 'restore'}`, { method: 'POST' }); onChanged(archive ? 'Document archived' : 'Document restored'); }
    catch (e) { setProblem(errText(e)); } finally { setBusy(''); }
  };

  return (
    <div className="grid gap-4">
      {confirmDialog}
      <div className="card p-4 grid gap-4">
        <SettingsFields f={f} setF={setF} branches={list?.branches || []} />
        {f.requirement !== doc.requirement && (
          <Notice tone="warn">{f.requirement === 'ALL_MEMBERS'
            ? 'Every member will be asked to sign this document.'
            : 'Only members you assign will be asked to sign. Existing signatures are kept.'}</Notice>
        )}
        {problem && <Notice tone="bad">{problem}</Notice>}
        <div className="flex gap-2 justify-end"><Button loading={busy === 'save'} onClick={save}>Save settings</Button></div>
      </div>
      <div className="card p-4 flex items-center gap-3 flex-wrap">
        <div className="flex-1 min-w-0">
          <div className="t-card">{doc.status === 'ARCHIVED' ? 'Restore document' : 'Archive document'}</div>
          <div className="t-sub text-sm">{doc.status === 'ARCHIVED' ? 'Members will be asked to sign it again if they have not.' : 'Stop asking members to sign it. Nothing is deleted.'}</div>
        </div>
        {doc.status === 'ARCHIVED'
          ? <Button variant="secondary" loading={busy === 'status'} onClick={() => setStatus(false)}>Restore</Button>
          : <Button variant="danger-quiet" loading={busy === 'status'} onClick={() => setStatus(true)}>Archive</Button>}
      </div>
    </div>
  );
}
