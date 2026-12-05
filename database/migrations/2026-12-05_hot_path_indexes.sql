-- ============================================================
-- 2026-12-05  Hot-path indexes (BARBELL system audit, item PERF-01)
--
-- STATUS: PREPARED, NOT APPLIED. Applying this to any shared or production
-- database needs the owner's approval (BARBELL_PENDING_APPROVALS.md, A-01).
--
-- WHAT. Seven indexes on foreign-key columns that per-member screens and
-- badges look rows up by. PostgreSQL does not index a foreign key by itself,
-- and none of these had an index leading with the looked-up column, so every
-- one of these lookups is a full scan of a table that grows with the whole
-- platform (every gym's members), not with one member's history:
--
--   subscriptions(client_id)  member profile, renewals, membership actions
--                             (clients.js:405, admin.js:720/801, enrollment.js:512/616)
--   payments(client_id)       member profile payment history (clients.js:408)
--   attendance(client_id)     member profile visits + count (clients.js:410/412)
--   messages(client_id)       a conversation thread (messages.js:33)
--   messages(to_user, read)   the unread badge, polled by trainers (messages.js:100)
--   users(org_id, role)       gym owner / staff lookups (console.js:169,
--                             followups.js:896, enterprise/notifications.js:27)
--   trainers(org_id)          trainer counts (console.js:171/1017,
--                             subscriptionLifecycle.js:183)
--
-- They also make ON DELETE CASCADE from organizations/clients/users an index
-- probe instead of a scan of each child table.
--
-- MEASURED (scripts/index-benchmark.mjs, SQLite stand-in): at 50,000 members
-- (200 gyms x 250) a member's visit count went from 43 ms (full scan of 1.5M
-- attendance rows) to 5 us; a message thread from 17 ms to 39 us. The scans
-- grow linearly with the number of members on the whole platform. Full table
-- in BARBELL_PERFORMANCE_AUDIT.md.
--
-- Considered and NOT added: notifications(user_id, created_at) -- the bell
-- list is already served by idx_notif_user(user_id, read) from init-db.js and
-- measured 1x; events(org_id, ...) -- the busiest INSERT table, read by org
-- only on an owner-only error page.
--
-- HOW TO APPLY (Postgres / Neon). CONCURRENTLY builds each index without
-- blocking writes, and cannot run inside a transaction -- run this file with
-- autocommit on (psql's default), NOT wrapped in BEGIN/COMMIT, as the admin
-- role (PG_ADMIN_URL), never the runtime role. IF NOT EXISTS makes a re-run
-- harmless. If a CONCURRENTLY build is interrupted it can leave an INVALID
-- index: check with
--   SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;
-- and DROP INDEX CONCURRENTLY that one before re-running.
--
-- Cost: each index adds one entry per INSERT on its table. None of these
-- tables is write-hot per request (unlike `events`, which was deliberately
-- left alone -- see the performance audit).
--
-- ROLLBACK: DROP INDEX CONCURRENTLY IF EXISTS <name>; for each name below.
-- Nothing reads these by name; dropping one only restores the old plan.
--
-- database/schema.sql carries the same definitions (without CONCURRENTLY)
-- so new databases, tests and init-db get them; apply THIS file to an
-- existing production database first, so init-db's IF NOT EXISTS is a no-op
-- there instead of a blocking build.
-- ============================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_subscriptions_client ON subscriptions(client_id, end_date);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_payments_client ON payments(client_id, paid_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_attendance_client ON attendance(client_id, date);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_client_created ON messages(client_id, created_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_to_unread ON messages(to_user, read);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users_org_role ON users(org_id, role);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_trainers_org ON trainers(org_id);
