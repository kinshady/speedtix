// Test helper: runs the REAL SpeedTix controllers/services on SQLite (built into Node 22) instead of MySQL.
// It translates the few MySQL-only functions used (NOW, DATE_ADD, ...). Used only by the tests in this folder.
const Module = require('module');
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const sqlite = new DatabaseSync(':memory:');
sqlite.exec('PRAGMA foreign_keys=ON');

function expandParams(sql, params) {
  const out = []; let i = 0;
  const s = sql.replace(/\?/g, () => {
    const p = params[i++];
    if (Array.isArray(p)) {
      if (p.length && Array.isArray(p[0])) { p.forEach((row) => out.push(...row)); return p.map((row) => '(' + row.map(() => '?').join(',') + ')').join(','); }
      out.push(...p); return p.map(() => '?').join(',') || 'NULL';
    }
    out.push(p); return '?';
  });
  return [s, out.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v instanceof Date ? v.toISOString().slice(0, 19).replace('T', ' ') : v))];
}
const U = { SECOND: 'seconds', MINUTE: 'minutes', HOUR: 'hours', DAY: 'days' };
function translate(sql, params) {
  let [s, p] = expandParams(sql, params);
  s = s.replace(/\bFOR UPDATE\b/gi, '').replace(/INSERT IGNORE/gi, 'INSERT OR IGNORE');
  s = s.replace(/ON DUPLICATE KEY UPDATE setting_value = VALUES\(setting_value\)/i, 'ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value');
  s = s.replace(/DATE_(ADD|SUB)\(NOW\(\),\s*INTERVAL\s+(\?|\d+)\s+(SECOND|MINUTE|HOUR|DAY)\)/gi, (m, op, n, u) => `datetime('now', '${op.toUpperCase() === 'ADD' ? '+' : '-'}' || ${n} || ' ${U[u.toUpperCase()]}')`);
  s = s.replace(/IF\(\? = 'paid', NOW\(\), NULL\)/g, "CASE WHEN ? = 'paid' THEN datetime('now') ELSE NULL END");
  s = s.replace(/TIMESTAMPDIFF\(SECOND, NOW\(\), ([\w.]+)\)/gi, "(CAST(strftime('%s', $1) AS INTEGER) - CAST(strftime('%s','now') AS INTEGER))");
  s = s.replace(/TIMESTAMP\(([\w.]+),\s*([\w.]+)\)/gi, "datetime($1 || ' ' || $2)");
  s = s.replace(/DATE_FORMAT\(([\w.]+),\s*'%Y-%m-01'\)/gi, "strftime('%Y-%m-01', $1)");
  s = s.replace(/\bNOW\(\)/gi, "datetime('now')").replace(/\bCURDATE\(\)/gi, "date('now')");
  return [s, p];
}
let depth = 0;
const pool = {
  async query(sql, params = []) {
    const [s, p] = translate(sql, params);
    let stmt;
    try { stmt = sqlite.prepare(s); } catch (e) { e.message += '\n  SQL: ' + s.replace(/\s+/g, ' ').slice(0, 300); throw e; }
    if (/^\s*(SELECT|WITH)/i.test(s)) { try { return [stmt.all(...p).map((r) => ({ ...r })), []]; } catch (e) { e.message += '\n  SQL: ' + s.replace(/\s+/g, ' ').slice(0, 300); throw e; } }
    try { const r = stmt.run(...p); return [{ insertId: Number(r.lastInsertRowid), affectedRows: r.changes }, undefined]; }
    catch (e) { if (/UNIQUE constraint/.test(e.message)) e.code = 'ER_DUP_ENTRY'; else e.message += '\n  SQL: ' + s.replace(/\s+/g, ' ').slice(0, 300); throw e; }
  },
  async getConnection() {
    return { query: (a, b) => pool.query(a, b), release() {},
      async beginTransaction() { sqlite.exec(depth === 0 ? 'BEGIN' : `SAVEPOINT sp${depth}`); depth++; },
      async commit() { depth--; sqlite.exec(depth === 0 ? 'COMMIT' : `RELEASE sp${depth}`); },
      async rollback() { depth--; sqlite.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO sp${depth}; RELEASE sp${depth}`); } };
  }
};
const orig = Module._load;
const stubFn = new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : stubFn), apply: () => stubFn, construct: () => stubFn });
Module._load = function (req) {
  if (req === 'mysql2/promise') return { createPool: () => pool };
  if (req === 'dotenv') return { config() {} };
  if (req === 'bcrypt') return { hash: async (p) => '$fake$' + p, compare: async (p, h) => h === '$fake$' + p };
  if (req === 'qrcode') return { toBuffer: async (t) => Buffer.from('PNG:' + t), toDataURL: async () => 'data:image/png;base64,AA==' };
  if (['pdfkit', 'exceljs', 'nodemailer', 'multer', 'express', 'express-session', 'helmet', 'express-rate-limit'].includes(req)) return stubFn;
  return orig.apply(this, arguments);
};

function ddl(sql) {
  let s = sql.replace(/\)\s*ENGINE=InnoDB/g, ')');
  s = s.replace(/B?I?G?INT UNSIGNED AUTO_INCREMENT PRIMARY KEY/g, 'INTEGER PRIMARY KEY AUTOINCREMENT').replace(/\bINT UNSIGNED AUTO_INCREMENT PRIMARY KEY/g, 'INTEGER PRIMARY KEY AUTOINCREMENT');
  s = s.replace(/ENUM\([^)]*\)/g, 'TEXT').replace(/ ON UPDATE CURRENT_TIMESTAMP/g, '');
  s = s.split('\n').filter((l) => !/^\s*INDEX\s/.test(l)).map((l) => l.replace(/UNIQUE KEY \w+ \(/, 'UNIQUE (')).join('\n');
  s = s.replace(/,\s*\n\s*\)/g, '\n)');
  return s;
}
function buildSchema() {
  const m = require(require('path').join(__dirname, '..', 'database', 'migrate.js'));
  sqlite.exec(`
  CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, full_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'attendee', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    phone TEXT, status TEXT NOT NULL DEFAULT 'active', is_primary INTEGER NOT NULL DEFAULT 0, profile_photo TEXT, organization TEXT, organization_info TEXT, interests TEXT, totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0, must_change_password INTEGER NOT NULL DEFAULT 0, last_login TEXT);
  CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT, category TEXT NOT NULL, location TEXT, event_date TEXT, event_time TEXT, ticket_price REAL NOT NULL DEFAULT 0, total_tickets INTEGER NOT NULL DEFAULT 0, available_tickets INTEGER NOT NULL DEFAULT 0, image TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status TEXT NOT NULL DEFAULT 'draft', organizer_id INTEGER REFERENCES users(id) ON DELETE SET NULL, slug TEXT UNIQUE, short_description TEXT, event_kind TEXT, event_type TEXT NOT NULL DEFAULT 'physical', end_date TEXT, end_time TEXT, timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi', is_recurring INTEGER NOT NULL DEFAULT 0, recurrence_rule TEXT, venue_id INTEGER REFERENCES venues(id) ON DELETE SET NULL, virtual_url TEXT, has_seating INTEGER NOT NULL DEFAULT 0, terms TEXT, refund_policy TEXT, refundable INTEGER NOT NULL DEFAULT 1, refund_days_before INTEGER NOT NULL DEFAULT 7, age_restriction TEXT, event_rules TEXT, contact_email TEXT, contact_phone TEXT, image_sm TEXT, image_lg TEXT, image_alt TEXT, views INTEGER NOT NULL DEFAULT 0, published_at TEXT, rejected_reason TEXT, approved_by INTEGER, approved_at TEXT, reminder_sent INTEGER NOT NULL DEFAULT 0, updated_at TEXT);
  CREATE TABLE tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, event_id INTEGER NOT NULL REFERENCES events(id), ticket_code TEXT NOT NULL UNIQUE, quantity INTEGER NOT NULL DEFAULT 1, total_price REAL NOT NULL, purchase_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, status TEXT NOT NULL DEFAULT 'valid',
    order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL, order_item_id INTEGER, ticket_type_id INTEGER REFERENCES ticket_types(id) ON DELETE SET NULL, seat_id INTEGER REFERENCES seats(id) ON DELETE SET NULL, attendee_name TEXT, attendee_email TEXT, qr_token TEXT UNIQUE, checked_in_at TEXT, checked_in_by INTEGER REFERENCES users(id) ON DELETE SET NULL, gate_id INTEGER REFERENCES gates(id) ON DELETE SET NULL);`);
  for (const t of [...m.TABLES, ...m.TABLES_AFTER_TICKETS, m.PASSWORD_RESETS_TABLE]) { try { sqlite.exec(ddl(t)); } catch (e) { throw new Error('DDL failed: ' + e.message + '\n' + ddl(t).slice(0, 400)); } }
}
module.exports = { sqlite, pool, buildSchema };
