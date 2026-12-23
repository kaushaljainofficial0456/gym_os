import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Mirrors vercel.json's production CSP (F-06) so `npm run preview` (the
// real production build, not the dev server -- see the `preview` block
// below for why) is a genuine local rehearsal of exactly what production
// sends. Verified live against this: login/signup, the client dashboard,
// an active workout session (set/rep input forms), the Progress tab's
// recharts SVG, and the 3D anatomy view's WebGL canvas -- zero CSP
// violations. Keep this string in sync with vercel.json's copy by hand;
// there is no single source both configs can import from (one is JSON
// consumed by Vercel's edge, the other is this JS config file).
// Mirrors vercel.json's policy exactly, so `vite preview` behaves like production.
// (less upgrade-insecure-requests: the preview is served over plain http)
const PRODUCTION_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://checkout.razorpay.com https://accounts.google.com https://*.razorpay.com; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; img-src 'self' data: blob: https://*.openfoodfacts.org https://*.openfoodfacts.net https://*.googleusercontent.com; font-src 'self'; connect-src 'self' https://*.razorpay.com https://accounts.google.com https://faro-collector-prod-ap-south-1.grafana.net; frame-src https://*.razorpay.com https://accounts.google.com; worker-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

// three's DRACOLoader names its own copies of the decoder with import.meta.url,
// so Vite would ship ~600 kB of files nobody requests: site/gl/body.js points
// it at public/draco, the copy the app already uses.
const ownDracoFiles = {
  name: 'own-draco-files',
  apply: 'build',
  transform(code, id) {
    if (!/three\/examples\/jsm\/loaders\/DRACOLoader\.js$/.test(id.split('?')[0])) return null;
    return { code: code.replace(/new URL\([^)]*libs\/draco[^)]*\)\.toString\(\)/g, "''"), map: null };
  },
};

export default defineConfig({
  plugins: [react(), ownDracoFiles],
  // Vitest. Component tests (*.test.jsx) render real React into jsdom; the
  // pure-function tests (*.test.js) stay in plain Node, which is faster and
  // proves they need no DOM. Playwright's browser specs live in e2e/ and are
  // run by Playwright -- `include` keeps Vitest from collecting them.
  test: {
    include: ['test/**/*.test.{js,jsx}'],
    environmentMatchGlobs: [['test/**/*.test.jsx', 'jsdom']],
    setupFiles: ['./test/setup.js'],
  },
  build: {
    rollupOptions: {
      // Two pages: the app, and the marketing page (landing.html + site/) that
      // scripts/landing-swap.mjs puts at "/" on Vercel. They share the lazy
      // three.js chunk and nothing else.
      input: { index: 'index.html', landing: 'landing.html' },
      output: {
        // Splits the React runtime into its own long-lived chunk,
        // separate from the app's own code (which changes on every
        // deploy). Rollup's default chunking already isolates the
        // genuinely large, already-lazy-loaded dependencies correctly
        // (three.js/@react-three/* -> three.module, ~734 kB; recharts ->
        // charts, ~387 kB -- neither loads until a page that actually
        // needs 3D visuals or a chart is visited, confirmed by reading
        // this app's own lazy-route setup in App.jsx, not assumed). The
        // one chunk that DOES load on every single page view is the
        // main `index` bundle (~394 kB / ~125 kB gzip), and it's
        // React + React DOM + React Router + this app's own shared
        // shell code -- there's no unused/avoidable weight to trim out
        // of it (every dependency in package.json here is genuinely
        // used app-wide, not a redesign candidate). Pulling react/
        // react-dom/react-router-dom into their own vendor chunk doesn't
        // shrink what a FIRST visit downloads, but it does mean that
        // chunk's content (and its browser cache entry) stays identical
        // across deploys that only touch app code -- a real, if modest,
        // repeat-visit win, and the standard, low-risk way to split a
        // Vite/Rollup bundle without touching how any route loads.
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          // three.js gets its own lazy chunk explicitly. It used to land
          // there only because enough lazy screens imported it for Rollup
          // to split it out by itself; when one stopped (the workout recap's
          // 3D backdrop), Rollup folded it into the 3D Stage chunk instead.
          // Named so scripts/check-bundle.mjs keeps tracking it as the
          // heavy, must-stay-lazy dependency it is.
          'three.module': ['three'],
        },
        sourcemap: true,
      },
    },
  },
  server: {
    port: Number(process.env.PORT) || 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET || 'http://127.0.0.1:4000',
        changeOrigin: true
      },
      // Mirrors vercel.json's own rewrite ("/uploads/:path*" -> the same
      // function that serves /api) so the private, authenticated image
      // route (GET /uploads/:key) is reachable in local dev too. Without
      // this, only /api was proxied to the backend, so every
      // `<img src="/uploads/...">` in the app hit Vite's own dev server
      // instead, got its SPA index.html fallback back, and silently never
      // showed an image -- while looking, from the app code alone,
      // identical to a correctly working request.
      '/uploads': {
        target: process.env.VITE_API_TARGET || 'http://127.0.0.1:4000',
        changeOrigin: true
      },
      // Mirrors vercel.json's "/iclock/:path*" rewrite: eSSL / ZKTeco
      // terminals call this host at /iclock (backend/src/routes/adms.js),
      // and Terminal setup tells the owner to point them at this host.
      '/iclock': {
        target: process.env.VITE_API_TARGET || 'http://127.0.0.1:4000',
        changeOrigin: true
      }
    }
  },
  // `vite preview` serves the real production build (no dev-mode inline
  // HMR/Fast-Refresh preamble, which a strict script-src would otherwise
  // -- and did, when first tried against `vite dev` -- correctly flag as
  // a CSP violation for code that never ships) -- this is the accurate
  // way to browser-verify the exact CSP string vercel.json will send.
  preview: {
    port: Number(process.env.PORT) || 5173,
    headers: {
      'Content-Security-Policy': PRODUCTION_CSP
    },
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET || 'http://127.0.0.1:4000',
        changeOrigin: true
      },
      // Mirrors vercel.json's own rewrite ("/uploads/:path*" -> the same
      // function that serves /api) so the private, authenticated image
      // route (GET /uploads/:key) is reachable in local dev too. Without
      // this, only /api was proxied to the backend, so every
      // `<img src="/uploads/...">` in the app hit Vite's own dev server
      // instead, got its SPA index.html fallback back, and silently never
      // showed an image -- while looking, from the app code alone,
      // identical to a correctly working request.
      '/uploads': {
        target: process.env.VITE_API_TARGET || 'http://127.0.0.1:4000',
        changeOrigin: true
      },
      // Mirrors vercel.json's "/iclock/:path*" rewrite: eSSL / ZKTeco
      // terminals call this host at /iclock (backend/src/routes/adms.js),
      // and Terminal setup tells the owner to point them at this host.
      '/iclock': {
        target: process.env.VITE_API_TARGET || 'http://127.0.0.1:4000',
        changeOrigin: true
      }
    }
  }
});
