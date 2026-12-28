// Integration test of the forgot-password flow: REAL controller code on a SQLite stand-in for MySQL.
const Module = require('module');
const path = require('path');
const assert = require('assert');
const { DatabaseSync } = require('node:sqlite');
const sqlite = new DatabaseSync(':memory:');
sqlite.exec('PRAGMA foreign_keys=ON');
const ROOT = path.join(__dirname, '..');

// ---- tiny MySQL -> SQLite translation (only what this flow needs) ----
function translate(sql, params) {
  let s = sql.replace(/\bFOR UPDATE\b/gi, '').replace(/INSERT IGNORE/gi, 'INSERT OR IGNORE');
  const unit = { SECOND: 'seconds', MINUTE: 'minutes', HOUR: 'hours', DAY: 'days' };
  s = s.replace(/DATE_(ADD|SUB)\(NOW\(\),\s*INTERVAL\s+(\?|\d+)\s+(SECOND|MINUTE|HOUR|DAY)\)/gi, (m, op, n, u) => `datetime('now', '${op.toUpperCase() === 'ADD' ? '+' : '-'}' || ${n} || ' ${unit[u.toUpperCase()]}')`);
  s = s.replace(/\bNOW\(\)/gi, "datetime('now')").replace(/\bCURDATE\(\)/gi, "date('now')");
  return [s, params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? Number(p) : p))];
}
const pool = {
  async query(sql, params = []) {
    const [s, p] = translate(sql, params);
    const stmt = sqlite.prepare(s);
    if (/^\s*(SELECT|WITH)/i.test(s)) return [stmt.all(...p).map((r) => ({ ...r })), []];
    try { const r = stmt.run(...p); return [{ insertId: Number(r.lastInsertRowid), affectedRows: r.changes }, undefined]; }
    catch (e) { if (/UNIQUE constraint/.test(e.message)) e.code = 'ER_DUP_ENTRY'; throw e; }
  },
  async getConnection() { return { query: (a, b) => pool.query(a, b), beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {} }; }
};
const orig = Module._load;
Module._load = function (req) {
  if (req === 'mysql2/promise') return { createPool: () => pool };
  if (req === 'dotenv') return { config() {} };
  if (req === 'bcrypt') return { hash: async (p) => '$fake$' + p, compare: async (p, h) => h === '$fake$' + p };
  if (req === 'nodemailer') return {};
  return orig.apply(this, arguments);
};

sqlite.exec(`
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, full_name TEXT, email TEXT UNIQUE, password TEXT, role TEXT DEFAULT 'attendee', phone TEXT, status TEXT DEFAULT 'active', must_change_password INTEGER DEFAULT 0, totp_enabled INTEGER DEFAULT 0, totp_secret TEXT, profile_photo TEXT);
CREATE TABLE password_resets (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, channel TEXT NOT NULL, destination TEXT NOT NULL, otp_hash TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL, verified_at TEXT, used_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, action TEXT, entity_type TEXT, entity_id INTEGER, details TEXT, ip TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, type TEXT, title TEXT, message TEXT, link TEXT, is_read INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE message_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT, recipient TEXT, subject TEXT, body TEXT, status TEXT, error TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
INSERT INTO users (full_name,email,password,phone) VALUES ('Jane Wanjiku','jane@example.com','$fake$OldPass1','+254 712 345 678');
INSERT INTO users (full_name,email,password,phone,status) VALUES ('Sam Suspended','sam@example.com','$fake$x','0722 000 111','suspended');
INSERT INTO users (full_name,email,password,phone) VALUES ('Twin One','t1@example.com','$fake$x','0733 111 222');
INSERT INTO users (full_name,email,password,phone) VALUES ('Twin Two','t2@example.com','$fake$x','0733 111 222');
`);

process.chdir(ROOT);
delete process.env.SMTP_HOST; delete process.env.AT_API_KEY;
const auth = require(path.join(ROOT, 'controllers', 'authController'));

// capture the dev-console OTP
let lastOtp = null;
const realLog = console.log;
console.log = (...a) => { const m = /code for .*: (\d{6})/.exec(a.join(' ')); if (m) lastOtp = m[1]; else realLog(...a); };

