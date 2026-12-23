import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { getDb } from './db.js';
import { config } from './config.js';
import { setRateLimitStore } from './rateLimit.js';
import { jsonShapeGuard } from './jsonShapeGuard.js';
import { upstashStoreFromEnv, upstashEnvConfig } from './upstashRateLimitStore.js';
import { accessSecretsConfig } from './services/access/secrets.js';
import { mfaConfig } from './services/mfa/mfa.js';

let server = null;
let dbInstance = null;
let shuttingDown = false;

import authRoutes from './routes/auth.js';
import dashboardRoutes from './routes/dashboard.js';
import clientRoutes from './routes/clients.js';
import workoutRoutes from './routes/workouts.js';
import nutritionRoutes from './routes/nutrition.js';
import trackingRoutes from './routes/tracking.js';
import { track } from './services/events.js';
import insightRoutes from './routes/insights.js';
import alertRoutes from './routes/alerts.js';
import reportRoutes from './routes/reports.js';
import messageRoutes from './routes/messages.js';
import adminRoutes from './routes/admin.js';
import meRoutes from './routes/me.js';
import shareRoutes from './routes/share.js';
import clientErrorRoutes from './routes/clientError.js';
import enterpriseRoutes from './routes/enterprise.js';
import enrollmentRoutes from './routes/enrollment.js';
import paymentsDevRoutes, { paymentsInfoRoutes } from './routes/paymentsDev.js';
import intelligenceRoutes from './routes/intelligence.js';
import trainerRoutes from './routes/trainer.js';
import notificationRoutes from './routes/notifications.js';
import accessRoutes, { accessWebhookRoutes } from './routes/access.js';
import admsRoutes from './routes/adms.js';
import accessConnectorRoutes from './routes/accessConnector.js';
import communityRoutes from './routes/community.js';
import concernRoutes from './routes/concerns.js';
import communitiesRoutes from './routes/communities.js';
import appShareRoutes from './routes/appShares.js';
import communityInviteRoutes from './routes/communityInvite.js';
import brandingRoutes from './routes/branding.js';
import tournamentRoutes, { tournamentPublicRoutes } from './routes/tournaments.js';
import receiptRoutes from './routes/receipts.js';
import managerRoutes from './routes/manager.js';
import jarvisRoutes from './routes/jarvis.js';
import memberClaimRoutes from './routes/memberClaim.js';
import planRoutes, { planGate } from './routes/plan.js';
import attendanceRoutes from './routes/attendance.js';
import followupRoutes, { followupPublicRoutes } from './routes/followups.js';
import { redactUrl } from './utils/redactUrl.js';
import workoutShareRoutes from './routes/workoutShare.js';
import consoleRoutes from './routes/console.js';
import healthRoutes from './routes/health.js';
import demoRoutes from './routes/demo.js';
import uploadsRoutes from './routes/uploads.js';
import assistantRoutes from './routes/assistant.js';

// ---- Minimal cookie parser (no dependency needed) ----
// Exported as a standalone pure function (rather than inlined in the
// middleware below) so it's directly unit-testable without needing an
// Express app or a database -- see test/cookieParser.test.js. buildApp()'s
// middleware is a thin wrapper around this; the two are never allowed to
// drift into testing a copy instead of the real thing.
export function parseCookieHeader(header) {
  const cookies = {};
  const raw = header || '';
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.split('=');
    if (!k) continue;
    const value = rest.join('=');
    // decodeURIComponent throws URIError on a malformed percent-escape
    // (e.g. a bare trailing '%'). This parser runs in middleware mounted
    // before the request-id/error-logging middleware below, so an
    // unguarded throw here escaped straight to the global error handler
    // as an unhandled 500 on EVERY request carrying that cookie, for as
    // long as the browser kept sending it back. A malformed cookie value
    // is just an unusable one, never a reason to fail the whole request --
    // requireAuth already treats an absent/invalid sk_token as
    // unauthenticated, so falling back to the raw (still-encoded) string
    // here is safe: it simply won't verify as a valid JWT.
    try { cookies[k.trim()] = decodeURIComponent(value); }
    catch { cookies[k.trim()] = value; }
  }
  return cookies;
}

