/**
 * RAISE A CONCERN -- the private form.
 *
 * There is no public option, on purpose: a member reporting a dirty
 * washroom or a trainer who keeps skipping sessions should never have to
 * do it in front of other members. The line under the form says exactly
 * who will see it, and changes with the category -- that copy comes from
 * the server's visibility table (GET /api/concerns/options), not from here.
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { Modal, Spinner, ErrorState } from '../UI.jsx';
import { useFetch } from '../../utils.js';
import Icon from '../Icon.jsx';
import { concernError, readAsDataUrl } from './concernsShared.jsx';

/**
 * @param {{ onClose: () => void, onSent?: () => void }} props
 */
export default function RaiseConcernSheet({ onClose, onSent }) {
  const opts = useFetch(() => api('/concerns/options'));
  const [category, setCategory] = useState('');
  const [message, setMessage] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [photo, setPhoto] = useState(/** @type {{ dataUrl: string, name: string } | null} */ (null));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sent, setSent] = useState(false);
  const fileRef = useRef(/** @type {HTMLInputElement | null} */ (null));

  const o = opts.data;
  const cats = o?.categories || [];
  const chosen = cats.find((c) => c.key === category) || null;
  const min = o?.message_min ?? 10;
  const max = o?.message_max ?? 1000;
  const trimmedLen = message.trim().length;
  const ready = !!chosen && trimmedLen >= min && trimmedLen <= max && !busy;

  // Anonymous only exists for the categories that allow it.
  useEffect(() => { if (!chosen?.anonymous_allowed) setAnonymous(false); }, [chosen]);

  const pickPhoto = async (/** @type {import('react').ChangeEvent<HTMLInputElement>} */ e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr('');
    const types = o?.photo_types || ['image/jpeg', 'image/png', 'image/webp'];
    if (!types.includes(file.type)) { setErr('Photos must be JPG, PNG or WebP.'); return; }
    if (file.size > (o?.photo_max_bytes ?? 5 * 1024 * 1024)) { setErr('Photos must be 5 MB or smaller.'); return; }
    try { setPhoto({ dataUrl: await readAsDataUrl(file), name: file.name }); } catch (x) { setErr(concernError(x)); }
  };

  const submit = async () => {
    if (!ready || !chosen) return;
    setBusy(true); setErr('');
    try {
      await api('/concerns', {
        method: 'POST',
        body: JSON.stringify({
          category: chosen.key,
          message: message.trim(),
          is_anonymous: chosen.anonymous_allowed ? anonymous : false,
          ...(photo ? { photo: photo.dataUrl } : {}),
        }),
      });
      setSent(true);
      onSent?.();
    } catch (e) {
      setErr(concernError(e));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <Modal open onClose={onClose} title="Sent to the owner"
        footer={<button type="button" onClick={onClose} className="btn-primary w-full">Done</button>}>
        <div className="text-center py-4">
          <div className="mx-auto mb-3 w-12 h-12 rounded-full grid place-items-center" style={{ background: 'rgb(var(--good-rgb) / .14)', color: 'var(--good)' }}>
            <Icon name="check" size={22} />
          </div>
          <p className="text-[13px] leading-relaxed" style={{ color: 'var(--ink)' }}>
            Thanks for telling us. {chosen?.privacy}
          </p>
          <p className="text-[12px] mt-2" style={{ color: 'var(--mute)' }}>
            You can follow it under Profile, in My concerns.
          </p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open onClose={onClose} title="Raise a concern" sub="Privately, to your gym. Never posted in the community."
      footer={o ? (
        <button type="button" onClick={submit} disabled={!ready} className="btn-primary w-full" aria-busy={busy || undefined}>
          {busy ? 'Sending…' : 'Send privately'}
        </button>
      ) : null}>
      {opts.loading && !o ? <Spinner label="Loading" /> : opts.error && !o ? (
        <ErrorState error={opts.error} onRetry={opts.reload} />
      ) : (
        <div className="space-y-4">
          <fieldset>
            <legend className="text-[11px] font-bold uppercase tracking-[.14em] mb-2" style={{ color: 'var(--mute)' }}>What is it about?</legend>
            <div className="grid grid-cols-2 gap-2" role="radiogroup">
              {cats.map((c) => {
                const on = c.key === category;
                return (
                  <button key={c.key} type="button" role="radio" aria-checked={on}
                    onClick={() => setCategory(c.key)}
                    className="text-left rounded-xl px-3 py-2.5 transition-transform active:scale-[.98]"
                    style={{
                      minHeight: 56,
                      background: on ? 'var(--accent-soft)' : 'var(--panel)',
                      border: `1px solid ${on ? 'var(--accent)' : 'var(--line)'}`,
                      color: 'var(--ink)',
                    }}>
                    <div className="font-semibold text-[13px]">{c.label}</div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--mute)' }}>{c.hint}</div>
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div>
            <label htmlFor="concern-message" className="text-[11px] font-bold uppercase tracking-[.14em]" style={{ color: 'var(--mute)' }}>Tell us what happened</label>
            <textarea id="concern-message" value={message} maxLength={max}
              onChange={(e) => setMessage(e.target.value)}
              rows={5}
              placeholder="e.g. The second treadmill from the left stops after a minute."
              className="input w-full mt-2 rounded-xl p-3 text-[14px]"
              style={{ resize: 'vertical', background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)' }} />
            <div className="flex justify-between text-[11px] mt-1" style={{ color: trimmedLen > 0 && trimmedLen < min ? 'var(--warn)' : 'var(--faint)' }}>
              <span>{trimmedLen > 0 && trimmedLen < min ? `At least ${min} characters` : ' '}</span>
              <span aria-live="polite">{trimmedLen}/{max}</span>
            </div>
          </div>

          {o?.photo_enabled && (
            <div>
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={pickPhoto} aria-label="Attach a photo" />
              {photo ? (
                <div className="flex items-center gap-3 rounded-xl p-2" style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}>
                  <img src={photo.dataUrl} alt="" className="w-14 h-14 rounded-lg object-cover" />
                  <span className="flex-1 min-w-0 truncate text-[12px]" style={{ color: 'var(--ink)' }}>{photo.name}</span>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setPhoto(null)}>Remove</button>
                </div>
              ) : (
                <button type="button" onClick={() => fileRef.current?.click()}
                  className="w-full rounded-xl flex items-center justify-center gap-2 text-[13px] font-semibold"
                  style={{ minHeight: 46, border: '1px dashed var(--line)', color: 'var(--ink)', background: 'transparent' }}>
                  <Icon name="camera" size={18} /> Add a photo (optional)
                </button>
              )}
            </div>
          )}

          {chosen?.anonymous_allowed && (
            <label className="flex items-start gap-3 rounded-xl p-3 cursor-pointer" style={{ border: '1px solid var(--line)', background: 'var(--panel)' }}>
              <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} className="mt-0.5 w-5 h-5" style={{ accentColor: 'var(--accent)' }} />
              <span>
                <span className="block font-semibold text-[13px]" style={{ color: 'var(--ink)' }}>Send anonymously</span>
                <span className="block text-[11.5px] mt-0.5" style={{ color: 'var(--mute)' }}>The owner won't see your name. You'll still see it in My concerns.</span>
              </span>
            </label>
          )}

          <p className="flex items-start gap-2 text-[12px] leading-relaxed" style={{ color: 'var(--mute)' }}>
            <Icon name="lock" size={14} />
            <span>{chosen ? chosen.privacy : 'Pick a category to see exactly who can read it.'}</span>
          </p>

          {err && <p role="alert" className="text-[12.5px]" style={{ color: 'var(--bad)' }}>{err}</p>}
        </div>
      )}
    </Modal>
  );
}