const call = (handler, session, body) => new Promise((resolve) => {
  const req = { body, session, ip: '127.0.0.1' };
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); }, set() { return this; } };
  handler(req, res, (err) => resolve({ status: err.status || 500, body: { message: err.message }, err }));
});
const q = (sql, ...p) => sqlite.prepare(sql).all(...p);
const age = (sec) => sqlite.exec(`UPDATE password_resets SET created_at = datetime('now', '-${sec} seconds')`);
const ok = (name) => realLog('  ✓', name);

(async () => {
  realLog('forgot-password flow:');
  let S = {}; let r;

  // 1. unknown email -> same generic answer, nothing sent
  r = await call(auth.forgot, S, { identifier: 'nobody@example.com' });
  assert.strictEqual(r.status, 200); assert(/If an account matches/.test(r.body.message));
  assert.strictEqual(q('SELECT * FROM password_resets').length, 0); assert.strictEqual(lastOtp, null);
  ok('unknown email gets the same generic reply and no code is created');

  // 2. validation
  assert.strictEqual((await call(auth.forgot, {}, { identifier: '' })).status, 400);
  assert.strictEqual((await call(auth.forgot, {}, { identifier: 'bad@' })).status, 400);
  assert.strictEqual((await call(auth.forgot, {}, { identifier: '12345' })).status, 400);
  ok('empty / invalid email / short phone are rejected');

  // 3. real email -> code stored hashed, email "sent" (outbox), nothing in plain text in the table
  S = {}; r = await call(auth.forgot, S, { identifier: 'Jane@Example.com' });
  assert.strictEqual(r.status, 200); assert(/^\d{6}$/.test(lastOtp), 'otp captured');
  const row = q('SELECT * FROM password_resets')[0];
  assert.strictEqual(row.channel, 'email'); assert.strictEqual(row.destination, 'jane@example.com');
  assert(row.otp_hash.length === 64 && !row.otp_hash.includes(lastOtp));
  await new Promise((r2) => setTimeout(r2, 50));
  const mail = q("SELECT * FROM message_outbox WHERE channel='email'")[0];
  assert(mail && mail.body.includes(lastOtp) && mail.recipient === 'jane@example.com');
  ok('email OTP created (stored only as a hash) and handed to the email service');
  const otp1 = lastOtp;

  // 4. resend within 60 s is throttled (no second row), still generic
  r = await call(auth.forgot, S, { identifier: 'jane@example.com' });
  assert.strictEqual(q('SELECT * FROM password_resets').length, 1);
  ok('resend inside the 60-second cool-down creates no new code');

  // 5. wrong codes are counted, 5 wrong locks the code
  for (let i = 0; i < 5; i++) { r = await call(auth.forgotVerify, S, { code: '000000' === otp1 ? '111111' : '000000' }); assert.strictEqual(r.status, 400, 'wrong ' + i); }
  r = await call(auth.forgotVerify, S, { code: otp1 });
  assert.strictEqual(r.status, 429, 'locked even with the right code');
  ok('5 wrong attempts lock the code (even the correct one is refused afterwards)');

  // 6. after the cool-down a NEW code works and the old one is dead
  age(120); S = {}; lastOtp = null;
  await call(auth.forgot, S, { identifier: 'jane@example.com' });
  const otp2 = lastOtp; assert(otp2 && otp2 !== null);
  assert.strictEqual(q('SELECT * FROM password_resets WHERE used_at IS NULL').length, 1);
  r = await call(auth.forgotVerify, S, { code: otp1 === otp2 ? '999999' : otp1 }); assert.strictEqual(r.status, 400);
  ok('requesting a new code invalidates the old one');

  // 7. reset is refused before verification
  r = await call(auth.forgotReset, S, { new_password: 'NewPass123', confirm_password: 'NewPass123' });
  assert.strictEqual(r.status, 403);
  ok('cannot set a new password before the code is verified');

  // 8. correct code -> verified; password rules; then success
  r = await call(auth.forgotVerify, S, { code: otp2 }); assert.strictEqual(r.status, 200);
  assert.strictEqual((await call(auth.forgotReset, S, { new_password: 'abc', confirm_password: 'abc' })).status, 400);
  assert.strictEqual((await call(auth.forgotReset, S, { new_password: 'NewPass123', confirm_password: 'Different1' })).status, 400);
  r = await call(auth.forgotReset, S, { new_password: 'NewPass123', confirm_password: 'NewPass123' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(q("SELECT password FROM users WHERE email='jane@example.com'")[0].password, '$fake$NewPass123');
  assert(q('SELECT * FROM password_resets WHERE used_at IS NULL').length === 0);
  assert(q("SELECT * FROM notifications WHERE type='security'").length === 1);
  assert(q("SELECT * FROM audit_logs WHERE action='auth.password_reset'").length === 1);
  ok('verified code -> password changed, code consumed, user notified, audit entry written');

  // 9. replay attempts
  r = await call(auth.forgotReset, S, { new_password: 'Hacker1234', confirm_password: 'Hacker1234' });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(q("SELECT password FROM users WHERE email='jane@example.com'")[0].password, '$fake$NewPass123');
  ok('the same reset session cannot be replayed');

  // 10. phone path: number written differently still matches; SMS channel used
  age(500); S = {}; lastOtp = null;
  r = await call(auth.forgot, S, { identifier: '0712345678' });
  assert.strictEqual(r.body.channel, 'sms'); assert(/^\d{6}$/.test(lastOtp));
  await new Promise((r2) => setTimeout(r2, 50));
  const sms = q("SELECT * FROM message_outbox WHERE channel='sms' AND body LIKE '%reset code%'")[0];
  if (!(sms && sms.body.includes(lastOtp))) { realLog('OUTBOX', q('SELECT channel,recipient,status,substr(body,1,40) b FROM message_outbox'), 'rows', q('SELECT id,channel,destination,used_at FROM password_resets')); } assert(sms && sms.body.includes(lastOtp), 'sms outbox'); 
  r = await call(auth.forgotVerify, S, { code: lastOtp }); assert.strictEqual(r.status, 200);
  ok('phone number (0712345678 vs +254 712 345 678) finds the account and sends an SMS code');

  // 11. expired verified session (>15 min after verification)
  sqlite.exec("UPDATE password_resets SET verified_at = datetime('now','-20 minutes') WHERE verified_at IS NOT NULL AND used_at IS NULL");
  r = await call(auth.forgotReset, S, { new_password: 'Another123', confirm_password: 'Another123' });
  assert.strictEqual(r.status, 410);
  ok('a verified code that sat unused for 15+ minutes is rejected');

  // 12. expired code
  age(500); S = {}; lastOtp = null;
  await call(auth.forgot, S, { identifier: 'jane@example.com' });
  sqlite.exec("UPDATE password_resets SET expires_at = datetime('now','-1 minutes') WHERE used_at IS NULL");
  r = await call(auth.forgotVerify, S, { code: lastOtp }); assert.strictEqual(r.status, 400);
  ok('an expired code is refused');

  // 13. suspended account and shared phone number get no code
  const before = q('SELECT COUNT(*) AS n FROM password_resets')[0].n;
  S = {}; await call(auth.forgot, S, { identifier: 'sam@example.com' });
  await call(auth.forgot, {}, { identifier: '0733111222' });
  assert.strictEqual(q('SELECT COUNT(*) AS n FROM password_resets')[0].n, before);
  ok('suspended accounts and phone numbers shared by 2 accounts never receive a code');

  // 14. verify without ever requesting a code
  r = await call(auth.forgotVerify, {}, { code: '123456' }); assert.strictEqual(r.status, 400);
  r = await call(auth.forgotVerify, { reset: { rowId: null, attempts: 0 } }, { code: '123456' }); assert.strictEqual(r.status, 400);
  ok('verifying without a request fails with the same message as a wrong code');
  realLog('\nALL FORGOT-PASSWORD CHECKS PASSED');
})().catch((e) => { realLog('FAILED:', e); process.exit(1); });
