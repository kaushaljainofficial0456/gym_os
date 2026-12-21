/**
 * PAY YOUR FEE — /pay/:token
 *
 * PUBLIC on purpose. It is opened from a fee reminder's "Pay now" button on
 * WhatsApp, usually on a phone that has never signed in to Barbell (many
 * members the gym imported have no account at all).
 *
 * It shows what that member owes their gym right now and a "Pay with UPI"
 * button that opens their UPI app (GPay, PhonePe, Paytm, BHIM...) with the
 * gym's UPI id and the amount filled in. The money goes straight to the
 * gym. On a computer, the same payment is a QR code to scan.
 *
 * Barbell never sees the money, so it cannot confirm it. "I've paid" tells
 * the gym, which checks its UPI app and records it (that also stops the
 * reminders). What the link reveals is deliberately thin: the gym's name,
 * the member's first name and the amount.
 */
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../api.js';
import Logo from '../../components/Logo.jsx';

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');

export default function PayFee() {
  const { token } = useParams();
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [reference, setReference] = useState('');
  const [told, setTold] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api(`/followups/pay/${encodeURIComponent(token)}`)
      .then((r) => { if (alive) setD(r); })
      .catch((e) => { if (alive) setError(e.message || 'Could not open this link'); });
    return () => { alive = false; };
  }, [token]);

  const tellGym = async () => {
    setBusy(true); setError('');
    try {
      await api(`/followups/pay/${encodeURIComponent(token)}/paid`, { method: 'POST', body: JSON.stringify({ reference: reference.trim() || null }) });
      setTold(true);
    } catch (e) { setError(e.message || 'Could not send that. Please tell the front desk.'); } finally { setBusy(false); }
  };

  const btn = { minHeight: 48, background: 'var(--accent)', color: 'var(--accent-contrast)' };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-5 py-10" style={{ background: 'var(--bg)' }}>
      <div className="flex items-center gap-2 mb-6">
        <Logo alt="" aria-hidden="true" className="w-7 h-7 rounded-lg object-cover" />
        <span className="font-brand text-[13px] font-bold" style={{ color: 'var(--ink)', letterSpacing: '.02em' }}>Barbell</span>
      </div>

      <div className="w-full max-w-sm rounded-3xl p-6 text-center" style={{ background: 'var(--panel)', border: '1px solid var(--line)', boxShadow: 'var(--e-3)' }}>
        {!d && !error && <div className="text-[13px] py-8" style={{ color: 'var(--mute)' }}>Opening…</div>}

        {!d && error && (
          <>
            <h1 className="font-black text-[22px]" style={{ color: 'var(--ink)' }}>This link does not work</h1>
            <p className="text-[13px] mt-2" style={{ color: 'var(--mute)' }}>It may have been copied wrongly. Please pay at your gym&apos;s front desk.</p>
          </>
        )}

        {d && (
          <>
            <div className="text-[11px] uppercase tracking-[.18em] mb-3" style={{ color: 'var(--faint)' }}>{d.gym}</div>
            {d.amount > 0 ? (
              <>
                <p className="text-[14px]" style={{ color: 'var(--mute)' }}>{d.name ? `Hi ${d.name}, your` : 'Your'} membership fee due is</p>
                <div className="font-black tabular-nums mt-1" style={{ fontSize: 40, color: 'var(--ink)' }}>{inr(d.amount)}</div>

                {d.upi?.link ? (
                  <>
                    {isPhone() ? (
                      <a href={d.upi.link} className="w-full mt-5 rounded-xl font-semibold text-[15px] flex items-center justify-center" style={btn}>Pay {inr(d.amount)} with UPI</a>
                    ) : (
                      <div className="mt-5 flex flex-col items-center gap-2">
                        <div className="p-3 rounded-2xl" style={{ background: '#fff' }}><QRCodeSVG value={d.upi.link} size={184} /></div>
                        <p className="text-[12.5px]" style={{ color: 'var(--mute)' }}>Scan with any UPI app to pay {inr(d.amount)}</p>
                      </div>
                    )}
                    <p className="text-[12px] mt-3" style={{ color: 'var(--faint)' }}>Paid to {d.upi.payee} · {d.upi.id}</p>

                    <div className="mt-6 pt-5 text-left" style={{ borderTop: '1px solid var(--line)' }}>
                      {told ? (
                        <p role="status" className="text-[14px] text-center" style={{ color: 'var(--ink)' }}>Thank you. {d.gym} will check it and update your membership.</p>
                      ) : (
                        <>
                          <div className="text-[14px] font-semibold" style={{ color: 'var(--ink)' }}>Already paid?</div>
                          <label className="block text-[12.5px] mt-2" style={{ color: 'var(--mute)' }} htmlFor="upi-ref">UPI reference number (optional)</label>
                          <input id="upi-ref" className="input w-full mt-1" inputMode="numeric" maxLength={40} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="12-digit UTR from your UPI app" />
                          <button type="button" className="w-full mt-3 rounded-xl font-semibold text-[14px] btn-secondary" style={{ minHeight: 44 }} disabled={busy} onClick={tellGym}>{busy ? 'Sending…' : "I've paid, tell the gym"}</button>
                        </>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="text-[14px] mt-5" style={{ color: 'var(--mute)' }}>Please pay at the front desk by cash, UPI or card.</p>
                )}
              </>
            ) : (
              <>
                <h1 className="font-black text-[22px]" style={{ color: 'var(--ink)' }}>Nothing to pay</h1>
                <p className="text-[13px] mt-2" style={{ color: 'var(--mute)' }}>{d.name ? `Thanks, ${d.name}. ` : ''}Your membership fees are all paid.</p>
              </>
            )}
            {error && <p role="alert" className="text-[13px] mt-3" style={{ color: 'var(--bad)' }}>{error}</p>}
          </>
        )}
      </div>
      <p className="text-[11px] mt-5 max-w-sm text-center" style={{ color: 'var(--faint)' }}>Payments go directly to your gym. Barbell never holds your money.</p>
    </div>
  );
}
