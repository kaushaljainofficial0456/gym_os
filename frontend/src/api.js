// F-05 hardening: the JWT itself is NEVER persisted client-side anymore --
// the backend's httpOnly sk_token cookie (set on every login/register/
// google/setup-org/switch-gym/enrollment response -- see auth.js's
// setAuthCookie, called by every one of those routes) is the sole
// authentication mechanism from here on. api()/downloadFile() below rely
// entirely on `credentials: 'include'` sending that cookie; neither reads
// nor sends an Authorization header anymore. USER_KEY still persists the
// non-sensitive profile object (name/role/org -- never a bearer
// credential) purely so the UI can render an optimistic "logged in"
// state on first paint before /auth/me's cookie-authenticated response
// comes back; even a full XSS reading it gains only display data, not a
// way to authenticate as this user anywhere.
const USER_KEY = 'pos_user';
const RETURN_TO_KEY = 'pos_return_to';

// Preserves where a not-logged-in visitor was trying to go (currently:
// a shared-meal preview) through the login/signup flow, so a successful
// auth returns them there instead of the default client home -- without
// auto-completing whatever action they were about to take (Login/SignUp
// consume this to decide WHERE to navigate; they never act on the
// visitor's behalf). sessionStorage, not localStorage: this is a single
// pending navigation for the current tab's session, not a persisted
// preference that should survive after being consumed or across tabs.
export const setReturnTo = (path) => { try { sessionStorage.setItem(RETURN_TO_KEY, path); } catch { /* storage unavailable -- return-to is a convenience, not required */ } };
/** Read the return path without using it up. Only a path on this site. */
export const peekReturnTo = () => {
  try {
    const v = sessionStorage.getItem(RETURN_TO_KEY);
    return v && v.startsWith('/') && !v.startsWith('//') ? v : null;
  } catch { return null; }
};
export const consumeReturnTo = () => {
  try {
    const v = sessionStorage.getItem(RETURN_TO_KEY);
    if (v) sessionStorage.removeItem(RETURN_TO_KEY);
    return v || null;
  } catch { return null; }
};

export const getStoredUser = () => {
  try { return JSON.parse(localStorage.getItem(USER_KEY)); } catch { return null; }
};
// `token` is intentionally accepted-and-ignored (not destructured out) --
// every caller still passes the login/register/etc. response object
// wholesale, and that response DOES still carry a `token` field (the
// backend hands it back for any non-browser caller of these same routes);
// this app just no longer does anything with it, the cookie already set
// alongside it is what matters now.
export const setSession = ({ user }) => {
  forgetScreens();   // a new sign-in starts with nothing remembered
  localStorage.setItem(USER_KEY, JSON.stringify(user));
};
export const setStoredUser = (user) => { localStorage.setItem(USER_KEY, JSON.stringify(user)); };
// Clears the httpOnly cookie server-side (see routes/auth.js's POST
// /auth/logout -- client-side JS cannot read OR delete an httpOnly cookie
// itself, that's the point of httpOnly, so a real network call is the only
// way "log out" can actually end the session rather than just forgetting
// local UI state).
//
// RETURNS A PROMISE, and every caller that follows it with a navigation
// MUST await it. Root cause of "Sign out doesn't work": this used to fire
// the fetch and immediately drop the promise, and auth.jsx's logout() set
// `location.href` on the very next line -- a full-page navigation cancels
// in-flight requests, so the browser tore the logout POST down before it
// reached the server. The sk_token cookie therefore survived; the reloaded
// page's /auth/me authenticated with it perfectly happily, and App.jsx's
// <GuestOnly> saw an authenticated user sitting on /login and redirected
// straight back into the app -- so clicking "Sign out" looked like it did
// nothing at all.
//
// Never rejects: the state THIS browser controls (the stored user) is
// cleared first and unconditionally, so awaiting this can delay a logout
// on a slow/offline network but can never block or break one.
export const clearSession = () => {
  clearStoredUser();
  return fetch('/api/auth/logout', { method: 'POST', credentials: 'include' })
    .then(() => {}, () => {});
};

// The local half of clearSession, WITHOUT the server round-trip -- for the
// callers that only need to drop this browser's optimistic UI state and
// know the cookie is already being dealt with (or can't be: no network).
// Exists so a failed /auth/me doesn't fire a SECOND, redundant logout POST
// on top of the one api()'s own 401 branch already sent -- that pair was
// visible in the server log as two POST /auth/logout per anonymous page
// load, one of them pure waste.
export const clearStoredUser = () => { localStorage.removeItem(USER_KEY); forgetScreens(); };

