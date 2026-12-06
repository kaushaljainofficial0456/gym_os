#!/usr/bin/env node
// ============================================================
// Door-access credentials: which key are they under, and re-encrypt them
// (SEC-31, 2026-12-06 security audit). Run by the database owner; never by
// the app, never in a build.
//
//   node scripts/access-secrets.js                       read-only report (default)
//   node scripts/access-secrets.js --reencrypt           dry run: what would change
//   node scripts/access-secrets.js --reencrypt --apply   re-encrypt under ACCESS_SECRET_KEY
//   node scripts/access-secrets.js --to-legacy [--apply] rollback: back to the JWT_SECRET-derived key
//
// Needs the SAME DATABASE_URL, JWT_SECRET and ACCESS_SECRET_KEY as the
// deployment it is for (NODE_ENV/VERCEL_ENV as there too). It prints counts
// and variable names only: never a secret, a hint, a key or a row's value.
//
// Safe by construction (services/access/secrets.js reencryptSecrets):
//   * a row is rewritten only after its new ciphertext was verified to
//     decrypt to the same value, and only if nobody changed it meanwhile
//     (compare-and-swap); unreadable rows are reported and left alone
//   * the format stays v1, which the code before SEC-31 reads whenever
//     ACCESS_SECRET_KEY is set -- so after --apply a rollback is safe as
//     long as ACCESS_SECRET_KEY stays set; --to-legacy is only for rolling
//     back to old code AND removing ACCESS_SECRET_KEY
// Take a Neon backup branch first anyway.
// ============================================================
import { getDb } from '../src/db.js';
import { accessSecretsConfig, accessSecretsInventory, reencryptSecrets } from '../src/services/access/secrets.js';

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const mode = args.has('--to-legacy') ? 'legacy' : args.has('--reencrypt') ? 'ACCESS_SECRET_KEY' : null;

async function main() {
  const db = await getDb();
  const cfg = accessSecretsConfig();
  console.log(`ACCESS_SECRET_KEY usable for new secrets: ${cfg.writable ? 'yes' : 'no'}${cfg.problem ? ` (${cfg.problem})` : ''}`);
  console.log(`ACCESS_SECRET_KEY_PREVIOUS set: ${cfg.previousKey ? 'yes' : 'no'}`);
  const before = await accessSecretsInventory(db);
  if (!before.available) {
    console.error('access_provider_secrets could not be read (table missing, or no access).');
    process.exit(2);
  }
  console.log(`Stored credentials: ${before.total}`);
  for (const [k, n] of Object.entries(before.byKey)) console.log(`  under ${k}: ${n}`);
  if (!mode) {
    if (before.byKey.legacy > 0) console.log('\nSome are under the JWT_SECRET-derived key. Do not rotate JWT_SECRET until they are re-encrypted (--reencrypt).');
    if (before.byKey.unreadable > 0) console.log('\nUnreadable rows: no configured key opens them. Check the variables match the deployment; otherwise those credentials must be re-entered by the gym.');
    return;
  }
  const counts = await reencryptSecrets(db, { to: mode, apply });
  console.log(`\n${apply ? 'Re-encrypted' : 'Dry run'} towards ${mode}:`);
  console.log(`  already under it: ${counts.already}`);
  console.log(`  ${apply ? 'changed' : 'would change'}: ${apply ? counts.changed : counts.wouldChange}`);
  console.log(`  skipped (changed meanwhile or failed verification): ${counts.skipped}`);
  console.log(`  unreadable, left alone: ${counts.unreadable}`);
  if (!apply && counts.wouldChange > 0) console.log('\nNothing was written. Add --apply to write.');
  if (apply) {
    const after = await accessSecretsInventory(db);
    console.log('\nAfter:');
    for (const [k, n] of Object.entries(after.byKey)) console.log(`  under ${k}: ${n}`);
  }
}

main().then(() => process.exit(0), (e) => { console.error(e?.message || e); process.exit(1); });
