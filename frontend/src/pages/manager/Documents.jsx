/**
 * DOCUMENTS -- the gym's waivers, contracts and policies, and how many
 * members have signed each. Owners (and managers with documents.manage)
 * create them here; anyone with documents.view sees the status.
 * GET/POST /api/documents (routes/documents.js) decide every permission.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty, Modal, Button, Toast } from '../../components/UI.jsx';
import { usePortal, Forbidden, Notice } from './portal.jsx';
import { Badge, VERSION_STATUS, errText, fmtDay } from '../../components/documents/docShared.jsx';
import {
  SettingsFields, ContentEditor, emptySettings, settingsBody, settingsError, contentBody, contentError, LEGAL_NOTE,
} from '../../components/documents/DocumentForms.jsx';

export default function Documents() {
  const portal = usePortal();
  const nav = useNavigate();
  const allowed = portal.can('documents.view', 'documents.manage');
  const { data, loading, error, reload } = useFetch(() => (allowed ? api('/documents') : Promise.resolve(null)), [allowed]);
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState('');

  if (!allowed) return <Forbidden what="documents" />;
  const canManage = !!data?.canManage;
  const docs = data?.documents || [];
  const active = docs.filter((d) => d.status === 'ACTIVE');
  const archived = docs.filter((d) => d.status === 'ARCHIVED');
  const waiting = active.reduce((n, d) => n + (d.counts.total - d.counts.SIGNED), 0);

  return (
    <div className="grid gap-5">
      <Toast message={toast} onDone={() => setToast('')} />
      <PageHeader title="Documents" sub={data ? (active.length ? `${active.length} in use · ${waiting} signature${waiting === 1 ? '' : 's'} outstanding` : 'Waivers, contracts and policies your members accept') : ' '}
        right={canManage && <button className="btn-primary" onClick={() => setCreating(true)}>New document</button>} />
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : !docs.length ? (
        <Empty icon="doc" title="No documents yet" hint="Add your liability waiver, membership contract or house rules. Members read and sign them in their app."
          action={canManage && <button className="btn-primary" onClick={() => setCreating(true)}>New document</button>} />
      ) : (
        <>
          <DocList docs={active} onOpen={(d) => nav(`/manager/documents/${d.id}`)} />
          {archived.length > 0 && (
            <div className="grid gap-2">
              <h2 className="t-card">Archived</h2>
              <DocList docs={archived} onOpen={(d) => nav(`/manager/documents/${d.id}`)} />
            </div>
          )}
        </>
      )}
      {creating && <CreateModal branches={data?.branches || []} onClose={() => setCreating(false)}
        onDone={(doc, published) => { setCreating(false); setToast(published ? 'Document published' : 'Draft saved'); nav(`/manager/documents/${doc.id}`); }} />}
    </div>
  );
}

function DocList({ docs, onOpen }) {
  return (
    <div className="card p-3 mp-list">
      {docs.map((d) => {
        const c = d.counts;
        const live = !!d.currentVersion;
        return (
          <button key={d.id} className="mp-row text-left w-full" onClick={() => onOpen(d)}>
            <span className="mp-row-main">
              <span className="mp-row-title flex items-center gap-2 flex-wrap">
                <span className="truncate">{d.title}</span>
                <span className="badge badge-plain">{d.kindLabel}</span>
                {d.status === 'ARCHIVED' ? <span className="badge">Archived</span> : !live ? <Badge meta={VERSION_STATUS.DRAFT} /> : null}
                {live && d.draftVersionNumber && <span className="badge badge-accent">Draft v{d.draftVersionNumber}</span>}
              </span>
              <span className="mp-row-sub block truncate">
                {d.requirement === 'ALL_MEMBERS' ? 'Every member' : 'Chosen members'}
                {live ? ` · version ${d.currentVersion.versionNumber}, published ${fmtDay(d.currentVersion.publishedAt)}` : ' · not published yet'}
                {d.renewalMonths ? ` · renews every ${d.renewalMonths} months` : ''}
                {d.branchName ? ` · ${d.branchName}` : ''}
              </span>
            </span>
            {live && d.status === 'ACTIVE' && (
              <span className="text-right shrink-0">
                <span className="block font-semibold tabular-nums">{c.SIGNED}/{c.total}</span>
                <span className="mp-row-sub">signed</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function CreateModal({ branches, onClose, onDone }) {
  const [f, setF] = useState(emptySettings);
  const [content, setContent] = useState({ format: 'TEXT', bodyText: '' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const save = async (publish) => {
    const problem = settingsError(f) || contentError(content);
    if (problem) { setError(problem); return; }
    setBusy(publish ? 'publish' : 'draft'); setError('');
    try {
      const doc = await api('/documents', { method: 'POST', body: JSON.stringify({ ...settingsBody(f), content: contentBody(content), publish }) });
      onDone(doc, publish);
    } catch (e) { setError(errText(e)); setBusy(''); }
  };

  return (
    <Modal open wide onClose={onClose} title="New document" sub="Members see it once it is published"
      footer={(
        <div className="flex gap-2 justify-end flex-wrap">
          <button className="btn-secondary" onClick={onClose} disabled={!!busy}>Cancel</button>
          <Button variant="secondary" loading={busy === 'draft'} disabled={!!busy} onClick={() => save(false)}>Save as draft</Button>
          <Button loading={busy === 'publish'} disabled={!!busy} onClick={() => save(true)}>Publish</Button>
        </div>
      )}>
      <div className="grid gap-5">
        <SettingsFields f={f} setF={setF} branches={branches} />
        <ContentEditor value={content} onChange={setContent} />
        <p className="t-sub" style={{ fontSize: '.75rem' }}>{LEGAL_NOTE}</p>
        {error && <Notice tone="bad">{error}</Notice>}
      </div>
    </Modal>
  );
}