// Builds the Express app without starting a listener, so it can be reused
// both by the traditional long-running server below (for local dev or a
// persistent host like Railway/Render) and by a serverless entry point
// (api/index.js, for Vercel) that just needs the (req, res) => {} handler.
// Sets dbInstance as a side effect so the graceful-shutdown handler below
// can close it -- serverless invocations never trigger that path, so it's
// a harmless no-op there.
//
// `options.db` injects a database instead of opening the process-wide one
// (getDb()). Production never passes it; tests do, so they can exercise the
// REAL route table -- mount order included -- against an in-memory
// database. Tests that rebuilt the routes by hand could not see bugs that
// only exist in this file's ordering (see the access mount below).
export async function buildApp({ db: injectedDb } = {}) {
  // F-08: a shared rate-limit store (Vercel KV / Upstash Redis) if this
  // deployment has one configured -- see rateLimit.js's own header and
  // upstashRateLimitStore.js for exactly what this changes and why it's
  // opt-in. Unconfigured deployments (no UPSTASH_REDIS_REST_URL/_TOKEN)
  // get byte-identical behavior to before this existed: rateLimit.js's
  // module-level default (an in-memory MemoryStore) stays untouched.
  const upstash = upstashStoreFromEnv();
  if (upstash) {
    setRateLimitStore(upstash);
    console.log(`[sk-os] Rate limiting: using Upstash Redis (shared across instances), configured by ${upstashEnvConfig().source}`);
  } else if (config.nodeEnv === 'production') {
    // Variable NAMES only, never a value. Also shown in the founder
    // console's System Health, with a live check of the store.
    const { problem } = upstashEnvConfig();
    console.warn(`[sk-os] Rate limiting: in memory, per server instance -- limits and sign-in guards are not shared.${problem ? ` Ignored: ${problem}.` : ' Set UPSTASH_REDIS_REST_URL/_TOKEN or KV_REST_API_URL/_TOKEN to share them.'}`);
  }

  // SEC-31: door-access credentials need their own key to be saved.
  {
    const access = accessSecretsConfig();
    if (access.problem && (config.nodeEnv === 'production' || config.nodeEnv === 'staging')) {
      console.warn(`[sk-os] Door-access credentials: ${access.problem}.`);
    }
  }
  // Two-step sign-in (A-12): say so if it cannot work here. Names only.
  {
    const mfa = mfaConfig();
    if (mfa.problem && (config.nodeEnv === 'production' || config.nodeEnv === 'staging')) {
      // An error, not a warning, when a role REQUIRES it: those accounts
      // cannot sign in at all until the key is set (fail closed).
      (mfa.requiredRoles.length ? console.error : console.warn)(`[sk-os] Two-step sign-in: unavailable -- ${mfa.problem}.`);
    }
  }

  dbInstance = injectedDb || await getDb();
  const db = dbInstance;
  const app = express();
  // Registered as an app setting so middleware that is NOT built by a
  // router factory -- requireAuth, specifically -- can reach the same
  // database handle the routes use, instead of reaching for the
  // process-wide singleton. See auth.js's requireAuth for why that
  // distinction matters to the demo-session gate.
  app.set('db', db);
  // On Vercel every request reaches this function through the platform's
  // own proxy, so the socket address is the proxy's and was the same for
  // every visitor: each per-address limit (login, sign-up, reset, link
  // previews, tournament QR joins) and the login lockout was one bucket
  // shared by everyone using the app. Vercel's edge replaces
  // X-Forwarded-For with the caller's own address, so trusting it there
  // gives req.ip the real visitor. Anywhere else the header could be
  // written by the caller, so it stays untrusted.
  if (process.env.VERCEL) app.set('trust proxy', true);

  // ---- Minimal cookie parser (no dependency needed) ----
  app.use((_req, _res, next) => {
    if (!_req.cookies) _req.cookies = parseCookieHeader(_req.headers.cookie);
    next();
  });

  // Framework fingerprint -- no reason to advertise "this is Express" to
  // every response. Must run before any response is sent; harmless no-op
  // if a future Express major ever removes the setting entirely.
  app.disable('x-powered-by');

  // ---- Security headers (lightweight, no external dependency) ----
  // These apply to /api/* and /uploads/* -- the STATIC frontend (the
  // actual HTML/JS the browser renders and executes) is served directly
  // by Vercel, never through this Express app, so it needs its OWN
  // headers -- see vercel.json's/admin/vercel.json's `headers` blocks.
  // This API-side CSP is deliberately near-total lockdown (`default-src
  // 'none'`) rather than a copy of the frontend's: every response here is
  // `application/json` (or a served upload, or a PDF) -- nothing on this
  // origin is ever meant to execute as a script/style/frame, so there is
  // no legitimate directive to relax the way the frontend genuinely needs
  // script-src/style-src exceptions for Razorpay, Google Sign-In, and its
  // own inline styles.
  app.use((req, res, next) => {
    // API answers carry session tokens, health and payment data: no browser
    // or proxy keeps a copy (on a shared phone or front-desk PC, the disk
    // cache would otherwise hold them). A route that is safe to cache --
    // the gym logo, its brand -- sets its own Cache-Control, which replaces
    // this one (2026-12 security hardening; OWASP ASVS 8.2.1).
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    // Prevent MIME sniffing
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Clickjacking protection (legacy header; frame-ancestors below is
    // the modern equivalent CSP already covers in supporting browsers --
    // kept together, not either/or, for older-browser fallback).
    res.setHeader('X-Frame-Options', 'DENY');
    // XSS filter (legacy browsers)
    res.setHeader('X-XSS-Protection', '0'); // modern best practice: disable in favor of CSP
    // Referrer policy — strip origin from cross-origin navigations
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Permissions policy — this origin never needs the camera (that's the
    // frontend's QR/barcode scanner, a different origin's header) or any
    // of the rest, so disabling all four here is correct and unlike the
    // frontend's own policy, needs no camera exception.
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    // Nothing on this origin renders as a page -- lock it down completely.
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    // HSTS: Vercel always serves this app over HTTPS (no plain-HTTP option
    // on the platform), so this is safe to send unconditionally once
    // deployed -- gated to production/staging so a local `npm run dev`
    // over plain HTTP is never told to force HTTPS on localhost.
    // includeSubDomains/preload are NOT set: this project has no
    // confirmed custom domain today, and both are effectively
    // irreversible commitments (preload especially -- removal from
    // browsers' preload lists takes months) that must never be added
    // speculatively for a domain whose other subdomains' HTTPS-readiness
    // hasn't been confirmed.
    if (config.nodeEnv === 'production' || config.nodeEnv === 'staging') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    next();
  });

  app.use(cors({ origin: config.corsOrigins, credentials: true }));

  // Request ID + access log (method, path, status, duration — never bodies,
  // tokens, or headers). Gives every logged error a traceable id.
  // Query strings can carry credentials too (signed provider-callback URLs,
  // ?token=, ?signature=): their VALUES are masked -- see utils/redactUrl.js.
  app.use((req, res, next) => {
    req.id = randomUUID();
    const t0 = Date.now();
    res.on('finish', () => {
      console.log(`[req] ${req.id} ${req.method} ${redactUrl(req.originalUrl)} ${res.statusCode} ${Date.now() - t0}ms`);
    });
    next();
  });

  // Upload-carrying routes (base64 data-URL images in JSON) get a larger body
  // limit; everything else stays small so ordinary API calls can't send huge
  // payloads. The more specific mounts are registered BEFORE the global parser.
  // /api/me added for POST /me/avatar: base64 inflates a raw file by ~33%,
  // so even that route's own 1 MB (raw) cap needs headroom above the global
  // 1mb default to ever be the thing that actually rejects an oversized
  // image -- otherwise this body-parser limit trips first, on a slightly
  // SMALLER effective ceiling than the route intends, and the client sees
  // a generic "body too large" instead of the route's specific message.
  app.use(['/api/intel', '/api/clients', '/api/me'], express.json({ limit: '8mb' }));
  // A private concern may carry one photo (max 5 MB, sent base64 as every
  // upload here is, so ~6.7 MB on the wire) -- see routes/concerns.js.
  app.use('/api/concerns', express.json({ limit: '8mb' }));
  // A member photo set at the front desk (Manager Portal): a <=1 MB image as
  // a base64 data URL, which is ~1.37 MB of JSON -- over the 1 MB default.
  app.use('/api/manager/members/:id/photo', express.json({ limit: '2mb' }));
  // A member list uploaded to import existing members: up to 5 MB of
  // CSV/Excel as base64 (~6.7 MB of JSON). See routes/memberOnboarding.js.
  app.use('/api/manager/onboarding/imports/upload', express.json({ limit: '8mb' }));
  // Razorpay webhook signature verification needs the EXACT raw request
  // bytes (re-serializing parsed JSON can silently change byte layout
  // and break a genuinely authentic signature) -- this one path gets its
  // body as a raw Buffer instead of parsed JSON, registered before the
  // blanket express.json() below so it wins for this specific route.
  // See enterprise.js's webhook handler, which converts it back to a
  // string itself.
  app.use('/api/enterprise/payment/webhook', express.raw({ type: 'application/json', limit: '1mb' }));
  // Same reasoning as the Razorpay line above -- WHOOP's webhook signature
  // (see whoopProvider.js's verifyWebhookSignature) is HMAC'd over the
  // exact raw bytes WHOOP sent, so this path also needs a raw Buffer body
  // rather than pre-parsed JSON. This is what lets health.js's webhook
  // route trigger an automatic sync the moment WHOOP pushes new data,
  // instead of the user having to tap "Sync now".
  app.use('/api/health/providers/whoop/webhook', express.raw({ type: 'application/json', limit: '256kb' }));
  // Access-control door events. Same reasoning again: the HMAC in
  // providers/builtin.js is computed over the exact bytes the panel sent,
  // so a re-serialized body would fail a valid signature.
  app.use('/api/access/hook', express.raw({ type: 'application/json', limit: '512kb' }));
  // Hikvision local connector: HMAC over the exact bytes, any content type.
  app.use('/api/access/connector', express.raw({ type: () => true, limit: '1mb' }));
  // AI Communication: ElevenLabs signs the RAW body; Exotel posts forms; a
  // cloned-voice sample is bigger than the default JSON limit.
  app.use(['/api/followups/hooks/elevenlabs', '/api/followups/hooks/agent'], express.raw({ type: 'application/json', limit: '2mb' }));
  app.use('/api/followups/hooks', express.urlencoded({ extended: false, limit: '256kb' }));
  app.use('/api/followups/voices/clone', express.json({ limit: '9mb' }));
  // eSSL / ZKTeco terminals post tab-separated attendance lines, labelled
  // text/plain or not labelled at all -- read every body there as text.
  app.use('/iclock', express.text({ type: () => true, limit: '1mb' }));
  app.use(express.json({ limit: '1mb' }));
  // JSON SHAPE GUARD. A few routes accept up to 8 MB of JSON, and zod 3
  // walks every element of an array before it checks the array's .max():
  // a few million tiny elements can exhaust a function's memory (npm
  // advisory for zod < 4.6.6; zod 4 is a breaking upgrade). No endpoint
  // takes more than 5,000 items, so any list over 10,000 -- or a body of
  // more than 300,000 values -- is refused here, before any schema runs.
  app.use(jsonShapeGuard({ maxArray: 10_000, maxNodes: 300_000 }));

app.get(['/health', '/api/health'], (_req, res) => res.json({ ok: true, db: db.driver, ts: new Date().toISOString() }));

// Readiness: verifies the database actually answers. Kept lightweight.
app.get(['/ready', '/api/ready'], async (_req, res) => {
  try {
    await db.q1('SELECT 1 AS ok');
    const body = { ok: true, db: db.driver, ts: new Date().toISOString() };
    // Opt-in only (EXPOSE_POOL_STATS=1) -- default production behavior is
    // byte-identical to before. For the connection-pool-starvation
    // investigation: pool.waitingCount > 0 means requests are queued behind
    // a full pool RIGHT NOW, observed directly rather than inferred from
    // slow responses. Load-test harness polls this during a run.
    if (process.env.EXPOSE_POOL_STATS === '1' && typeof db.poolStats === 'function') {
      body.pool = db.poolStats();
    }
    res.json(body);
  } catch (e) {
    res.status(503).json({ ok: false, error: 'database unreachable' });
  }
});

// NOTE: org timezone is resolved per-request inside requireAuth (after the token is
// verified) so req.tz always reflects the authenticated org — never a pre-auth default.

// Independent clients past their free trial with no Barbell plan: held at
// the plans screen (402) everywhere but the paths they need to pay, manage
// or leave their account. Ahead of every route so none is missed.
app.use(planGate(db));
app.use('/api/plan', planRoutes(db)); // the Barbell plan: status, buy, receipts
app.use('/api/auth', authRoutes(db));
app.use('/api/dashboard', dashboardRoutes(db));
app.use('/api/clients', clientRoutes(db));
app.use('/api/workouts', workoutRoutes(db)); // /exercises, /templates, /clients/:id/workouts, /:id/complete
app.use('/api/nutrition', nutritionRoutes(db)); // /plans, /clients/:id/meals, ...
app.use('/api/tracking', trackingRoutes(db));   // /clients/:id/water, /clients/:id/sleep, /me/home
app.use('/api/insights', insightRoutes(db));    // /clients/:id, /clients/:id/analyze, /:id/action
app.use('/api/alerts', alertRoutes(db));
app.use('/api/reports', reportRoutes(db));      // /clients/:id/weekly-report
app.use('/api/messages', messageRoutes(db));
// Access control is mounted BEFORE the owner console it sits under. The
// console router gates every /api/admin/* and /api/business/* request on
// GYM_OWNER/SUPER_ADMIN, so mounted after it, the access routes' own
// per-gym permission check (MANAGER: access.view + access.manage, STAFF:
// access.view -- see permissions.js) never ran: managers and front-desk
// staff, whose account role is TRAINER, were refused with 403 by the
// console's gate first. Requests that are not /access/* never reach this
// router, so the console's gate is unchanged for everything else.
app.use(['/api/admin/access', '/api/business/access'], accessRoutes(db)); // owner/manager/staff: providers, devices, mappings, events, audit
// ONE router for both paths (/api/admin is the alias the Business page
// calls). Built twice, each copy had its own rate limiters, so every owner
// limit -- exports, refunds, membership actions -- allowed double by
// alternating the two paths (SEC-13, 2026-12 security hardening).
const businessRouter = adminRoutes(db);
app.use('/api/business', businessRouter);
app.use('/api/admin', businessRouter);
app.use('/api/trainer', trainerRoutes(db)); // trainer-specific: client detail dashboard
app.use('/api/me', meRoutes(db));      // client personalization: prefs, metrics, foods, meals, workouts, crowd
app.use('/api/share', shareRoutes(db)); // PUBLIC: preview a shared meals/foods link (no auth) -- saving it requires auth, see POST /api/me/share/:id/save
app.use('/api/workout-share', workoutShareRoutes(db)); // PUBLIC: preview a shared workout link (no auth) -- importing requires auth, see POST /api/me/workout-share/:id/import
app.use('/api/client-error', clientErrorRoutes(db)); // PUBLIC: frontend ErrorBoundary crash reports -- see clientError.js
app.use('/api/access/connector', accessConnectorRoutes(db)); // PUBLIC: signed gym-PC connector (Hikvision ISAPI) -- see accessConnector.js
app.use('/api/access', accessWebhookRoutes(db));   // PUBLIC: signed door events -- see access.js's own header
app.use('/api/followups', followupPublicRoutes(db)); // PUBLIC: provider webhooks, signed audio, the scheduler tick -- see followups.js
app.use('/api/followups', followupRoutes(db));        // AI Communication: owner API, a member's own preferences, trainers' callbacks
app.use('/iclock', admsRoutes(db)); // PUBLIC: eSSL / ZKTeco terminals push punches here (ADMS) -- see routes/adms.js
app.use('/api/notifications', notificationRoutes(db)); // client/trainer notification center: list, read, preferences -- see notifications.js
app.use('/api/community', communityRoutes(db)); // gym community: leaderboards, workout sharing, membership
app.use('/api/communities', communitiesRoutes(db)); // friend communities: private, invite-only, cross-gym -- see routes/communities.js
app.use('/api/concerns', concernRoutes(db)); // private concerns: member/trainer -> owner, never part of community feeds -- see routes/concerns.js
app.use('/api/app-shares', appShareRoutes(db)); // in-app sharing: a workout or meal sent to a person -- see routes/appShares.js
app.use('/api/receipts', receiptRoutes(db)); // the PDF receipt for a payment: the member who paid, or that gym's owner
app.use('/api/member-invite', memberClaimRoutes(db)); // PUBLIC: a member claims the membership their gym imported (single-use link + emailed code) -- see memberClaim.js
app.use('/api/manager', managerRoutes(db)); // Manager Portal: the gym's front office -- members, memberships, desk payments, receipts, reports, staff (see routes/manager.js)
app.use('/api/jarvis', jarvisRoutes(db)); // Jarvis: the owner's voice/text assistant -- plans and runs actions through the routes above (see routes/jarvis.js)
app.use('/api/tournaments-public', tournamentPublicRoutes(db)); // PUBLIC: what a tournament QR opens, with guest sign-up
app.use('/api/tournaments', tournamentRoutes(db)); // gym wars: hosting, QR enrolment, co-hosts, live scoring, results
app.use('/api/community-invite', communityInviteRoutes(db)); // PUBLIC: what an invite link leads to (no auth) -- joining requires auth, see POST /api/communities/join
app.use('/api/branding', brandingRoutes(db)); // a gym's own colours and logo: PUBLIC by gym code for sign-up screens, owner-set -- see routes/branding.js
app.use('/api/attendance', attendanceRoutes(db)); // TRAINER attendance: shifts, check-in/out, corrections (distinct from client attendance)
app.use('/api/enterprise', enterpriseRoutes(db)); // gym-owner SaaS billing: onboarding, packages, payment, invoices -- see enterprise.js
app.use('/api/enrollment', enrollmentRoutes(db)); // QR-based client/trainer onboarding -- see enrollment.js
app.use('/api/health', healthRoutes(db)); // SK OS Health Intelligence Engine: wearable connections, sync, canonical workouts, daily intelligence -- see health.js
// Browser-callable mock-checkout bridge -- NEVER mounted in production.
// The route's own internal guard (`if (providerName() !== 'mock') return
// 409`) already makes this inert once a real gateway is configured, and
// config.js's own boot-time gate now guarantees providerName() can never
// report 'mock' in a production process at all (a production boot with
// incomplete Razorpay config refuses to start) -- so in a correctly
// running production instance this guard is provably redundant. It stays
// anyway as a second, independent layer: not mounting the route at all
// means a future change to either of those two other guards can never by
// itself re-expose a payment-forging endpoint in production -- see
// paymentsDev.js's own header for why this route is otherwise safe.
// Which checkout to show (real or practice) is needed everywhere; the
// practice "simulate a payment" bridge only outside production.
app.use('/api/payments', paymentsInfoRoutes());
if (config.nodeEnv !== 'production') {
  app.use('/api/payments', paymentsDevRoutes());
}
app.use('/api/intel', intelligenceRoutes(db)); // SK Intelligence Engine: NL parsing, search, generation, label scan
app.use('/api/assistant', assistantRoutes(db)); // owner assistant ("Ask Barbell"): read-only answers + confirmed reminders -- see services/assistant/
app.use('/api/console', consoleRoutes(db)); // Admin Console (Phase 3): platform-operator API, SUPER_ADMIN only -- see console.js. Deliberately NOT /api/admin (already owned by adminRoutes)
// Founder-approved interactive demo. PARTLY PUBLIC (the request form, the
// pre-demo screen, and the one click that starts the 30-minute clock);
// everything past that needs a live demo session, re-verified against the
// database on every request by requireAuth -- see routes/demo.js and
// services/demo/session.js. Approving/revoking a demo is NOT here: it is
// a SUPER_ADMIN action in consoleRoutes above, so nothing a prospect can
// reach is able to grant access.
app.use('/api/demo', demoRoutes(db));
// Private uploads: served only to the authenticated client who owns them
// and their gym's staff, never via a public static mount. The key is parsed
// strictly BEFORE the ownership check -- see routes/uploads.js for the
// dot-segment bypass this closed.
app.use('/uploads', uploadsRoutes(db));

  // 404 + error handler
  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    const code = err.type === 'entity.too.large' ? 413 : (err.status || 500);
    if (code === 413) return res.status(413).json({ error: 'Request body too large' });
    // Payments not configured on this deployment (paymentProvider.js's
    // PaymentsNotConfiguredError). A controlled, explicit 503 -- NOT a
    // generic 500 -- so a caller can tell "this feature is switched off
    // here" apart from "the server broke". Handled centrally because
    // every payment entry point (enrollment, enterprise checkout,
    // refunds, webhook replay) funnels its provider call through the same
    // error, so one branch covers them all and no route can forget it.
    if (err?.code === 'payments_not_configured') {
      return res.status(503).json({ error: 'payments_not_configured', message: 'Payments are not configured on this deployment.' });
    }
    // Razorpay order creation failed (paymentProvider.js PaymentGatewayError)
    // or the amount is below Razorpay's Rs 1 minimum (PaymentAmountError).
    // Stable codes and a readable sentence; the gateway's own response text
    // stays in the server log only.
    if (err?.code === 'payment_gateway_auth_failed' || err?.code === 'payment_gateway_error') {
      console.error(`[error] req=${req.id || '-'}`, err.message);
      return res.status(err.status).json({ error: err.code, message: 'The payment gateway could not complete this just now. Please try again shortly.' });
    }
    // Razorpay refused what a gym owner submitted for their payout account
    // ("Invalid PAN"): its own sentence is the actionable part.
    if (err?.code === 'payment_gateway_rejected') {
      return res.status(422).json({ error: err.code, message: err.publicMessage || 'Razorpay could not accept these details.', field: err.field || undefined });
    }
    if (err?.code === 'amount_below_minimum') {
      return res.status(400).json({ error: 'amount_below_minimum', message: 'Payments must be at least ₹1.' });
    }
    // A demo tenant reached for the real payment gateway (see
    // services/demo/session.js's assertNotDemoOrg). A deliberate refusal,
    // not a fault: answered as a 403 with a sentence the prospect can
    // read, so the demo says "not in the demo" instead of looking broken.
    if (err?.code === 'demo_payment_blocked') {
      return res.status(403).json({
        error: 'demo_payment_blocked',
        message: 'Payments are disabled in the demo — everything else is live.',
      });
    }
    // A client error raised by a library before any route ran: malformed
    // JSON, an unsupported charset, too many parameters (body-parser sets
    // a 4xx status on these). That is the caller's mistake, not a fault:
    // answered with its own status and a fixed sentence -- the parser's
    // message quotes the body back -- and NOT recorded as a server_error,
    // or anyone could fill the error log by sending broken JSON
    // (2026-12 security hardening).
    if (code >= 400 && code < 500) {
      if (err.type) {   // body-parser's errors carry a type ('entity.parse.failed', ...)
        return res.status(code).json({ error: code === 415 ? 'Unsupported request encoding' : 'The request could not be read' });
      }
      // Our own errors that set a 4xx status ('Order not found', an unsafe
      // URL) were written for the user.
      return res.status(code).json({ error: String(err.message || 'Request refused').slice(0, 300), code: err.code || undefined });
    }
    // log diagnostics server-side only — never expose SQL/stack/secrets to clients
    console.error(`[error] req=${req.id || '-'}`, err?.message || err);
    // Also persist to the events table (best-effort, never blocks the
    // response) -- console.error alone is invisible on Vercel unless
    // someone is actively watching function logs at the exact moment it
    // happens. This makes a real 500 queryable after the fact instead of
    // only discoverable by a user reporting "it's broken" and someone
    // manually re-deriving what happened, the way today's whole
    // diagnostic session had to.
    track(db, {
      type: 'server_error',
      orgId: req.user?.org || null,
      userId: req.user?.sub || null,
      data: { path: req.originalUrl, method: req.method, status: code, message: String(err?.message || err).slice(0, 500), reqId: req.id || null },
    }).catch(() => {});
    // The internal message (SQL, a file path, a provider's reply) only on a
    // developer's own machine or in tests -- not in production and not in
    // staging (a Vercel Preview), which is reachable from the internet too.
    const showDetail = config.nodeEnv === 'development' || config.nodeEnv === 'test';
    res.status(500).json({ error: 'Internal server error', message: showDetail ? err.message : undefined });
  });

  return app;
}

