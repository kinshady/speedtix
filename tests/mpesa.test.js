// M-Pesa (Daraja) STK Push - tested against a FAKE Safaricom (global fetch is replaced), using the real SpeedTix code.
// Proves: request format, never trusting the callback body, status polling, background re-check, Till support, setup check.
const assert = require('assert');
const path = require('path');
const { sqlite, buildSchema } = require('./shim.js');
const ROOT = path.join(__dirname, '..');
process.chdir(ROOT);
buildSchema();
const realLog = console.log;
console.log = (...a) => { if (!/DEV\]/.test(a.join(' '))) realLog(...a); };
for (const k of Object.keys(process.env)) if (/^(MPESA_|PAYMENTS_MODE|PAYSTACK_)/.test(k)) delete process.env[k];

const chk = require(path.join(ROOT, 'controllers/checkoutController'));
const adm = require(path.join(ROOT, 'controllers/adminController'));
const q = (sql, ...p) => sqlite.prepare(sql).all(...p).map((r) => ({ ...r }));
const one = (sql, ...p) => q(sql, ...p)[0];

sqlite.prepare("INSERT INTO settings VALUES ('order_hold_minutes','10')").run();
const uid = (n, e, r) => Number(sqlite.prepare('INSERT INTO users (full_name,email,password,role,phone) VALUES (?,?,?,?,?)').run(n, e, '$fake$x', r, '0712345678').lastInsertRowid);
const U = { att: uid('Amina One', 'a@x.com', 'attendee'), admin: uid('Admin User', 'ad@x.com', 'super_admin'), org: uid('Olive Org', 'o@x.com', 'organizer') };
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const EV = Number(sqlite.prepare("INSERT INTO events (title,slug,category,status,organizer_id,event_date,event_time,end_date,end_time,total_tickets,available_tickets,ticket_price) VALUES ('Jazz','jazz','Music','published',?,?,'18:00:00',?,'22:00:00',50,50,3000)").run(U.org, day(20), day(20)).lastInsertRowid);
const TT = Number(sqlite.prepare("INSERT INTO ticket_types (event_id,name,price,quantity_total,quantity_available,max_per_attendee,access_level,status) VALUES (?,?,3000,50,50,20,'general','active')").run(EV, 'Regular').lastInsertRowid);
const sess = (k) => one('SELECT id,full_name,email,role FROM users WHERE id=?', U[k]);

