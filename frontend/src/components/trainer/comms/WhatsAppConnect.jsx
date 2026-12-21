/**
 * WHATSAPP -- the gym's OWN number, connected with Meta's Embedded Signup,
 * and the UPI id that fee reminders' "Pay now" button pays.
 *
 * Connecting: "Connect WhatsApp" opens Meta's pop-up (Facebook's own SDK).
 * The owner logs in with Facebook, names the business, adds the gym's number
 * and types the OTP Meta sends. The pop-up hands this page a one-time code
 * (FB.login) and the new account's ids (a postMessage from facebook.com);
 * both go to the server, which finishes the connection with Barbell's app
 * secret. No key ever reaches this page.
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../../../api.js';
import { Card } from '../../UI.jsx';
import { Field, SectionHead, Tag, useApi } from './shared.jsx';

const SDK = 'https://connect.facebook.net/en_US/sdk.js';
const FB_ORIGINS = new Set(['https://www.facebook.com', 'https://web.facebook.com', 'https://business.facebook.com']);

/** Load and init Facebook's SDK once. Resolves with window.FB. */
function loadFacebook({ appId, version }) {
  if (window.FB) return Promise.resolve(window.FB);
  return new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB);
    };
    const s = document.createElement('script');
    s.src = SDK; s.async = true; s.defer = true; s.crossOrigin = 'anonymous';
    s.onerror = () => reject(new Error('Could not load Facebook. Check your connection, or turn off any blocker for facebook.com, and try again.'));
    document.body.appendChild(s);
  });
}