// Only start a traditional listener when this file is run directly (local
// dev, or a persistent host like Railway/Render) -- not when it's imported
// by the serverless entry point (api/index.js), which just wants buildApp().
/* A LOCAL database that missed a migration fails one feature at a time and
   says nothing about why: a dev database without the tournament tables made
   Tournaments simply "not work" for an owner, while every other page was
   fine. Production has the db:check deploy gate for exactly this; a local
   server now says it out loud at start-up instead. Warn only, never refuse
   to start, and SQLite only (Postgres is the gate's job). */
async function warnIfLocalSchemaBehind() {
  if (dbInstance?.driver !== 'sqlite') return;
  try {
    const { buildRequired } = await import('../scripts/db-check.js');
    const required = buildRequired();
    const tables = new Set((await dbInstance.q("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name));
    const missing = [];
    for (const [table, cols] of Object.entries(required)) {
      if (!tables.has(table)) { missing.push(table); continue; }
      const have = new Set((await dbInstance.q(`SELECT name FROM pragma_table_info('${table}')`)).map((r) => r.name));
      for (const c of cols) if (!have.has(c)) missing.push(`${table}.${c}`);
    }
    if (missing.length) {
      console.warn(`[sk-os] WARNING: this local database is missing ${missing.length} table(s)/column(s) the code needs, so those features will fail:`);
      console.warn(`  ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? ', …' : ''}`);
      console.warn('  Run `npm run db:init` from the repo root (adds what is missing; existing data is kept).');
    }
  } catch (e) {
    console.warn('[sk-os] could not compare the local database with the schema:', e.message);
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  buildApp()
    .then((app) => {
      server = app.listen(config.port, () => {
        console.log(`[sk-os] API listening on http://127.0.0.1:${config.port} (db: ${dbInstance.driver})`);
        warnIfLocalSchemaBehind();
      });
    })
    .catch((e) => { console.error('Fatal startup error:', e); process.exit(1); });
}

// ---- Process-level error handling ----
// Unhandled promise rejections crash the process (Node >=15 default).
// Log the error for diagnostics before exiting — the process manager
// (systemd, k8s, PM2, etc.) will restart the server.
process.on('unhandledRejection', (reason) => {
  console.error('[fatal] Unhandled rejection:', reason);
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  console.error('[fatal] Uncaught exception:', err);
  process.exit(1);
});

// ---- Graceful shutdown ----
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[sk-os] ${signal} received — shutting down gracefully…`);

  // Stop accepting new connections
  if (server) {
    await new Promise((resolve) => server.close(resolve));
    console.log('[sk-os] HTTP server closed.');
  }

  // Close database connection
  if (dbInstance) {
    try {
      if (dbInstance.driver === 'postgres' && dbInstance.raw) {
        await dbInstance.raw.end();
      }
      // SQLite via node:sqlite DatabaseSync has no async close — the handle
      // is released when the process exits. No action needed here.
    } catch (e) {
      console.error('[sk-os] Error closing database:', e.message);
    }
  }

  console.log('[sk-os] Shutdown complete.');
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