const call = (handler, who, { params = {}, query = {}, body = {} } = {}) => new Promise((resolve) => {
  const req = { session: { user: who ? sess(who) : undefined }, params, query, body, ip: '127.0.0.1', get: () => null, protocol: 'http' };
  const done = (b) => resolve({ status: res.statusCode, body: b });
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json: done, send: done, set() { return this; } };
  handler(req, res, (err) => resolve({ status: err.status || 500, body: { message: err.message }, err }));
});
const must = (r, s = 200) => { assert.strictEqual(r.status, s, `expected ${s}, got ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };

// ---------------- fake Safaricom ----------------
const calls = []; let checkoutN = 0; let failAuth = false; let queryReply = { errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' };
global.fetch = async (url, opts = {}) => {
  calls.push({ url, opts });
  const ok = (j) => ({ ok: true, status: 200, json: async () => j });
  if (url.includes('/oauth/v1/generate')) return failAuth ? { ok: false, status: 401, json: async () => ({}) } : ok({ access_token: 'TOKEN123', expires_in: '3599' });
  if (url.includes('/mpesa/stkpush/v1/processrequest')) return ok({ ResponseCode: '0', CheckoutRequestID: `ws_CO_${++checkoutN}`, CustomerMessage: 'Success. Request accepted for processing' });
  if (url.includes('/mpesa/stkpushquery/v1/query')) return ok(queryReply);
  throw new Error('unexpected URL ' + url);
};
const lastStk = () => JSON.parse([...calls].reverse().find((c) => c.url.includes('processrequest')).opts.body);

async function newOrder() {
  const o = must(await call(chk.hold, 'att', { body: { event_id: EV, items: [{ ticket_type_id: TT, quantity: 1 }] } }), 201).order;
  must(await call(chk.saveDetails, 'att', { params: { id: o.id }, body: { buyer_name: 'Amina One', buyer_email: 'a@x.com' } }));
  return o.id;
}
const tickets = (orderId) => q('SELECT * FROM tickets WHERE order_id=?', orderId);

let pass = 0, fail = 0;
async function step(name, fn) { try { await fn(); pass++; realLog('  ✓', name); } catch (e) { fail++; realLog('  ✗', name, '\n     ', String(e.message).split('\n').join('\n      ')); } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  realLog('M-Pesa STK Push (fake Safaricom):');
  let O1, P1;

  await step('demo mode by default: simulator is offered', async () => {
    const st = must(await call(adm.paymentSetup, 'admin')); assert.strictEqual(st.live, false); assert.strictEqual(st.mode_value_in_env, '(not set)');
    O1 = await newOrder();
    const p = must(await call(chk.payOrder, 'att', { params: { id: O1 }, body: { method: 'mpesa', phone: '0712345678' } })); assert.strictEqual(p.simulation, true);
    assert.strictEqual(calls.length, 0, 'no call to Safaricom in demo mode');
  });

  await step('live mode but keys missing -> clear error that names the missing settings', async () => {
    process.env.PAYMENTS_MODE = 'live';
    const r = await call(chk.payOrder, 'att', { params: { id: O1 }, body: { method: 'mpesa', phone: '0712345678' } });
    assert.strictEqual(r.status, 503); assert(/MPESA_CONSUMER_KEY/.test(r.body.message) && /MPESA_PASSKEY/.test(r.body.message), r.body.message);
    const st = must(await call(adm.paymentSetup, 'admin')); assert.strictEqual(st.live, true); assert.strictEqual(st.missing.length, 5);
  });

  await step('mode value is tolerant of case and spaces (" Live ")', async () => {
    process.env.PAYMENTS_MODE = ' Live '; assert.strictEqual(must(await call(adm.paymentSetup, 'admin')).live, true); process.env.PAYMENTS_MODE = 'live';
  });

  Object.assign(process.env, { MPESA_ENV: 'sandbox', MPESA_CONSUMER_KEY: 'myKey', MPESA_CONSUMER_SECRET: 'mySecret', MPESA_SHORTCODE: '174379', MPESA_PASSKEY: 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919', MPESA_CALLBACK_URL: 'https://abc.ngrok.io/api/payments/stk-callback', MPESA_CALLBACK_TOKEN: 'tok' });

  await step('STK push request is built exactly as Daraja expects', async () => {
    assert.strictEqual((await call(chk.payOrder, 'att', { params: { id: O1 }, body: { method: 'mpesa', phone: '12345' } })).status, 400, 'bad phone refused');
    const p = must(await call(chk.payOrder, 'att', { params: { id: O1 }, body: { method: 'mpesa', phone: '0712 345 678' } }));
    assert.strictEqual(p.status, 'pending'); assert(!p.simulation, 'live mode does not offer the simulator'); P1 = p.payment_id;
    const auth = calls.find((c) => c.url.includes('/oauth/v1/generate')); assert(auth.url.startsWith('https://sandbox.safaricom.co.ke/'));
    assert.strictEqual(auth.opts.headers.Authorization, 'Basic ' + Buffer.from('myKey:mySecret').toString('base64'));
    const b = lastStk();
    assert.strictEqual(b.BusinessShortCode, '174379'); assert.strictEqual(b.Amount, 3000); assert.strictEqual(b.PartyA, '254712345678'); assert.strictEqual(b.PhoneNumber, '254712345678'); assert.strictEqual(b.PartyB, '174379');
    assert.strictEqual(b.TransactionType, 'CustomerPayBillOnline'); assert(/^\d{14}$/.test(b.Timestamp), b.Timestamp);
    assert.strictEqual(b.Password, Buffer.from('174379' + process.env.MPESA_PASSKEY + b.Timestamp).toString('base64'), 'password = base64(shortcode+passkey+timestamp)');
    assert(b.CallBackURL.startsWith('https://abc.ngrok.io/api/payments/stk-callback?token=tok'), b.CallBackURL); assert(b.AccountReference.length <= 12 && b.TransactionDesc.length <= 13);
    const stk = [...calls].reverse().find((c) => c.url.includes('processrequest')); assert.strictEqual(stk.opts.headers.Authorization, 'Bearer TOKEN123');
    const row = one('SELECT * FROM payments WHERE id=?', P1); assert.strictEqual(row.checkout_request_id, 'ws_CO_1'); assert.strictEqual(row.status, 'pending'); assert.strictEqual(row.phone, '254712345678');
    assert.strictEqual(tickets(O1).length, 0, 'no tickets before Safaricom confirms');
  });

  await step('demo simulator is switched OFF in live mode', async () => { assert.strictEqual((await call(chk.simulate, 'att', { params: { id: P1 }, body: { outcome: 'success' } })).status, 403); });

  await step('polling: "still processing" keeps it pending; ResultCode 0 issues the tickets', async () => {
    assert.strictEqual(must(await call(chk.paymentStatus, 'att', { params: { id: P1 } })).status, 'pending');
    sqlite.exec('UPDATE payments SET last_checked_at = NULL'); queryReply = { ResultCode: '0', ResultDesc: 'The service request is processed successfully.' };
    const s = must(await call(chk.paymentStatus, 'att', { params: { id: P1 } })); assert.strictEqual(s.status, 'successful'); assert.strictEqual(s.ticket_ids.length, 1);
    assert.strictEqual(one('SELECT status FROM orders WHERE id=?', O1).status, 'paid'); assert.strictEqual(tickets(O1).length, 1);
    must(await call(chk.paymentStatus, 'att', { params: { id: P1 } })); assert.strictEqual(tickets(O1).length, 1, 'no duplicate tickets');
  });

  await step('customer cancels the prompt (1032) -> payment failed, tickets stay held for a retry', async () => {
    queryReply = { errorCode: '500.001.1001' };
    const o = await newOrder(); const p = must(await call(chk.payOrder, 'att', { params: { id: o }, body: { method: 'mpesa', phone: '0712345678' } }));
    sqlite.exec('UPDATE payments SET last_checked_at = NULL'); queryReply = { ResultCode: '1032', ResultDesc: 'Request cancelled by user' };
    assert.strictEqual(must(await call(chk.paymentStatus, 'att', { params: { id: p.payment_id } })).status, 'failed');
    assert.strictEqual(one('SELECT status FROM orders WHERE id=?', o).status, 'pending'); assert.strictEqual(tickets(o).length, 0);
    assert(one("SELECT * FROM notifications WHERE type='payment_failed'"));
    queryReply = { ResultCode: '0' }; const again = must(await call(chk.payOrder, 'att', { params: { id: o }, body: { method: 'mpesa', phone: '0712345678' } }));
    sqlite.exec('UPDATE payments SET last_checked_at = NULL'); assert.strictEqual(must(await call(chk.paymentStatus, 'att', { params: { id: again.payment_id } })).status, 'successful');
  });

  await step('callback: wrong token ignored; a FAKE "success" body is NOT trusted; real success is verified with Safaricom', async () => {
    queryReply = { errorCode: '500.001.1001' };
    const o = await newOrder(); const p = must(await call(chk.payOrder, 'att', { params: { id: o }, body: { method: 'mpesa', phone: '0712345678' } }));
    const cid = one('SELECT checkout_request_id c FROM payments WHERE id=?', p.payment_id).c;
    const body = { Body: { stkCallback: { CheckoutRequestID: cid, ResultCode: 0, ResultDesc: 'ok', CallbackMetadata: { Item: [{ Name: 'MpesaReceiptNumber', Value: 'QGH7XYZ123' }] } } } };
    await call(chk.mpesaCallback, null, { query: { token: 'WRONG' }, body }); await wait(60);
    assert.strictEqual(one('SELECT status FROM payments WHERE id=?', p.payment_id).status, 'pending'); assert.strictEqual(tickets(o).length, 0);
    queryReply = { ResultCode: '1032', ResultDesc: 'cancelled' };                      // attacker claims success, Safaricom says cancelled
    await call(chk.mpesaCallback, null, { query: { token: 'tok' }, body }); await wait(80);
    assert.strictEqual(one('SELECT status FROM payments WHERE id=?', p.payment_id).status, 'failed'); assert.strictEqual(tickets(o).length, 0, 'forged callback issued nothing');
    const p2 = must(await call(chk.payOrder, 'att', { params: { id: o }, body: { method: 'mpesa', phone: '0712345678' } })); const cid2 = one('SELECT checkout_request_id c FROM payments WHERE id=?', p2.payment_id).c;
    queryReply = { ResultCode: '0' }; body.Body.stkCallback.CheckoutRequestID = cid2;
    await call(chk.mpesaCallback, null, { query: { token: 'tok' }, body }); await wait(80);
    const row = one('SELECT * FROM payments WHERE id=?', p2.payment_id); assert.strictEqual(row.status, 'successful'); assert.strictEqual(row.provider_ref, 'QGH7XYZ123', 'M-Pesa receipt number saved'); assert.strictEqual(tickets(o).length, 1);
    await call(chk.mpesaCallback, null, { query: { token: 'tok' }, body }); await wait(60); assert.strictEqual(tickets(o).length, 1, 'replayed callback changes nothing');
    const resp = await call(chk.mpesaCallback, null, { query: {}, body: {} }); assert.deepStrictEqual(resp.body, { ResultCode: 0, ResultDesc: 'Accepted' }, 'always answers Safaricom');
  });

  await step('background re-check issues tickets when the callback never arrives (and ignores old payments)', async () => {
    queryReply = { errorCode: '500.001.1001' };
    const o = await newOrder(); const p = must(await call(chk.payOrder, 'att', { params: { id: o }, body: { method: 'mpesa', phone: '0712345678' } }));
    queryReply = { ResultCode: '0' }; sqlite.exec('UPDATE payments SET last_checked_at = NULL');
    await chk.recheckPendingMpesa(); assert.strictEqual(one('SELECT status FROM payments WHERE id=?', p.payment_id).status, 'successful'); assert.strictEqual(tickets(o).length, 1);
    queryReply = { errorCode: '500.001.1001' }; const o2 = await newOrder(); const p2 = must(await call(chk.payOrder, 'att', { params: { id: o2 }, body: { method: 'mpesa', phone: '0712345678' } }));
    sqlite.exec(`UPDATE payments SET created_at = datetime('now','-2 hours'), last_checked_at = NULL WHERE id=${p2.payment_id}`); queryReply = { ResultCode: '0' };
    await chk.recheckPendingMpesa(); assert.strictEqual(one('SELECT status FROM payments WHERE id=?', p2.payment_id).status, 'pending', 'payments older than 30 minutes are left alone');
    process.env.PAYMENTS_MODE = 'simulation'; sqlite.exec('UPDATE payments SET created_at = CURRENT_TIMESTAMP'); await chk.recheckPendingMpesa(); assert.strictEqual(one('SELECT status FROM payments WHERE id=?', p2.payment_id).status, 'pending', 'does nothing in demo mode'); process.env.PAYMENTS_MODE = 'live';
  });

  await step('Till number support (Buy Goods) changes TransactionType and PartyB', async () => {
    process.env.MPESA_TRANSACTION_TYPE = 'CustomerBuyGoodsOnline'; process.env.MPESA_PARTYB = '555000'; queryReply = { errorCode: 'x' };
    const o = await newOrder(); must(await call(chk.payOrder, 'att', { params: { id: o }, body: { method: 'mpesa', phone: '+254 712 345 678' } }));
    const b = lastStk(); assert.strictEqual(b.TransactionType, 'CustomerBuyGoodsOnline'); assert.strictEqual(b.PartyB, '555000'); assert.strictEqual(b.BusinessShortCode, '174379'); assert.strictEqual(b.PartyA, '254712345678');
    delete process.env.MPESA_TRANSACTION_TYPE; delete process.env.MPESA_PARTYB;
  });

  await step('admin setup check + "Test M-Pesa connection" (success, rejected keys, offline)', async () => {
    const st = must(await call(adm.paymentSetup, 'admin')); assert(st.live && st.missing.length === 0 && st.callback_https && st.callback_path_ok && st.callback_token_set && st.mpesa_env === 'sandbox');
    assert(!JSON.stringify(st).includes('mySecret') && !JSON.stringify(st).includes('bfb279f9'), 'secrets are never returned');
    assert(/Connected to Daraja \(sandbox\)/.test(must(await call(adm.testMpesa, 'admin')).message));
    failAuth = true; const bad = await call(adm.testMpesa, 'admin'); assert.strictEqual(bad.status, 502); assert(/rejected the Consumer Key/.test(bad.body.message)); failAuth = false;
    const keep = global.fetch; global.fetch = async () => { throw new Error('ENOTFOUND'); }; const off = await call(adm.testMpesa, 'admin'); assert(/Could not reach Safaricom/.test(off.body.message)); global.fetch = keep;
    process.env.MPESA_CALLBACK_URL = 'http://localhost:3000/nothing'; const w = must(await call(adm.paymentSetup, 'admin')); assert(!w.callback_https && !w.callback_path_ok, 'warns about a non-public / wrong callback URL');
    process.env.MPESA_CALLBACK_URL = 'https://abc.ngrok.io/api/payments/mpesa/callback'; assert(must(await call(adm.paymentSetup, 'admin')).callback_path_ok, 'old path still accepted'); delete process.env.MPESA_PASSKEY; assert.deepStrictEqual(must(await call(adm.paymentSetup, 'admin')).missing, ['MPESA_PASSKEY']);
  });

  realLog(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { realLog('HARNESS CRASH', e); process.exit(2); });