/*
 * SCREEN MEMORY -- the last answer to each GET, so a screen opened again can
 * be drawn at once (utils.js useFetch replays the screen's own loader on
 * these answers before the browser paints, then refreshes from the server).
 *
 * Raw answers, not finished screens: each screen rebuilds its data with its
 * own code, so two screens reading one address can never mix. Kept per
 * signed-in user and gym, as text (a screen editing what it got cannot
 * change what is remembered), in this tab's memory only. Forgotten on
 * sign-in, sign-out and after ANY change the user saves (POST/PUT/PATCH/
 * DELETE), so nothing from before your own edit is ever shown. The oldest
 * go once there are 150.
 */
const answers = new Map();
const inflight = new Map();   // see api()
const ANSWERS_MAX = 150;
const whoKey = () => { try { const u = JSON.parse(localStorage.getItem(USER_KEY) || 'null'); return `${u?.id || ''}|${u?.org_id || u?.orgId || ''}|${u?.role || ''}`; } catch { return ''; } };
// Also stops sharing reads already on their way: one that started before a
// save could return data from before it, so a read after the save starts anew.
export const forgetScreens = () => { answers.clear(); inflight.clear(); };
function remember(path, data) {
  const key = `${whoKey()}::${path}`;
  let text;
  try { text = JSON.stringify(data); } catch { return; }
  if (answers.has(key)) answers.delete(key);
  answers.set(key, text);
  if (answers.size > ANSWERS_MAX) answers.delete(answers.keys().next().value);
}

// While replaying, api() answers GETs from memory and refuses everything else.
let replaying = false;
class ReplayMiss extends Error {}
/**
 * Run a loader on remembered answers only, without the network. Returns
 * { promise, hit }: hit is false when its first reads are not remembered
 * (the promise then rejects; nothing was sent anywhere).
 */
export function replay(loader) {
  replaying = { miss: false };
  const state = replaying;
  let promise;
  try { promise = Promise.resolve(loader()); } catch (e) { promise = Promise.reject(e); } finally { replaying = false; }
  // The loader may chain its own .then() onto a miss; that promise must not
  // surface as an unhandled error when the caller ignores it (hit: false).
  promise.catch(() => {});
  // A loader that reads again after its first answer makes that read for
  // real; api() shares it with the screen's own identical read (inflight).
  return { promise, hit: !state.miss && state.reads > 0 };
}
// A replay that cannot finish just stops: its "miss" is never reported as an
// unhandled error, even when the screen's loader ignores that promise.
const quietMiss = (why) => { const p = Promise.reject(new ReplayMiss(why)); p.catch(() => {}); return p; };
function replayAnswer(path, method) {
  const state = replaying;
  if (method !== 'GET') { state.miss = true; return quietMiss('write'); }
  const text = answers.get(`${whoKey()}::${path}`);
  state.reads = (state.reads || 0) + 1;
  if (text === undefined) { state.miss = true; return quietMiss('not remembered'); }
  return Promise.resolve(JSON.parse(text));
}

