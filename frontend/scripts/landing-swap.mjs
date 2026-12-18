// Runs after `vite build`, on Vercel only: makes "/" the marketing page.
//
// Vercel serves a file that exists in the output (dist/index.html, the app
// shell) for "/" before it looks at any rewrite, so a "/" -> /landing.html
// rewrite never fires. Instead the build output itself is arranged:
//   dist/index.html   -> dist/app.html     (the app shell, every app route)
//   dist/landing.html -> dist/index.html   (what "/" serves)
// vercel.json's catch-all rewrite points at /app.html to match.
//
// Locally (no VERCEL env var) it does nothing, so `vite dev`, `vite preview`,
// the bundle check and the Playwright suite see the normal build.
import { renameSync, copyFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

if (!process.env.VERCEL) {
  console.log('landing-swap: not on Vercel, build left as is.');
  process.exit(0);
}

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const shell = join(dist, 'index.html');
const landing = join(dist, 'landing.html');

if (!existsSync(shell) || !existsSync(landing)) {
  console.error('landing-swap: dist/index.html or dist/landing.html is missing; run vite build first.');
  process.exit(1);
}

renameSync(shell, join(dist, 'app.html'));
copyFileSync(landing, shell);
console.log('landing-swap: app shell is dist/app.html; "/" serves the landing page.');
