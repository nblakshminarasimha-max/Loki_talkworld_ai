// A stand-in for Cloudflare D1 (which is SQLite) built on node:sqlite, so the data Worker runs for real in tests.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cloudflare', 'data-worker', 'schema.sql'), 'utf8');

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON'); // D1 enforces them
  db.exec(SCHEMA);
  const plain = (row) => (row ? { ...row } : null);
  const stmt = (sql, params = []) => ({
    bind: (...p) => {
      for (const v of p) if (v === undefined || typeof v === 'boolean') throw new TypeError('D1 refuses that value');
      return stmt(sql, p);
    },
    async first() { return plain(db.prepare(sql).get(...params)); },
    async all() { return { success: true, results: db.prepare(sql).all(...params).map(plain) }; },
    async run() { const r = db.prepare(sql).run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    async batch(list) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of list) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