export async function downloadFile(path, filename) {
  const res = await fetch('/api' + path, { credentials: 'include' });
  if (res.status === 401) {
    // Awaited for the same reason as api()'s 401 branch above.
    await clearSession();
    if (!location.pathname.startsWith(loginPathHere())) location.href = loginPathHere();
    throw new Error('Session expired');
  }
  if (!res.ok) throw new Error('Download failed');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Not in the same tick as the click: some browsers cancel a download
  // whose object URL is revoked before they have started reading it.
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * `opts.probe` marks a call as a BACKGROUND SESSION-DEPENDENT READ rather
 * than something the user asked for: its 401 means "not signed in", which
 * on a public page is the normal state of the world, not an expired
 * session. Such a call must never redirect.
 *
 * This generalises the hard-coded `/auth/me` exemption below, which was
 * added for exactly this reason and then turned out not to be the only
 * instance. UnitsProvider is mounted OUTSIDE the router (main.jsx), so it
 * reads /me/profile on every page load including the unauthenticated
 * public ones -- and that 401 was sending every anonymous visitor
 * straight to /login from a community invitation, a shared meal, a shared
 * workout or a demo link. Confirmed live before fixing: opening
 * /invite/<code> signed out landed on the login screen, which is the
 * exact bug the /auth/me exemption exists to prevent, on a second path.
 *
 * Deliberately a per-CALL-SITE flag and not a second hard-coded path:
 * /me/profile is ALSO a real user-initiated read (the Profile page), and
 * a 401 there genuinely is an expired session that should go to /login.
 * Which of the two a given call is cannot be told from the path -- only
 * the caller knows.
 */
/**
 * A request the server never answers must not keep a page on its loading
 * placeholders for as long as the host lets a function run (minutes). Reads
 * give up after READ_TIMEOUT_MS, writes after WRITE_TIMEOUT_MS (uploads and
 * the food photo estimate legitimately take a while), and either then fails
 * like any other error, so the page shows its own "Try again".
 *
 * A read that met a cold start, a deploy swapping over or a dropped
 * connection (no response, or 502/503/504 from the host) is sent once more
 * before giving up. Writes never are: the first may have landed.
 */
const READ_TIMEOUT_MS = 20_000;
const WRITE_TIMEOUT_MS = 60_000;
const HOST_HICCUP = new Set([502, 503, 504]);

export const isNetworkError = (e) => e?.network === true;

async function send(url, init, timeoutMs) {
  const method = String(init.method || 'GET').toUpperCase();
  const read = method === 'GET' || method === 'HEAD';
  const limit = timeoutMs ?? (read ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS);
  for (let attempt = 0; ; attempt += 1) {
    const ctrl = new AbortController();
    const callerSignal = init.signal;
    const follow = () => ctrl.abort(callerSignal.reason);
    callerSignal?.addEventListener('abort', follow, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, limit);
    try {
      const res = await fetch(url, { ...init, signal: ctrl.signal });
      if (read && attempt === 0 && HOST_HICCUP.has(res.status)) {
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }
      return res;
    } catch (e) {
      if (callerSignal?.aborted) throw e;
      if (read && attempt === 0) {
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }
      const err = new Error(timedOut
        ? 'Barbell is taking too long to answer. Check your connection and try again.'
        : 'Could not reach Barbell. Check your connection and try again.');
      err.network = true;
      err.status = 0;
      throw err;
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', follow);
    }
  }
}

// The same read asked for twice at once (two parts of a screen, or a screen
// and its replay) goes to the network once; each caller gets its own copy.
export function api(path, opts = {}) {
  const method = String(opts.method || 'GET').toUpperCase();
  if (replaying) return replayAnswer(path, method);
  if (method !== 'GET' || opts.signal || opts.body) return request(path, opts, method);
  const key = `${whoKey()}::${path}::${opts.probe ? 'p' : ''}${opts.timeoutMs || ''}`;
  const shared = inflight.get(key);
  if (shared) return shared.then((d) => JSON.parse(JSON.stringify(d ?? null)));
  const p = request(path, opts, method);
  inflight.set(key, p);
  const done = () => { if (inflight.get(key) === p) inflight.delete(key); };
  p.then(done, done);
  return p;
}

async function request(path, opts, method) {
  const { probe, timeoutMs, ...fetchOpts } = opts;
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  const res = await send('/api' + path, { ...fetchOpts, headers, credentials: 'include' }, timeoutMs);
  if (res.status === 401) {
    // A DEMO that has ended is not an expired login, and must not be
    // treated as one. The backend answers `demo_session_ended` (see
    // auth.js's demo gate) for every request once the 30 minutes are up,
    // once a founder revokes it, or once the prospect finishes -- and the
    // right destination is then the demo's own closing screen with its
    // conversion CTA, not a sign-in form the prospect has no account for.
    // Same status, distinguished only by the body; cloned so the parse
    // here cannot consume the body the caller might still want.
    const demoEnded = await res.clone().json().then((b) => b?.error === 'demo_session_ended', () => false);

    // /auth/me is the SESSION PROBE, not an app action. AuthProvider calls
    // it on every mount -- including on the PUBLIC pages a signed-out
    // visitor is meant to be able to read (a community invitation, a
    // shared workout, a shared meal, a demo link). Two things follow from
    // that, and both matter:
    //
    //   * It must not REDIRECT. Doing so sent every one of those visitors
    //     to the login screen, so an invite link could not be read without
    //     already having an account, which is exactly backwards.
    //   * It must not send POST /auth/logout. A 401 here means the server
    //     holds no session for this browser, so there is nothing to end --
    //     and spending one of the 30-a-minute-per-IP logout requests on
    //     every signed-out page view is enough, behind a gym's shared
    //     Wi-Fi, to get a REAL sign-out refused (auth.spec.js).
    //
    // So a probe drops only the local optimistic user. Any other 401 is a
    // live session expiring mid-use and is cleared properly, awaited so the
    // navigation below cannot cancel the POST mid-flight (see clearSession).
    //
    // `probe === true` generalises what used to be a hard-coded /auth/me
    // test: UnitsProvider reads /me/profile on every page for the same
    // reason, and only the caller knows which kind of read it is.
    const isSessionProbe = probe === true || path === '/auth/me';
    if (isSessionProbe) clearStoredUser();
    else await clearSession();

    if (demoEnded) {
      // A demo ending is decided by WHERE the visitor is, not by whether
      // the call was a probe -- and it has to be, because both readings
      // are wrong on their own:
      //
      //   * Redirecting on every `demo_session_ended`, probe included,
      //     makes a dead demo cookie hijack the whole site. A prospect
      //     who finished one demo and was later sent a second link still
      //     holds the first one's cookie, so opening the new
      //     /demo/<token> fired /auth/me, got this error, and bounced
      //     them off the welcome screen they had just opened to the
      //     ending screen of a demo they had already finished. Their new
      //     link was unusable.
      //
      //   * Exempting probes -- the fix for the case above -- means the
      //     30 minutes running out while they are USING the product
      //     redirects nowhere, /auth/me just fails, and App.jsx's route
      //     guards see an unauthenticated user and send them to a LOGIN
      //     SCREEN they have no account for, instead of the closing
      //     screen with the CTA this whole feature builds toward.
      //
      // Inside /app the demo is what they are doing, so ending it is an
      // interruption worth navigating for. Anywhere else -- a public
      // page, a legal page, the demo's own request and welcome screens --
      // there is nothing to interrupt and the page renders signed-out.
      if (location.pathname.startsWith('/app')) location.href = '/demo-expired';
      throw new Error('Demo session ended');
    }
    if (!isSessionProbe && !location.pathname.startsWith(loginPathHere())) location.href = loginPathHere();
    throw new Error('Session expired');
  }
  const data = await res.json().catch(() => ({}));
  // Anything that may have changed data: no screen may show what it was before.
  if (method !== 'GET') forgetScreens();
  // An independent client whose free trial has ended (routes/plan.js): the
  // layout listens for this and shows the plans in place of the screen.
  if (res.status === 402 && data?.error === 'plan_required' && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('barbell:plan-required'));
  }
  if (!res.ok) {
    // Fold validate.js's per-field detail into the message itself (not
    // just err.issues below) -- a real bug, found live: every one of this
    // app's many `catch (e) { toast(e.message) }` call sites only ever
    // read `.message`, so a 422 always showed the bare, useless
    // "Validation failed" with zero indication of what was actually
    // wrong or how to fix it -- even though the backend was already
    // sending the real reason (e.g. "calories: Number must be less than
    // or equal to 10000") in `issues`, just never surfaced. One fix here
    // fixes it everywhere, with no per-call-site changes needed.
    //
    // `details` is the SAME class of bug on a second, differently-named
    // field -- found live right after fixing `issues`: POST /me/foods'
    // own validateFoodRecord() check (negative macros, an impossible
    // protein+carb+fat+fiber total, etc.) returns { error: 'Invalid food
    // data', details: [...] }, a 400 with its own array of real reasons
    // that was equally being discarded down to the bare "Invalid food
    // data". Same fold, same reasoning, different key name.
    // `message` before `error` -- a THIRD instance of the same bug class,
    // found live while auditing for more of it: a handful of routes
    // (console.js's refund guard, enterprise.js's downgrade-block/no-
    // recipient/email-failure responses) return { error: 'short_code',
    // message: 'the real human sentence' } -- `error` there is a
    // machine-readable reason, not display text. Every one of the 4 real
    // occurrences in this backend follows that exact shape when both
    // fields are present (confirmed by reading each one, not assumed);
    // EnterpriseBilling.jsx already had its own one-off `e.data?.message
    // || e.message` workaround for exactly this, which this fix makes
    // unnecessary everywhere, not just there. Safe as a global default:
    // when a route sets `error` alone (the overwhelming majority), this
    // falls through to it unchanged.
    const base = data.message || data.error || 'Request failed';
    const issueList = Array.isArray(data.issues) && data.issues.length ? data.issues
      : Array.isArray(data.details) && data.details.length ? data.details
      : null;
    const detail = issueList ? ` — ${issueList.join('; ')}` : '';
    const err = new Error(base + detail);
    err.issues = data.issues;
    err.details = data.details;
    err.status = res.status;
    // Machine-readable failure reason some endpoints attach (e.g. barcode
    // lookup's 'not_found' vs 'network_error' vs 'invalid_barcode') so a
    // caller can branch without parsing the human-readable message text.
    err.reason = data.reason;
    // Generic passthrough of the full error body -- some routes attach
    // extra structured fields beyond message/issues/reason (e.g. the
    // Enterprise downgrade-blocked response's own human-readable
    // `message` plus `activeClients`/`requestedCapacity`). Additive:
    // nothing that only reads err.message/.issues/.reason is affected.
    err.data = data;
    throw err;
  }
  if (method === 'GET') remember(path, data);
  return data;
}
