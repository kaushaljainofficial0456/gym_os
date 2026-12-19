// ============================================================
// ACCESS-CONTROL TEST DATABASES ON POSTGRESQL
//
// Every access test file builds its own in-memory SQLite database, and
// still does by default. With TEST_DATABASE_URL set, each test gets a
// fresh PostgreSQL schema instead -- through followupsDb.js, so it is
// built from the same schema.sql and queried through the same ?->$n
// translation as src/db.js -- and the same assertions run on the engine
// production uses.
//
// Why this exists: the access event dedup lookup failed on EVERY call on
// PostgreSQL (42P18, an untyped `? IS NULL`) while all 97 SQLite access
// tests passed. SQLite cannot see what only PostgreSQL rejects.
//
// What a real database has that schema.sql alone does not is added here
// the way scripts/init-db.js adds it: subscriptions.lifecycle_status is
// a guarded migration there, not part of the CREATE TABLE, and the access
// unique indexes come from scripts/lib/accessIntegritySchema.js.
//
// Never point TEST_DATABASE_URL at a database you care about: every
// schema this creates (fu_t<pid>_<n>) is dropped when the run ends.
// ============================================================
import { memDb as sharedMemDb, pgPoolDb, PG_URL } from './followupsDb.js';
import { applyAccessIntegrityPg } from '../../scripts/lib/accessIntegritySchema.js';

export { PG_URL, pgPoolDb };

/** A fresh PostgreSQL schema for one access test (TEST_DATABASE_URL must be set). */
export async function accessPgDb() {
  if (!PG_URL) throw new Error('accessPgDb needs TEST_DATABASE_URL');
  const db = await sharedMemDb();
  await db.exec('ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS lifecycle_status TEXT');
  await applyAccessIntegrityPg((sql) => db.exec(sql));
  return db;
}
