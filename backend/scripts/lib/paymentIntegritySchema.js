// ============================================================
// PAYMENT INTEGRITY — the database constraints behind "one payment, one
// history row, one invoice, one refund record".
//
//   - invoices.provider_payment_id: the gateway payment an invoice is for
//     (shown on the PDF).
//   - refunds.provider_status: Razorpay's own refund state, verbatim
//     (pending | processed | failed), next to our mapped status.
//   - ONE invoice per payment order.
//   - ONE payment_transactions row per (order, gateway payment, outcome):
//     a repeated verification or webhook cannot add a second.
//   - ONE refunds row per Razorpay refund id: a refund webhook and the
//     app's own refund call cannot record the same refund twice.
//
// The unique indexes are GUARDED: a database that already holds
// duplicates (written before these constraints existed) keeps every row
// -- history is never deleted or rewritten here -- and the index is
// skipped with a loud warning instead, so `db:init` still succeeds. The
// application code enforces the same rules on its own (guarded UPDATEs,
// look-before-insert inside one transaction), so behaviour is correct
// either way; the index is the backstop.
// ============================================================

export const PAYMENT_INTEGRITY_COLUMNS = [
  ['invoices', 'provider_payment_id', 'provider_payment_id TEXT'],
  ['refunds', 'provider_status', 'provider_status TEXT'],
];

export const PAYMENT_INTEGRITY_INDEXES = [
  {
    name: 'idx_invoices_one_per_order',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_one_per_order ON invoices(order_id)',
    dupCheck: 'SELECT order_id FROM invoices GROUP BY order_id HAVING COUNT(*) > 1 LIMIT 1',
  },
  {
    name: 'idx_payment_txns_unique_outcome',
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_txns_unique_outcome
            ON payment_transactions(order_id, provider_payment_id, status)
            WHERE provider_payment_id IS NOT NULL`,
    dupCheck: `SELECT order_id FROM payment_transactions WHERE provider_payment_id IS NOT NULL
                GROUP BY order_id, provider_payment_id, status HAVING COUNT(*) > 1 LIMIT 1`,
  },
  {
    name: 'idx_refunds_provider_refund_id',
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS idx_refunds_provider_refund_id
            ON refunds(provider_refund_id) WHERE provider_refund_id IS NOT NULL`,
    dupCheck: `SELECT provider_refund_id FROM refunds WHERE provider_refund_id IS NOT NULL
                GROUP BY provider_refund_id HAVING COUNT(*) > 1 LIMIT 1`,
  },
];

/** `query(sql)` runs a statement and resolves to its rows (or nothing). */
async function applyIndexes(query, log) {
  const skipped = [];
  for (const ix of PAYMENT_INTEGRITY_INDEXES) {
    const dups = await query(ix.dupCheck);
    if (dups && dups.length) {
      skipped.push(ix.name);
      log(`[payment-integrity] WARNING: ${ix.name} not created -- existing duplicate rows found. ` +
        'Nothing was deleted. The app still prevents NEW duplicates; review the old ones, then re-run db:init.');
      continue;
    }
    await query(ix.sql);
  }
  return { skipped };
}

export async function applyPaymentIntegritySqlite(db, log = console.warn) {
  for (const [table, col, ddl] of PAYMENT_INTEGRITY_COLUMNS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
  return applyIndexes(async (sql) => {
    const trimmed = sql.trim().toUpperCase();
    if (trimmed.startsWith('SELECT')) return db.prepare(sql).all();
    db.exec(sql);
    return [];
  }, log);
}

/** `query` is pg's pool.query (resolves to { rows }). */
export async function applyPaymentIntegrityPg(query, log = console.warn) {
  for (const [table, , ddl] of PAYMENT_INTEGRITY_COLUMNS) await query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${ddl}`);
  return applyIndexes(async (sql) => (await query(sql))?.rows || [], log);
}