export default function WhatsAppConnect({ notify }) {
  const wa = useApi('/followups/whatsapp');
  const [busy, setBusy] = useState(false);
  const [upi, setUpi] = useState(null);
  const session = useRef({});

  useEffect(() => { if (wa.data && upi === null) setUpi({ id: wa.data.upi_id || '', name: wa.data.upi_name || '' }); }, [wa.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Meta's pop-up reports what was created (or that it was closed) by postMessage.
  useEffect(() => {
    const onMessage = (event) => {
      if (!FB_ORIGINS.has(event.origin)) return;
      let data;
      try { data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; } catch { return; }
      if (data?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (String(data.event || '').startsWith('FINISH')) {
        session.current.ids = { waba_id: data.data?.waba_id, phone_number_id: data.data?.phone_number_id, coexistence: data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' };
        finish();
      } else if (data.event === 'CANCEL' || data.event === 'ERROR') {
        session.current = {};
        setBusy(false);
        if (data.event === 'ERROR') notify(data.data?.error_message || 'WhatsApp sign-up stopped with an error. Please try again.', 'error');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Both halves arrive separately (the code from FB.login, the ids by message): send once both are here. */
  const finish = async () => {
    const { code, ids, sent } = session.current;
    if (!code || !ids?.waba_id || !ids?.phone_number_id || sent) return;
    session.current.sent = true;
    try {
      await api('/followups/whatsapp/connect', { method: 'POST', body: JSON.stringify({ code, ...ids }) });
      notify('WhatsApp connected. Fee reminders now go from your own number.');
      wa.reload();
    } catch (e) { notify(e.message, 'error'); } finally { session.current = {}; setBusy(false); }
  };

  const connect = async () => {
    const s = wa.data?.signup;
    if (!s) return;
    setBusy(true);
    session.current = {};
    try {
      const FB = await loadFacebook({ appId: s.app_id, version: s.graph_version });
      FB.login((response) => {
        const code = response?.authResponse?.code;
        if (!code) { setBusy(false); return; }        // closed or declined
        session.current.code = code;
        finish();
      }, {
        config_id: s.config_id, response_type: 'code', override_default_response_type: true,
        extras: { setup: {}, sessionInfoVersion: '3', ...(s.feature ? { featureType: s.feature } : {}) },
      });
    } catch (e) { setBusy(false); notify(e.message, 'error'); }
  };

  const disconnect = async () => {
    if (!window.confirm('Disconnect your WhatsApp number? Reminders stop going from it, and your WhatsApp templates must be approved again when you reconnect.')) return;
    try { await api('/followups/whatsapp', { method: 'DELETE' }); notify('WhatsApp disconnected'); wa.reload(); } catch (e) { notify(e.message, 'error'); }
  };

  const saveUpi = async () => {
    try {
      await api('/followups/whatsapp/upi', { method: 'PUT', body: JSON.stringify({ upi_id: upi.id.trim() || null, upi_name: upi.name.trim() || null }) });
      notify(upi.id.trim() ? 'UPI saved. Fee reminders will have a Pay now button.' : 'UPI removed');
      wa.reload();
    } catch (e) { notify(e.message, 'error'); }
  };

  if (wa.loading || !wa.data) return null;
  const d = wa.data;
  const inc = d.included || { limit: 0, used: 0 };

  return (
    <section>
      <SectionHead title="WhatsApp" action={d.connected ? <Tag tone="good">Connected</Tag> : <Tag tone="warn">Not connected</Tag>} />
      <Card className="p-5 space-y-5">
        {d.connected ? (
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="min-w-0">
              <div className="font-semibold text-[16px]" style={{ color: 'var(--ink)' }}>{d.name || 'Your gym'} · {d.number}</div>
              <div className="text-[13px]" style={{ color: 'var(--mute)' }}>Members get your reminders from this number, under your gym&apos;s name.</div>
            </div>
            <button type="button" className="btn-secondary btn-sm" onClick={disconnect}>Disconnect</button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-[14px]" style={{ color: 'var(--mute)' }}>
              Send fee and renewal reminders from <b>your gym&apos;s own WhatsApp number</b>. You log in with Facebook, add your number and type the code WhatsApp sends you. It takes about 5 minutes.
            </p>
            <button type="button" className="btn-primary" disabled={busy || !d.signup} onClick={connect}>{busy ? 'Waiting for WhatsApp…' : 'Connect WhatsApp'}</button>
            {!d.signup && <p className="text-[13px]" style={{ color: 'var(--mute)' }}>{d.mode === 'test' ? 'Test mode: WhatsApp messages are simulated, so you can try campaigns without connecting.' : 'Barbell is finishing WhatsApp setup. This button turns on soon.'}</p>}
            <p className="text-[12.5px]" style={{ color: 'var(--faint)' }}>If your number is on the WhatsApp or WhatsApp Business app today, WhatsApp may ask you to move it. Use a number you can receive an SMS or call on.</p>
          </div>
        )}

        {inc.limit > 0 && (
          <div className="rounded-xl p-3 text-[14px]" style={{ background: 'var(--panel-2, var(--bg))', color: 'var(--ink)' }}>
            <b className="tabular-nums">{inc.used} of {inc.limit}</b> free reminders used this month. Fee and renewal reminders are included in your plan up to {inc.limit} a month; after that, and for offers, your WhatsApp messages pack is used.
          </div>
        )}

        {upi && (
          <div className="space-y-3 pt-1">
            <div className="text-[14px] font-semibold" style={{ color: 'var(--ink)' }}>Get paid from the reminder</div>
            <p className="text-[13px] -mt-2" style={{ color: 'var(--mute)' }}>Fee reminders get a <b>Pay now</b> button. It opens the member&apos;s UPI app (GPay, PhonePe, Paytm) with your UPI id and the amount filled in. The money comes straight to you.</p>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Your UPI id" hint="e.g. ironforge@okhdfcbank"><input className="input w-full" value={upi.id} maxLength={120} autoCapitalize="none" spellCheck={false} onChange={(e) => setUpi({ ...upi, id: e.target.value })} /></Field>
              <Field label="Name shown in the UPI app" hint="Leave empty to use your gym's name."><input className="input w-full" value={upi.name} maxLength={50} onChange={(e) => setUpi({ ...upi, name: e.target.value })} /></Field>
            </div>
            <button type="button" className="btn-primary" onClick={saveUpi}>Save</button>
          </div>
        )}
      </Card>
    </section>
  );
}
