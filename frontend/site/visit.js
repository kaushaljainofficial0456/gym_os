// Counts this page load on our own server (backend/src/routes/visit.js): no
// cookie, nothing stored here, no outside service. Shared by the landing
// page and the app. Not sent under test automation, or when the person
// turned analytics off.
export function countVisit() {
  try {
    if (navigator.webdriver || navigator.globalPrivacyControl) return;
    if (JSON.parse(localStorage.getItem('sk_cookie_consent') || 'null')?.categories?.analytics === false) return;
  } catch { /* storage blocked: nothing was turned off */ }
  try {
    fetch('/api/visit', {
      method: 'POST', credentials: 'include', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // The first part only: the rest can be a private link.
        path: `/${location.pathname.split('/')[1] || ''}`.slice(0, 300),
        referrer: document.referrer ? new URL(document.referrer).origin : '',
        utm: (new URLSearchParams(location.search).get('utm_source') || '').slice(0, 200),
      }),
    }).catch(() => {});
  } catch { /* a visit that is not counted is not a problem */ }
}
