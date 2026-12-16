/**
 * The health declaration form. Used by the member in their own app (the
 * "Before you train" sheet, HealthDeclarationGate.jsx) and at the front desk
 * on the gym's device (pages/manager/HealthModal.jsx), so both ask the same
 * thing in the same way. The questions, the confirmation text and the
 * version all come from the server (services/manager/healthDeclaration.js);
 * nothing about the form is decided here.
 *
 * Every question needs an explicit Yes or No (a blank is not a "no"), a yes
 * needs a few words, and the member confirms their answers by ticking the
 * box and typing their full name. The server checks all of it again.
 *
 * The gym's liability waiver is NOT part of this form: it is a gym document
 * (docs/GYM_OPERATIONS.md §14), signed in the next step of the same sheet.
 */
import { useState } from 'react';

const choice = (on) => ({
  minWidth: 64, padding: '7px 14px', borderRadius: 9, fontWeight: 650, fontSize: '.86rem',
  border: `1px solid ${on ? 'var(--accent)' : 'var(--line)'}`,
  background: on ? 'var(--accent-soft)' : 'transparent',
  color: on ? 'var(--accent)' : 'var(--ink)',
});

export default function HealthDeclarationForm({ form, defaultName = '', submitLabel = 'Submit', onSubmit, onCancel, cancelLabel = 'Cancel' }) {
  const [answers, setAnswers] = useState({});
  const [details, setDetails] = useState('');
  const [agree, setAgree] = useState(false);
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const anyYes = form.questions.some((q) => answers[q.id] === true);
  const unanswered = form.questions.filter((q) => typeof answers[q.id] !== 'boolean').length;

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (unanswered) { setError(`Answer every question (${unanswered} left).`); return; }
    if (anyYes && details.trim().length < 3) { setError('You answered yes to a question. Tell us a little about it.'); return; }
    if (!agree) { setError('Tick the box to confirm your answers.'); return; }
    if (name.trim().length < 2) { setError('Type your full name to sign.'); return; }
    setBusy(true);
    try {
      await onSubmit({ answers, details: details.trim(), agree, signedName: name.trim(), version: form.version });
    } catch (err) {
      setError(err?.message || 'Could not save. Try again.');
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-5" noValidate>
      <fieldset className="grid gap-3" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="font-semibold mb-1">Health questions</legend>
        {form.questions.map((q, i) => (
          <div key={q.id} role="radiogroup" aria-label={q.text}
            style={{ display: 'grid', gap: 8, paddingBottom: 12, borderBottom: '1px solid var(--line)' }}>
            <div style={{ fontSize: '.92rem', lineHeight: 1.45 }}><span style={{ color: 'var(--mute)' }}>{i + 1}.</span> {q.text}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {[[true, 'Yes'], [false, 'No']].map(([v, label]) => (
                <button key={label} type="button" role="radio" aria-checked={answers[q.id] === v}
                  style={choice(answers[q.id] === v)} onClick={() => setAnswers((a) => ({ ...a, [q.id]: v }))}>{label}</button>
              ))}
            </div>
          </div>
        ))}
      </fieldset>

      {anyYes && (
        <label className="grid gap-2">
          <span className="font-semibold">Tell us about your "yes" answers</span>
          <span style={{ fontSize: '.82rem', color: 'var(--mute)' }}>For example the condition, when it started, and anything the staff should know. Please check with a doctor before you start or step up training.</span>
          <textarea className="input" rows={3} maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)} />
        </label>
      )}

      <div className="grid gap-2">
        <div className="font-semibold">Confirm your answers</div>
        <div tabIndex={0} aria-label="What you confirm"
          style={{ maxHeight: 180, overflowY: 'auto', whiteSpace: 'pre-line', fontSize: '.84rem', lineHeight: 1.55, padding: 12, borderRadius: 10, border: '1px solid var(--line)', color: 'var(--mute)' }}>
          {form.attestation}
        </div>
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: '.9rem' }}>
          <input type="checkbox" aria-label="I confirm the statements above" checked={agree} onChange={(e) => setAgree(e.target.checked)} style={{ marginTop: 3, width: 18, height: 18, accentColor: 'var(--accent)' }} />
          <span>I confirm the statements above.</span>
        </label>
      </div>

      <label className="grid gap-2">
        <span className="font-semibold">Type your full name to sign</span>
        <input className="input" autoComplete="name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      </label>

      {error && <div role="alert" style={{ color: 'rgb(var(--bad-rgb))', fontSize: '.88rem' }}>{error}</div>}

      <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        {onCancel && <button type="button" className="btn-ghost" onClick={onCancel} disabled={busy}>{cancelLabel}</button>}
        <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
      </div>
    </form>
  );
}
