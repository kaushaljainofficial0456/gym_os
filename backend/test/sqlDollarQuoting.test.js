// ============================================================
// The PostgreSQL DDL files must have intact dollar quoting.
//
// database/rls.sql once shipped `DO $ ... END $;` (a JavaScript
// String.replace turned `$$` into `$`). PostgreSQL rejects the whole file,
// db:init stops before any row-level-security policy is applied, and only
// the PostgreSQL CI job could notice. This check reads the files as text,
// so the SQLite job (and any machine without PostgreSQL) catches it too.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILES = ['database/rls.sql', 'database/schema.sql'];

/** Strip `-- line comments` so prose such as "costs $5" can't confuse the count. */
const withoutComments = (sql) => sql.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n');

for (const rel of FILES) {
  test(`${rel}: every DO block opens and closes with a full $$ (or $tag$) quote`, () => {
    const sql = withoutComments(fs.readFileSync(path.join(root, rel), 'utf8'));
    sql.split('\n').forEach((line, i) => {
      // A lone `$` right after DO / END / AS is the broken form.
      assert.doesNotMatch(line, /^\s*(DO|END)\s+\$(\s|;|$)/i, `${rel}:${i + 1} has a single-$ quote: ${line.trim()}`);
      assert.doesNotMatch(line, /\bAS\s+\$(\s|;|$)/i, `${rel}:${i + 1} has a single-$ quote: ${line.trim()}`);
    });
    // Untagged $$ quotes come in pairs.
    const pairs = (sql.match(/\$\$/g) || []).length;
    assert.equal(pairs % 2, 0, `${rel} has an unbalanced number of $$ quotes (${pairs})`);
  });
}
