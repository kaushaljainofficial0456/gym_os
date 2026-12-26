import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from './auth.jsx';
import { ThemeProvider } from './themeContext.jsx';
import { BrandProvider } from './brand/BrandProvider.jsx';
import { UnitsProvider } from './unitsContext.jsx';
import { CookieConsentProvider } from './components/CookieConsent.jsx';
import { ErrorBoundary } from './components/ErrorBoundary.jsx';
import App from './App.jsx';
import IntroSplash from './components/IntroSplash.jsx';
import { reloadForNewVersion } from './lazyWithReload.js';
import { warming } from './tabs.js';
import { registerNotificationWorker } from './reminders.js';
import { countVisit } from '../site/visit.js';
// MONITORING (Grafana Faro) starts once the app has drawn and the browser
// is idle. Imported first, it was 72 kB (gzipped) of the first download --
// the app's own initial JavaScript is 94 kB -- parsed before anything could
// paint, and its tracing wrapped every request from the very first one.
// Production builds only; never under test automation (navigator.webdriver),
// so test runs don't report into the real dashboard.
if (import.meta.env.PROD && !navigator.webdriver) {
  const startMonitoring = () => { import('./monitoring/faro.js').catch(() => { /* monitoring is optional */ }); };
  const whenIdle = () => (window.requestIdleCallback ? window.requestIdleCallback(startMonitoring, { timeout: 5000 }) : setTimeout(startMonitoring, 3000));
  if (document.readyState === 'complete') whenIdle();
  else window.addEventListener('load', whenIdle, { once: true });
}

// Vite reports a failed preload of a screen's code here. After a deploy that
// means this tab is running the previous version: reload into the new one.
window.addEventListener('vite:preloadError', (event) => {
  // A tab's code being fetched ahead of time (tabs.js): nobody is waiting for
  // it, so a dropped connection must not reload the page under someone's
  // hands. If they do open that tab, lazyWithReload deals with it there.
  if (warming.now) return;
  if (reloadForNewVersion()) event.preventDefault();
});
import './theme.css';

// Apply dark class immediately to prevent flash
const stored = localStorage.getItem('sk-os-theme');
document.documentElement.classList.add(stored === 'light' ? 'light' : 'dark');

// Shows reminders as system notifications (public/sw.js). After load, so
// it never competes with the first paint.
window.addEventListener('load', registerNotificationWorker, { once: true });
// The server leaves out anyone signed in.
if (import.meta.env.PROD) window.addEventListener('load', countVisit, { once: true });

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ThemeProvider>
        {/* A gym's own colours, name and logo -- inside both providers it
            reads: the signed-in user's gym, and light or dark. */}
        <BrandProvider>
          {/* Inside AuthProvider because it reads the signed-in user's own
              profile; outside the router so one fetch serves every page
              and no two screens can disagree about which unit they are
              in. */}
          <UnitsProvider>
          {/* Outermost safety net -- catches a crash anywhere App.jsx's own
              routing/layout logic hits, on top of the per-page boundaries
              inside it (see App.jsx's page() helper) which handle the far
              more common case of one page's own render logic breaking. */}
          <CookieConsentProvider>
          <ErrorBoundary title="Barbell hit an unexpected error" message="The app ran into a problem it couldn't recover from on its own. It's been reported — try reloading.">
            <App />
          </ErrorBoundary>
          {/* The logo reveal, once per launch, over whatever loads first. */}
          <IntroSplash />
          </CookieConsentProvider>
          </UnitsProvider>
        </BrandProvider>
        </ThemeProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
);
