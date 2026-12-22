// ============================================================
// HIKVISION DEMO GYM, on this machine only.
//
//   npm run seed:hikvision                 build (or rebuild) the demo gym
//   npm run seed:hikvision -- --scan 1021  one fingerprint scan, right now
//
// Refuses to run against PostgreSQL or in production. Run `npm run init`
// first if the local database does not exist yet. What it creates:
// scripts/lib/hikvisionDemo.js. How to use it: docs/HIKVISION_INTEGRATION.md.
// ============================================================
import { config } from '../src/config.js';

if (config.databaseUrl || process.env.DATABASE_URL || process.env.NODE_ENV === 'production' || process.env.VERCEL) {
  console.error('[hikvision-demo] Refused: this is for the local SQLite database only. Unset DATABASE_URL and try again.');
  process.exit(1);
}
const { getDb } = await import('../src/db.js');
const { DEMO, UNMAPPED, seedHikvisionDemo, demoScan } = await import('./lib/hikvisionDemo.js');

const db = await getDb();
const i = process.argv.indexOf('--scan');
try {
  if (i >= 0) {
    const no = process.argv[i + 1];
    if (!no) throw new Error('Which Employee No.? For example: npm run seed:hikvision -- --scan 1021');
    const r = await demoScan(db, no);
    console.log(`[hikvision-demo] Employee No. ${no}: ${r.outcome || r.status}${r.reason ? ` (${r.reason})` : ''}`);
  } else {
    const r = await seedHikvisionDemo(db);
    console.log(`[hikvision-demo] ${DEMO.gym}: ${r.imported} members imported, ${r.scans} scans`, r.outcomes);
    console.log(`[hikvision-demo] Sign in: ${DEMO.ownerEmail} / ${DEMO.password}`);
    console.log(`[hikvision-demo] Waiting to be mapped: ${Object.entries(UNMAPPED).map(([no, name]) => `${no} is ${name}`).join(', ')}`);
  }
} catch (e) {
  console.error(`[hikvision-demo] ${/no such table/i.test(e.message) ? 'The local database is not set up. Run: npm run init' : e.message}`);
  process.exitCode = 1;
}
