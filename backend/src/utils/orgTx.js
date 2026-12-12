// ============================================================
// ORG-SCOPED DATABASE ACCESS -- the Manager Portal's scoped()/write()
// pattern (routes/manager.js), shared so new routers do not copy it.
//
//   orgRead(db, orgId, fn)   On PostgreSQL, runs fn inside db.tx() with
//                            app.org_id set, so row-level security backs up
//                            every query's own org filter. SQLite (dev and
//                            tests) has no RLS and one connection, so it
//                            reads directly.
//   orgWrite(db, orgId, fn)  Always one transaction (atomic), org-scoped on
//                            PostgreSQL.
//
// The org id passed in must come from the verified token (req.orgId), never
// from the request body or URL.
// ============================================================

export const orgRead = (db, orgId, fn) => (db.driver === 'postgres' ? db.tx(fn, { orgId }) : fn(db));

export const orgWrite = (db, orgId, fn) => db.tx(fn, { orgId });
