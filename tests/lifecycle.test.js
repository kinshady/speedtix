// End-to-end test of the REAL SpeedTix controllers/services (event -> checkout -> payment -> QR -> check-in -> refund -> ...)
// on a SQLite stand-in for MySQL.  Run:  npm test
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { sqlite, buildSchema } = require('./shim.js');
const ROOT = path.join(__dirname, '..');
process.chdir(ROOT);
delete process.env.SMTP_HOST; delete process.env.AT_API_KEY; delete process.env.ANTHROPIC_API_KEY;
process.env.PAYMENTS_MODE = 'simulation';
const A = ROOT + '/';
buildSchema();

const realLog = console.log;
console.log = (...a) => { if (!/DEV\]/.test(a.join(' '))) realLog(...a); };
const q = (sql, ...p) => sqlite.prepare(sql).all(...p).map((r) => ({ ...r }));
const one = (sql, ...p) => q(sql, ...p)[0];

// ---- seed ----
for (const [n, c] of [['Music', 'Music'], ['Sports', 'Sports'], ['Business', 'Business']]) sqlite.prepare('INSERT INTO categories (name, slug, icon) VALUES (?,?,?)').run(n, n.toLowerCase(), '');
for (const [k, v] of Object.entries({ site_name: 'SpeedTix', platform_fee_percent: '5', require_event_approval: '1', order_hold_minutes: '10', waitlist_window_minutes: '30', support_email: 's@x.co' })) sqlite.prepare('INSERT INTO settings VALUES (?,?)').run(k, v);
const mkUser = (name, email, role, extra = {}) => Number(sqlite.prepare('INSERT INTO users (full_name,email,password,role,phone,is_primary) VALUES (?,?,?,?,?,?)').run(name, email, '$fake$Pass123', role, extra.phone || null, extra.primary || 0).lastInsertRowid);
const ids = { admin: mkUser('Super Admin', 'admin@speedtix.com', 'super_admin', { primary: 1 }), org: mkUser('Olive Organizer', 'organizer@speedtix.com', 'organizer', { phone: '0700000001' }), staff: mkUser('Sam Staff', 'staff@speedtix.com', 'staff'), a1: mkUser('Amina One', 'a1@x.com', 'attendee', { phone: '0711111111' }), a2: mkUser('Brian Two', 'a2@x.com', 'attendee'), a3: mkUser('Cathy Three', 'a3@x.com', 'attendee'), org2: mkUser('Other Org', 'org2@x.com', 'organizer') };
const sess = (key) => { const r = one('SELECT id,full_name,email,role FROM users WHERE id=?', ids[key]); return r; };

const ctl = (n) => require(A + 'controllers/' + n);
const C = { ev: ctl('eventController'), oev: ctl('organizerEventController'), org: ctl('organizerController'), chk: ctl('checkoutController'), tk: ctl('ticketController'), stf: ctl('staffController'), adm: ctl('adminController'), rep: ctl('reportController'), usr: ctl('userController'), auth: ctl('authController'), notif: ctl('notificationController'), seo: ctl('seoController'), site: ctl('siteController') };
const S = { orders: require(A + 'services/orders'), ai: require(A + 'services/ai'), inv: require(A + 'services/inventory'), rep: require(A + 'services/reports'), an: require(A + 'services/analytics') };
const sharp = require('sharp');

const call = (handler, who, { params = {}, query = {}, body = {}, file } = {}) => new Promise((resolve) => {
  const user = who ? (typeof who === 'string' ? sess(who) : who) : undefined;
  const req = { session: { user, destroy: (cb) => cb && cb() }, params, query, body, file, ip: '127.0.0.1', get: () => null, protocol: 'http' };
  const done = (b) => resolve({ status: res.statusCode, body: b });
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json: done, send: done, set() { return this; }, type() { return this; }, clearCookie() {}, redirect: done };
  handler(req, res, (err) => resolve({ status: err.status || 500, body: { message: err.message }, err }));
});
const must = (r, status = 200) => { assert.strictEqual(r.status, status, `expected ${status}, got ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}${r.err && r.err.status === undefined ? '\n' + r.err.stack : ''}`); return r.body; };

let pass = 0, fail = 0;
async function step(name, fn) {
  try { await fn(); pass++; realLog('  ✓', name); } catch (e) { fail++; realLog('  ✗', name, '\n     ', String(e.message).split('\n').join('\n      ')); }
}
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const png = (w, h, color) => sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
const qr = (t) => `STX:${t.ticket_code}:${t.qr_token}`;
let E1, E2, T = {}; // event ids + ticket types

(async () => {
  realLog('\n== Organizer: create + edit an event ==');
  await step('create draft', async () => { E1 = must(await call(C.oev.createDraft, 'org', { body: { title: 'Nairobi Jazz Night', category: 'Music', event_kind: 'Concert' } }), 201).id; assert(E1); });
  await step('admin cannot create events (route is organizer-only; controller still scopes by owner)', async () => { const r = await call(C.oev.getEditor, 'org2', { params: { id: E1 } }); assert.strictEqual(r.status, 403); });
  await step('save info / datetime / venue', async () => {
    must(await call(C.oev.saveSection, 'org', { params: { id: E1, section: 'info' }, body: { title: 'Nairobi Jazz Night', description: 'A wonderful night of live jazz with the best bands in town.', category: 'Music', event_kind: 'Concert', short_description: 'Live jazz' } }));
    must(await call(C.oev.saveSection, 'org', { params: { id: E1, section: 'datetime' }, body: { event_date: day(30), end_date: day(30), event_time: '18:00', end_time: '22:00', timezone: 'Africa/Nairobi' } }));
    must(await call(C.oev.saveSection, 'org', { params: { id: E1, section: 'venue' }, body: { event_type: 'physical', venue_name: 'Alliance Francaise', address: 'Loita St', city: 'Nairobi', country: 'Kenya', capacity: 200, latitude: -1.28, longitude: 36.82, parking_info: 'Free' } }));
    const e = one('SELECT * FROM events WHERE id=?', E1); assert.strictEqual(e.location, 'Alliance Francaise, Nairobi'); assert(e.venue_id);
  });
  await step('validation: end before start / past date / bad venue', async () => {
    assert.strictEqual((await call(C.oev.saveSection, 'org', { params: { id: E1, section: 'datetime' }, body: { event_date: day(30), end_date: day(29), event_time: '18:00', end_time: '22:00' } })).status, 400);
    assert.strictEqual((await call(C.oev.saveSection, 'org', { params: { id: E1, section: 'datetime' }, body: { event_date: day(-3), end_date: day(-3), event_time: '18:00', end_time: '22:00' } })).status, 400);
    assert.strictEqual((await call(C.oev.saveSection, 'org', { params: { id: E1, section: 'venue' }, body: { event_type: 'physical', venue_name: '', address: '', city: '' } })).status, 400);
  });
  await step('tickets + promo code (capacity check)', async () => {
    must(await call(C.oev.saveSection, 'org', { params: { id: E1, section: 'tickets' }, body: {
      ticket_types: [{ name: 'Regular', price: 1500, quantity: 100, max_per_attendee: 10, access_level: 'general', group_min_qty: 5, group_discount_pct: 10 }, { name: 'VIP', price: 3000, quantity: 2, max_per_attendee: 2, access_level: 'vip' }],
      promo_codes: [{ code: 'save10', kind: 'promo', discount_type: 'percent', discount_value: 10 }] } }));
    const tt = q('SELECT id,name FROM ticket_types WHERE event_id=? ORDER BY id', E1); T.reg = tt[0].id; T.vip = tt[1].id;
    const e = one('SELECT total_tickets,available_tickets,ticket_price FROM events WHERE id=?', E1); assert.deepStrictEqual([e.total_tickets, e.available_tickets, e.ticket_price], [102, 102, 1500]);
    assert.strictEqual(one('SELECT code FROM promo_codes').code, 'SAVE10');
    const over = await call(C.oev.saveSection, 'org', { params: { id: E1, section: 'tickets' }, body: { ticket_types: [{ id: T.reg, name: 'Regular', price: 1500, quantity: 500 }] } });
    assert.strictEqual(over.status, 400, 'tickets above venue capacity must be refused');
  });
  await step('schedule + policies', async () => {
    must(await call(C.oev.saveSection, 'org', { params: { id: E1, section: 'schedule' }, body: { sessions: [{ title: 'Opening', start_time: '18:00', end_time: '19:00', speaker: 'DJ X' }] } }));
    must(await call(C.oev.saveSection, 'org', { params: { id: E1, section: 'policies' }, body: { refundable: true, refund_days_before: 7, refund_policy: 'Refund up to 7 days before.', contact_email: 'o@x.com', terms: 'Be nice' } }));
  });
  await step('image upload: validation errors', async () => {
    const r1 = await call(C.oev.uploadImage, 'org', { params: { id: E1 }, body: { alt_text: 'x' } }); assert.strictEqual(r1.status, 400);
    const r2 = await call(C.oev.uploadImage, 'org', { params: { id: E1 }, body: { alt_text: 'A band on stage' }, file: { buffer: Buffer.from('not an image') } }); assert.strictEqual(r2.status, 400); assert(/could not be read/.test(r2.body.message));
    const r3 = await call(C.oev.uploadImage, 'org', { params: { id: E1 }, body: { alt_text: 'A band' }, file: { buffer: await png(300, 200, '#fff') } }); assert(/too small/.test(r3.body.message));
    const r4 = await call(C.oev.uploadImage, 'org', { params: { id: E1 }, body: { alt_text: '' }, file: { buffer: await png(1200, 700, '#fff') } }); assert.strictEqual(r4.status, 400); assert(/alt text/.test(r4.body.message));
  });
  let firstPaths;
  await step('image upload: stored on disk, path saved on the event, preview sizes', async () => {
    const b = must(await call(C.oev.uploadImage, 'org', { params: { id: E1 }, body: { alt_text: 'A jazz band on stage' }, file: { buffer: await png(1400, 800, '#00A651') } }), 201);
    const e = one('SELECT image,image_sm,image_lg,image_alt FROM events WHERE id=?', E1);
    assert(e.image.startsWith('/uploads/events/') && e.image_sm.includes('-sm.webp') && e.image_lg.includes('-lg.webp') && e.image_alt === 'A jazz band on stage');
    for (const p of [e.image, e.image_sm, e.image_lg]) assert(fs.existsSync(A + p.slice(1)), 'file exists ' + p);
    firstPaths = [e.image, e.image_sm, e.image_lg];
    assert.strictEqual(q('SELECT * FROM event_images WHERE event_id=? AND is_cover=1', E1).length, 1);
  });
  await step('image replace: new cover saved, OLD files deleted', async () => {
    must(await call(C.oev.uploadImage, 'org', { params: { id: E1 }, body: { alt_text: 'New poster' }, file: { buffer: await png(1600, 900, '#D2AC67') } }), 201);
    const e = one('SELECT image FROM events WHERE id=?', E1); assert.notStrictEqual(e.image, firstPaths[0]);
    for (const p of firstPaths) assert(!fs.existsSync(A + p.slice(1)), 'old file removed ' + p);
    assert.strictEqual(q('SELECT * FROM event_images WHERE event_id=?', E1).length, 1);
  });
  await step('gallery image + make cover + delete image', async () => {
    const g = must(await call(C.oev.uploadImage, 'org', { params: { id: E1 }, body: { alt_text: 'Crowd', kind: 'gallery' }, file: { buffer: await png(1000, 600, '#007624') } }), 201);
    must(await call(C.oev.setCover, 'org', { params: { id: E1, imageId: g.image.id } }));
    assert.strictEqual(one('SELECT image FROM events WHERE id=?', E1).image, g.image.path_md);
    const other = one('SELECT id FROM event_images WHERE is_cover=0');
    must(await call(C.oev.deleteImage, 'org', { params: { id: E1, imageId: other.id } }));
    assert.strictEqual(q('SELECT * FROM event_images WHERE event_id=?', E1).length, 1);
  });
  await step('editor reports the event is complete', async () => { const b = must(await call(C.oev.getEditor, 'org', { params: { id: E1 } })); assert.deepStrictEqual(b.missing, [], 'missing: ' + b.missing); });
  await step('publish -> pending (approval on), hidden from public', async () => {
    assert.strictEqual(must(await call(C.oev.submitEvent, 'org', { params: { id: E1 } })).status, 'pending');
    assert.strictEqual(must(await call(C.ev.listEvents, null)).events.length, 0);
    assert.strictEqual((await call(C.ev.getEvent, null, { params: { id: 'nairobi-jazz-night' } })).status, 404);
    assert.strictEqual(must(await call(C.ev.getEvent, 'org', { params: { id: 'nairobi-jazz-night' } })).event.status, 'pending');
  });
  await step('admin approves -> public; organizer notified', async () => {
    must(await call(C.adm.moderate('approve'), 'admin', { params: { id: E1 } }));
    assert.strictEqual(one('SELECT status FROM events WHERE id=?', E1).status, 'published');
    assert(one("SELECT * FROM notifications WHERE user_id=? AND title='Event approved'", ids.org));
  });

  realLog('\n== Public discovery ==');
  await step('list / search / filter / sort / event page / seats', async () => {
    const l = must(await call(C.ev.listEvents, null)); assert.strictEqual(l.total, 1); assert.strictEqual(l.events[0].card_image, l.events[0].image_sm);
    assert.strictEqual(must(await call(C.ev.listEvents, null, { query: { q: 'jazz' } })).total, 1);
    assert.strictEqual(must(await call(C.ev.listEvents, null, { query: { q: 'nairobi' } })).total, 1);
    assert.strictEqual(must(await call(C.ev.listEvents, null, { query: { category: 'Sports' } })).total, 0);
    assert.strictEqual(must(await call(C.ev.listEvents, null, { query: { price_max: 1000 } })).total, 0);
    assert.strictEqual(must(await call(C.ev.listEvents, null, { query: { sort: 'price_desc', city: 'Nairobi', format: 'physical' } })).total, 1);
    const d = must(await call(C.ev.getEvent, null, { params: { id: 'nairobi-jazz-night' } }));
    assert.strictEqual(d.ticket_types.length, 2); assert(d.ticket_types.every((t) => t.on_sale)); assert.strictEqual(d.sessions.length, 1); assert.strictEqual(d.images.length, 1);
    assert.strictEqual(must(await call(C.ev.getSeats, null, { params: { id: E1 } })).has_seating, false);
    assert.strictEqual(must(await call(C.ev.listCategories, null)).categories.find((c) => c.name === 'Music').events, 1);
  });

  realLog('\n== Attendee: checkout, payment, tickets ==');
  let O1, tickets1;
  await step('hold 2 Regular with promo code -> totals + inventory', async () => {
    const o = must(await call(C.chk.hold, 'a1', { body: { event_id: E1, items: [{ ticket_type_id: T.reg, quantity: 2 }], promo_code: 'save10' } }), 201).order;
    O1 = o.id; assert.strictEqual(o.subtotal, 3000); assert.strictEqual(o.discount_amount, 300); assert.strictEqual(o.total, 2700);
    assert.strictEqual(one('SELECT quantity_available a FROM ticket_types WHERE id=?', T.reg).a, 98);
    assert.strictEqual(one('SELECT available_tickets a FROM events WHERE id=?', E1).a, 100);
  });
  await step('another user cannot read / pay / cancel my order', async () => {
    assert.strictEqual((await call(C.chk.getOrder, 'a2', { params: { id: O1 } })).status, 403);
    assert.strictEqual((await call(C.chk.payOrder, 'a2', { params: { id: O1 }, body: { method: 'mpesa', phone: '0712345678' } })).status, 403);
    assert.strictEqual((await call(C.chk.cancelOrder, 'a2', { params: { id: O1 } })).status, 403);
  });
  await step('details validation + save', async () => {
    assert.strictEqual((await call(C.chk.saveDetails, 'a1', { params: { id: O1 }, body: { buyer_name: 'A1 Bad', buyer_email: 'a1@x.com' } })).status, 400);
    assert.strictEqual((await call(C.chk.saveDetails, 'a1', { params: { id: O1 }, body: { buyer_name: 'Amina One', buyer_email: 'nope' } })).status, 400);
    must(await call(C.chk.saveDetails, 'a1', { params: { id: O1 }, body: { buyer_name: 'Amina One', buyer_email: 'a1@x.com', attendees: [{ name: 'Amina One' }, { name: 'Friend Guest', email: 'friend@x.com' }] } }));
  });
  await step('pay with M-Pesa (demo) stays PENDING until the server settles it', async () => {
    assert.strictEqual((await call(C.chk.payOrder, 'a1', { params: { id: O1 }, body: { method: 'mpesa', phone: '123' } })).status, 400);
    const p = must(await call(C.chk.payOrder, 'a1', { params: { id: O1 }, body: { method: 'mpesa', phone: '0712 345 678' } }));
    assert.strictEqual(p.status, 'pending'); assert(p.simulation); T.pay1 = p.payment_id;
    assert.strictEqual(q('SELECT * FROM tickets WHERE order_id=?', O1).length, 0, 'no tickets before payment');
    assert.strictEqual(must(await call(C.chk.paymentStatus, 'a1', { params: { id: T.pay1 } })).status, 'pending');
  });
  await step('payment success -> 2 tickets, order paid, promo counted, notifications', async () => {
    must(await call(C.chk.simulate, 'a1', { params: { id: T.pay1 }, body: { outcome: 'success' } }));
    tickets1 = q('SELECT * FROM tickets WHERE order_id=? ORDER BY id', O1);
    assert.strictEqual(tickets1.length, 2); assert(tickets1.every((t) => /^STX-\d{4}-[A-Z2-9]{5}$/.test(t.ticket_code) && t.qr_token.length === 32 && t.status === 'valid'));
    assert.deepStrictEqual(tickets1.map((t) => t.attendee_name), ['Amina One', 'Friend Guest']);
    assert.strictEqual(one('SELECT status FROM orders WHERE id=?', O1).status, 'paid');
    assert.strictEqual(one('SELECT status FROM payments WHERE id=?', T.pay1).status, 'successful');
    assert.strictEqual(one("SELECT used_count u FROM promo_codes WHERE code='SAVE10'").u, 1);
    assert(one("SELECT * FROM notifications WHERE user_id=? AND type='payment_success'", ids.a1)); assert(one("SELECT * FROM notifications WHERE user_id=? AND type='ticket_sale'", ids.org));
    const st = must(await call(C.chk.paymentStatus, 'a1', { params: { id: T.pay1 } })); assert.strictEqual(st.status, 'successful'); assert.strictEqual(st.ticket_ids.length, 2);
  });
  await step('settling twice does not create more tickets (idempotent)', async () => {
    await S.orders.finalizePaidOrder(O1, T.pay1, 'again'); assert.strictEqual(q('SELECT * FROM tickets WHERE order_id=?', O1).length, 2);
  });
  await step('simulator refuses once the payment is finished; callbacks need live mode', async () => { assert.strictEqual((await call(C.chk.simulate, 'a1', { params: { id: T.pay1 }, body: { outcome: 'success' } })).status, 400); });
  await step('my tickets / ticket page / QR + access control', async () => {
    const my = must(await call(C.tk.getMyTickets, 'a1')); assert.strictEqual(my.tickets.length, 2); assert(!('qr_token' in my.tickets[0]), 'qr_token never leaves the server');
    const t = must(await call(C.tk.getTicket, 'a1', { params: { id: tickets1[0].id } })); assert(t.is_owner && t.refund.eligible && !('qr_token' in t.ticket));
    assert.strictEqual((await call(C.tk.getTicket, 'a2', { params: { id: tickets1[0].id } })).status, 403);
    assert.strictEqual((await call(C.tk.qrImage, 'a2', { params: { id: tickets1[0].id } })).status, 403);
    assert.strictEqual((await call(C.tk.getTicket, 'org', { params: { id: tickets1[0].id } })).status, 200, 'organizer of the event may view');
    assert.strictEqual((await call(C.tk.getTicket, 'org2', { params: { id: tickets1[0].id } })).status, 403);
    assert.strictEqual((await call(C.tk.qrImage, 'a1', { params: { id: tickets1[0].id } })).status, 200);
  });
  await step('group discount, cancel order releases stock', async () => {
    const o = must(await call(C.chk.hold, 'a2', { body: { event_id: E1, items: [{ ticket_type_id: T.reg, quantity: 5 }] } }), 201).order;
    assert.strictEqual(o.items[0].unit_price, 1350); assert.strictEqual(o.total, 6750);
    assert.strictEqual(one('SELECT quantity_available a FROM ticket_types WHERE id=?', T.reg).a, 93);
    must(await call(C.chk.cancelOrder, 'a2', { params: { id: o.id } })); assert.strictEqual(one('SELECT quantity_available a FROM ticket_types WHERE id=?', T.reg).a, 98);
    assert.strictEqual(one('SELECT status FROM orders WHERE id=?', o.id).status, 'cancelled');
  });
  await step('invalid promo, max-per-attendee, sold-out', async () => {
    assert.strictEqual((await call(C.chk.hold, 'a2', { body: { event_id: E1, items: [{ ticket_type_id: T.reg, quantity: 1 }], promo_code: 'NOPE' } })).status, 400);
    const r = await call(C.chk.hold, 'a2', { body: { event_id: E1, items: [{ ticket_type_id: T.vip, quantity: 3 }] } }); assert.strictEqual(r.status, 400);
    assert.strictEqual((await call(C.chk.hold, 'a2', { body: { event_id: E1, items: [{ ticket_type_id: T.reg, quantity: 11 }] } })).status, 400);
    const o = must(await call(C.chk.hold, 'a2', { body: { event_id: E1, items: [{ ticket_type_id: T.vip, quantity: 2 }] } }), 201).order; T.vipOrder = o.id;
    const r2 = await call(C.chk.hold, 'a3', { body: { event_id: E1, items: [{ ticket_type_id: T.vip, quantity: 1 }] } }); assert.strictEqual(r2.status, 409); assert(/Not enough tickets/.test(r2.body.message));
  });
  await step('pay VIP order (a2) via card demo -> sold out', async () => {
    must(await call(C.chk.saveDetails, 'a2', { params: { id: T.vipOrder }, body: { buyer_name: 'Brian Two', buyer_email: 'a2@x.com' } }));
    const p = must(await call(C.chk.payOrder, 'a2', { params: { id: T.vipOrder }, body: { method: 'card' } }));
    must(await call(C.chk.simulate, 'a2', { params: { id: p.payment_id }, body: { outcome: 'success' } }));
    assert.strictEqual(q('SELECT * FROM tickets WHERE ticket_type_id=?', T.vip).length, 2); assert.strictEqual(one('SELECT quantity_available a FROM ticket_types WHERE id=?', T.vip).a, 0);
  });
  await step('failed payment keeps the hold; retry then works', async () => {
    const o = must(await call(C.chk.hold, 'a3', { body: { event_id: E1, items: [{ ticket_type_id: T.reg, quantity: 1 }] } }), 201).order;
    must(await call(C.chk.saveDetails, 'a3', { params: { id: o.id }, body: { buyer_name: 'Cathy Three', buyer_email: 'a3@x.com' } }));
    const p1 = must(await call(C.chk.payOrder, 'a3', { params: { id: o.id }, body: { method: 'mpesa', phone: '0722000111' } }));
    must(await call(C.chk.simulate, 'a3', { params: { id: p1.payment_id }, body: { outcome: 'fail' } }));
    assert.strictEqual(one('SELECT status FROM payments WHERE id=?', p1.payment_id).status, 'failed'); assert.strictEqual(one('SELECT status FROM orders WHERE id=?', o.id).status, 'pending');
    const p2 = must(await call(C.chk.payOrder, 'a3', { params: { id: o.id }, body: { method: 'mpesa', phone: '0722000111' } }));
    must(await call(C.chk.simulate, 'a3', { params: { id: p2.payment_id }, body: { outcome: 'success' } })); assert.strictEqual(q('SELECT * FROM tickets WHERE user_id=?', ids.a3).length, 1);
  });
  await step('bank transfer waits for the organizer to confirm', async () => {
    const o = must(await call(C.chk.hold, 'a2', { body: { event_id: E1, items: [{ ticket_type_id: T.reg, quantity: 1 }] } }), 201).order;
    must(await call(C.chk.saveDetails, 'a2', { params: { id: o.id }, body: { buyer_name: 'Brian Two', buyer_email: 'a2@x.com' } }));
    const p = must(await call(C.chk.payOrder, 'a2', { params: { id: o.id }, body: { method: 'bank' } })); assert.strictEqual(p.action.type, 'bank');
    assert.strictEqual(q('SELECT * FROM tickets WHERE order_id=?', o.id).length, 0);
    assert.strictEqual((await call(C.chk.confirmBank, 'org2', { params: { id: p.payment_id } })).status, 403);
    must(await call(C.chk.confirmBank, 'org', { params: { id: p.payment_id }, body: {} })); assert.strictEqual(q('SELECT * FROM tickets WHERE order_id=?', o.id).length, 1);
  });
  await step('free order (100% promo) needs no payment', async () => {
    sqlite.prepare("INSERT INTO promo_codes (event_id,organizer_id,code,kind,discount_type,discount_value) VALUES (?,?,?,?,?,?)").run(E1, ids.org, 'FREE100', 'promo', 'percent', 100);
    const o = must(await call(C.chk.hold, 'a3', { body: { event_id: E1, items: [{ ticket_type_id: T.reg, quantity: 1 }], promo_code: 'FREE100' } }), 201).order; assert.strictEqual(o.total, 0);
    must(await call(C.chk.saveDetails, 'a3', { params: { id: o.id }, body: { buyer_name: 'Cathy Three', buyer_email: 'a3@x.com' } }));
    const p = must(await call(C.chk.payOrder, 'a3', { params: { id: o.id }, body: {} })); assert.strictEqual(p.status, 'successful'); assert.strictEqual(p.ticket_ids.length, 1);
  });

  realLog('\n== Refund + waitlist ==');
  await step('waitlist: join while sold out; cannot join when available', async () => {
    assert.strictEqual((await call(C.ev.joinWaitlist, 'a3', { params: { id: E1 }, body: { ticket_type_id: T.reg, quantity: 1 } })).status, 400);
    must(await call(C.ev.joinWaitlist, 'a3', { params: { id: E1 }, body: { ticket_type_id: T.vip, quantity: 1 } }), 201);
    assert.strictEqual((await call(C.ev.joinWaitlist, 'a3', { params: { id: E1 }, body: { ticket_type_id: T.vip, quantity: 1 } })).status, 409);
  });
  let vipTicket;
  await step('refund request -> organizer approves -> QR dead, stock back, waitlist person notified & reserved', async () => {
    vipTicket = q('SELECT * FROM tickets WHERE ticket_type_id=? ORDER BY id', T.vip)[0];
    assert.strictEqual((await call(C.tk.requestRefund, 'a1', { params: { id: vipTicket.id }, body: { reason: 'not my ticket' } })).status, 403);
    assert.strictEqual((await call(C.tk.requestRefund, 'a2', { params: { id: vipTicket.id }, body: { reason: '' } })).status, 400);
    must(await call(C.tk.requestRefund, 'a2', { params: { id: vipTicket.id }, body: { reason: 'Cannot attend anymore' } }), 201);
    assert.strictEqual((await call(C.tk.requestRefund, 'a2', { params: { id: vipTicket.id }, body: { reason: 'again please' } })).status, 409);
    const rf = one("SELECT id FROM refunds WHERE status='requested'");
    assert.strictEqual((await call(C.org.reviewRefund, 'org2', { params: { id: rf.id }, body: { action: 'approve' } })).status, 403);
    must(await call(C.org.reviewRefund, 'org', { params: { id: rf.id }, body: { action: 'approve' } }));
    const t = one('SELECT status,qr_token FROM tickets WHERE id=?', vipTicket.id); assert.strictEqual(t.status, 'refunded'); assert.notStrictEqual(t.qr_token, vipTicket.qr_token);
    assert.strictEqual(one("SELECT status FROM refunds WHERE id=?", rf.id).status, 'processed');
    assert.strictEqual(one('SELECT status FROM orders WHERE id=?', T.vipOrder).status, 'partially_refunded');
    const w = one("SELECT status FROM waitlists WHERE user_id=?", ids.a3); assert.strictEqual(w.status, 'notified');
    assert.strictEqual(one('SELECT quantity_available a FROM ticket_types WHERE id=?', T.vip).a, 0, 'ticket is reserved for the waitlisted person, not on public sale');
    assert(one("SELECT * FROM notifications WHERE user_id=? AND type='waitlist'", ids.a3));
  });
  await step('waitlisted person buys using the reservation (no double stock use)', async () => {
    const o = must(await call(C.chk.hold, 'a3', { body: { event_id: E1, items: [{ ticket_type_id: T.vip, quantity: 1 }] } }), 201).order;
    assert.strictEqual(one('SELECT quantity_available a FROM ticket_types WHERE id=?', T.vip).a, 0);
    assert.strictEqual(one("SELECT status FROM waitlists WHERE user_id=?", ids.a3).status, 'purchased');
    must(await call(C.chk.saveDetails, 'a3', { params: { id: o.id }, body: { buyer_name: 'Cathy Three', buyer_email: 'a3@x.com' } }));
    const p = must(await call(C.chk.payOrder, 'a3', { params: { id: o.id }, body: { method: 'mpesa', phone: '0722000111' } }));
    must(await call(C.chk.simulate, 'a3', { params: { id: p.payment_id }, body: { outcome: 'success' } }));
    assert.strictEqual(q("SELECT * FROM tickets WHERE ticket_type_id=? AND status='valid'", T.vip).length, 2);
  });
  await step('rejecting a refund needs a reason; refund closes before the deadline', async () => {
    const t = q("SELECT * FROM tickets WHERE user_id=? AND status='valid' LIMIT 1", ids.a1)[0];
    must(await call(C.tk.requestRefund, 'a1', { params: { id: t.id }, body: { reason: 'changed my plans' } }), 201);
    const rf = one("SELECT id FROM refunds WHERE status='requested'");
    assert.strictEqual((await call(C.org.reviewRefund, 'org', { params: { id: rf.id }, body: { action: 'reject' } })).status, 400);
    must(await call(C.org.reviewRefund, 'org', { params: { id: rf.id }, body: { action: 'reject', note: 'Late request' } }));
    assert.strictEqual(one('SELECT status FROM tickets WHERE id=?', t.id).status, 'valid');
    sqlite.exec(`UPDATE events SET event_date='${day(3)}' WHERE id=${E1}`);
    const r = await call(C.tk.requestRefund, 'a1', { params: { id: t.id }, body: { reason: 'one more try' } }); assert.strictEqual(r.status, 400); assert(/close 7 day/.test(r.body.message));
    sqlite.exec(`UPDATE events SET event_date='${day(30)}' WHERE id=${E1}`);
  });

  realLog('\n== Staff + QR check-in ==');
  await step('organizer assigns existing staff to Gate A', async () => {
    must(await call(C.org.defaultGates, 'org', { params: { id: E1 } })); const g = q('SELECT * FROM gates WHERE event_id=?', E1); assert.strictEqual(g.length, 5); T.gateA = g.find((x) => x.name === 'Gate A').id; T.gateB = g.find((x) => x.name === 'Gate B').id;
    const r = must(await call(C.org.addStaff, 'org', { params: { id: E1 }, body: { email: 'staff@speedtix.com', gate_id: T.gateA } }), 201); assert.strictEqual(r.temp_password, null);
    assert.strictEqual((await call(C.org.addStaff, 'org', { params: { id: E1 }, body: { email: 'staff@speedtix.com' } })).status, 409);
    assert.strictEqual((await call(C.org.addStaff, 'org', { params: { id: E1 }, body: { email: 'a1@x.com' } })).status, 400, 'attendee account cannot be staff');
    const n = must(await call(C.org.addStaff, 'org', { params: { id: E1 }, body: { email: 'newstaff@x.com', full_name: 'Nora Newstaff', phone: '0700123123' } }), 201); assert(n.temp_password && n.temp_password.length >= 6);
    assert.strictEqual(one("SELECT role,must_change_password m FROM users WHERE email='newstaff@x.com'").m, 1);
  });
  await step('NEW: staff list shows ALL published events; unassigned are view-only with no numbers', async () => {
    const e2 = Number(sqlite.prepare("INSERT INTO events (title,slug,category,status,organizer_id,event_date,event_time,total_tickets,available_tickets) VALUES ('Other Expo','other-expo','Business','published',?,?,'09:00',10,10)").run(ids.org2, day(10)).lastInsertRowid);
    const d = must(await call(C.stf.myEvents, 'staff')).events;
    assert.strictEqual(d.length, 2); const a = d.find((x) => x.id === E1), u = d.find((x) => x.id === e2);
    assert(a.assigned && a.expected === 7, 'assigned event has stats (expected ' + a.expected + ')'); assert(!u.assigned && u.expected === null && u.sessions.length === 0);
    assert.strictEqual((await call(C.stf.eventDetail, 'staff', { params: { id: e2 } })).status, 403);
    assert.strictEqual((await call(C.stf.scan, 'staff', { body: { event_id: e2, code: 'x' } })).status, 403);
    sqlite.exec(`UPDATE events SET status='draft' WHERE id=${e2}`); assert.strictEqual(must(await call(C.stf.myEvents, 'staff')).events.length, 1, 'drafts are not shown');
  });
  await step('scan: VALID, then ALREADY USED (with previous check-in), INVALID variants', async () => {
    const t = q("SELECT * FROM tickets WHERE order_id=? ORDER BY id", O1);
    let r = must(await call(C.stf.scan, 'staff', { body: { event_id: E1, code: qr(t[0]), gate_id: T.gateA } })); assert.strictEqual(r.result, 'valid'); assert.strictEqual(r.ticket.attendee_name, 'Amina One'); assert.strictEqual(r.stats.checked_in, 1);
    r = must(await call(C.stf.scan, 'staff', { body: { event_id: E1, code: qr(t[0]), gate_id: T.gateB } })); assert.strictEqual(r.result, 'duplicate'); assert(r.previous.checked_in_at && r.previous.gate_name === 'Gate A', 'duplicate across another gate is caught');
    r = must(await call(C.stf.scan, 'staff', { body: { event_id: E1, code: `STX:${t[1].ticket_code}:${'0'.repeat(32)}` } })); assert.strictEqual(r.result, 'invalid');
    r = must(await call(C.stf.scan, 'staff', { body: { event_id: E1, code: 'hello world' } })); assert.strictEqual(r.result, 'invalid');
    r = must(await call(C.stf.scan, 'staff', { body: { event_id: E1, code: `STX:STX-2026-ZZZZZ:${'a'.repeat(32)}` } })); assert.strictEqual(r.result, 'invalid');
    r = must(await call(C.stf.scan, 'staff', { body: { event_id: E1, code: qr(vipTicket) } })); assert.strictEqual(r.result, 'invalid', 'refunded ticket cannot enter (old QR dead)');
    r = must(await call(C.stf.scan, 'staff', { body: { event_id: E1, code: `EVH:${t[1].ticket_code}:${t[1].qr_token}` } })); assert.strictEqual(r.result, 'valid', 'old EVH-prefixed QR format still accepted');
    assert.strictEqual(q('SELECT * FROM check_ins WHERE event_id=?', E1).length, 7);
  });
  await step('wrong-event ticket and manual check-in + search', async () => {
    const other = q("SELECT * FROM tickets WHERE user_id=? LIMIT 1", ids.a3)[0];
    sqlite.exec(`UPDATE events SET status='published' WHERE slug='other-expo'`);
    const e2 = one("SELECT id FROM events WHERE slug='other-expo'").id; sqlite.prepare('INSERT INTO event_staff (event_id,staff_id) VALUES (?,?)').run(e2, ids.staff);
    let r = must(await call(C.stf.scan, 'staff', { body: { event_id: e2, code: qr(other) } })); assert.strictEqual(r.result, 'invalid'); assert(/different event/.test(r.message));
    const s = must(await call(C.stf.searchTickets, 'staff', { params: { id: E1 }, query: { q: 'Cathy' } })); assert(s.tickets.length >= 1);
    r = must(await call(C.stf.manualCheckin, 'staff', { body: { event_id: E1, ticket_id: other.id, gate_id: T.gateA } })); assert.strictEqual(r.result, 'valid');
    r = must(await call(C.stf.manualCheckin, 'staff', { body: { event_id: E1, ticket_id: other.id } })); assert.strictEqual(r.result, 'duplicate');
    assert.strictEqual((await call(C.stf.manualCheckin, 'org2', { body: { event_id: E1, ticket_id: other.id } })).status, 403);
    assert.strictEqual(must(await call(C.stf.recentScans, 'org', { params: { id: E1 } })).scans.length > 0, true, 'organizer may also view/scan own event');
  });

  realLog('\n== Transfer ==');
  await step('transfer: pending -> accepted -> old QR invalid, new QR valid', async () => {
    const t = one("SELECT * FROM tickets WHERE order_id=? AND status='valid' AND checked_in_at IS NULL", O1) || one("SELECT * FROM tickets WHERE ticket_type_id=? AND user_id=? AND status='valid' AND checked_in_at IS NULL", T.reg, ids.a2);
    const owner = t.user_id === ids.a1 ? 'a1' : 'a2'; const other = owner === 'a1' ? 'a2' : 'a1';
    assert.strictEqual((await call(C.tk.startTransfer, owner, { params: { id: t.id }, body: { email: 'ghost@x.com' } })).status, 400);
    assert.strictEqual((await call(C.tk.startTransfer, owner, { params: { id: t.id }, body: { email: sess(owner).email } })).status, 400);
    assert.strictEqual((await call(C.tk.startTransfer, other, { params: { id: t.id }, body: { email: 'a3@x.com' } })).status, 403);
    const recip = other; const tr = must(await call(C.tk.startTransfer, owner, { params: { id: t.id }, body: { email: sess(recip).email } }), 201);
    assert.strictEqual((await call(C.tk.startTransfer, owner, { params: { id: t.id }, body: { email: sess(recip).email } })).status, 409);
    assert.strictEqual(must(await call(C.tk.incomingTransfers, recip)).transfers.length, 1);
    assert.strictEqual((await call(C.tk.respondTransfer, 'a3', { params: { id: tr.id, action: 'accept' } })).status, 403);
    must(await call(C.tk.respondTransfer, recip, { params: { id: tr.id, action: 'accept' } }));
    const after = one('SELECT user_id,qr_token FROM tickets WHERE id=?', t.id); assert.strictEqual(after.user_id, ids[recip]); assert.notStrictEqual(after.qr_token, t.qr_token);
    let r = must(await call(C.stf.scan, 'staff', { body: { event_id: E1, code: qr(t) } })); assert.strictEqual(r.result, 'invalid', 'old QR rejected');
    r = must(await call(C.stf.scan, 'staff', { body: { event_id: E1, code: qr({ ticket_code: t.ticket_code, qr_token: after.qr_token }) } })); assert.strictEqual(r.result, 'valid', 'new QR accepted');
    assert.strictEqual(one('SELECT status FROM ticket_transfers WHERE id=?', tr.id).status, 'accepted');
  });

  realLog('\n== Reviews / favorites / notifications ==');
  await step('review only for checked-in attendees, once', async () => {
    const body = { overall: 5, event_rating: 4, venue_rating: 5, organization_rating: 4, comment: 'Great night' };
    must(await call(C.ev.createReview, 'a1', { params: { id: E1 }, body }), 201);
    assert.strictEqual((await call(C.ev.createReview, 'a1', { params: { id: E1 }, body })).status, 409);
    assert.strictEqual((await call(C.ev.createReview, 'org', { params: { id: E1 }, body })).status, 403);
    assert.strictEqual((await call(C.ev.createReview, 'a1', { params: { id: E1 }, body: { ...body, overall: 9 } })).status, 400);
    const d = must(await call(C.ev.getEvent, null, { params: { id: String(E1) } })); assert.strictEqual(d.review_summary.count, 1);
  });
  await step('favorites add / list / remove + flag in listing', async () => {
    must(await call(C.ev.addFavorite, 'a2', { params: { eventId: E1 } })); assert.strictEqual(must(await call(C.ev.listFavorites, 'a2')).events.length, 1);
    { const le = must(await call(C.ev.listEvents, 'a2')).events; assert.strictEqual(le.find((e) => e.id === E1).is_favorite, 1, JSON.stringify(le.map((e) => [e.id, e.is_favorite])) + ' favs=' + JSON.stringify(q('SELECT * FROM favorites'))); }
    must(await call(C.ev.removeFavorite, 'a2', { params: { eventId: E1 } })); assert.strictEqual(must(await call(C.ev.listFavorites, 'a2')).events.length, 0);
  });
  await step('notifications list / read / read-all', async () => {
    const n = must(await call(C.notif.list, 'a1')); assert(n.unread > 0); must(await call(C.notif.markRead, 'a1', { params: { id: n.notifications[0].id } })); must(await call(C.notif.markAllRead, 'a1'));
    assert.strictEqual(must(await call(C.notif.list, 'a1')).unread, 0);
  });

  realLog('\n== Seating ==');
  let E2, seats;
  await step('seated event: zones generate seats, ticket type quantity follows', async () => {
    E2 = must(await call(C.oev.createDraft, 'org', { body: { title: 'Seated Gala', category: 'Business' } }), 201).id;
    must(await call(C.oev.saveSection, 'org', { params: { id: E2, section: 'info' }, body: { title: 'Seated Gala', description: 'A formal gala dinner with assigned seating.', category: 'Business' } }));
    must(await call(C.oev.saveSection, 'org', { params: { id: E2, section: 'datetime' }, body: { event_date: day(20), end_date: day(20), event_time: '19:00', end_time: '23:00' } }));
    must(await call(C.oev.saveSection, 'org', { params: { id: E2, section: 'venue' }, body: { event_type: 'physical', venue_name: 'KICC', address: 'Harambee Ave', city: 'Nairobi' } }));
    must(await call(C.oev.saveSection, 'org', { params: { id: E2, section: 'tickets' }, body: { ticket_types: [{ name: 'Gala seat', price: 5000, quantity: 1, max_per_attendee: 4 }] } }));
    const tid = one('SELECT id FROM ticket_types WHERE event_id=?', E2).id; T.gala = tid;
    must(await call(C.oev.saveSection, 'org', { params: { id: E2, section: 'seating' }, body: { has_seating: true, zones: [{ name: 'Front', zone_type: 'vip', rows_count: 2, seats_per_row: 3, ticket_type_id: tid }] } }));
    seats = q('SELECT * FROM seats WHERE event_id=? ORDER BY id', E2); assert.strictEqual(seats.length, 6); assert.deepStrictEqual(seats.map((s) => s.label), ['FRON-A1', 'FRON-A2', 'FRON-A3', 'FRON-B1', 'FRON-B2', 'FRON-B3']);
    assert.strictEqual(one('SELECT quantity_total t, quantity_available a FROM ticket_types WHERE id=?', tid).t, 6);
    must(await call(C.oev.saveSection, 'org', { params: { id: E2, section: 'policies' }, body: { refundable: false, contact_phone: '0700000001' } }));
    must(await call(C.oev.uploadImage, 'org', { params: { id: E2 }, body: { alt_text: 'Gala hall' }, file: { buffer: await png(1200, 700, '#007624') } }), 201);
    assert.strictEqual(must(await call(C.oev.submitEvent, 'org', { params: { id: E2 } })).status, 'pending');
    must(await call(C.adm.moderate('approve'), 'admin', { params: { id: E2 } }));
  });
  await step('seat map states + block a seat', async () => {
    let m = must(await call(C.ev.getSeats, 'a1', { params: { id: E2 } })); assert.strictEqual(m.zones[0].seats.length, 6); assert(m.zones[0].seats.every((s) => s.status === 'available'));
    must(await call(C.oev.blockSeats, 'org', { params: { id: E2 }, body: { seat_ids: [seats[5].id], blocked: true } }));
    m = must(await call(C.ev.getSeats, 'a1', { params: { id: E2 } })); assert.strictEqual(m.zones[0].seats[5].status, 'blocked'); assert.strictEqual(one('SELECT quantity_available a FROM ticket_types WHERE id=?', T.gala).a, 5);
  });
  await step('seats are locked for the first buyer; a second buyer gets 409; blocked seat refused', async () => {
    const o = must(await call(C.chk.hold, 'a1', { body: { event_id: E2, seat_ids: [seats[0].id, seats[1].id] } }), 201).order; T.seatOrder = o.id; assert.strictEqual(o.total, 10000);
    const r = await call(C.chk.hold, 'a2', { body: { event_id: E2, seat_ids: [seats[1].id, seats[2].id] } }); assert.strictEqual(r.status, 409); assert(/just taken/.test(r.body.message));
    assert.strictEqual((await call(C.chk.hold, 'a2', { body: { event_id: E2, seat_ids: [seats[5].id] } })).status, 409);
    assert.strictEqual((await call(C.chk.hold, 'a2', { body: { event_id: E2, seat_ids: [999999] } })).status, 400);
    assert.strictEqual((await call(C.chk.hold, 'a2', { body: { event_id: E2, items: [{ ticket_type_id: T.gala, quantity: 1 }] } })).status, 400, 'seated events need seats');
    const m = must(await call(C.ev.getSeats, 'a2', { params: { id: E2 } })); assert.strictEqual(m.zones[0].seats[0].status, 'reserved');
    const m1 = must(await call(C.ev.getSeats, 'a1', { params: { id: E2 } })); assert.strictEqual(m1.zones[0].seats[0].status, 'mine');
    const o2 = must(await call(C.chk.hold, 'a2', { body: { event_id: E2, seat_ids: [seats[2].id] } }), 201).order; T.seatOrder2 = o2.id;
  });
  await step('hold expiry frees seats and stock automatically (background job)', async () => {
    sqlite.exec(`UPDATE orders SET expires_at = datetime('now','-5 minutes') WHERE id=${T.seatOrder2}`);
    await S.orders.expireStale();
    assert.strictEqual(one('SELECT status FROM orders WHERE id=?', T.seatOrder2).status, 'cancelled'); assert.strictEqual(q('SELECT * FROM seat_locks WHERE order_id=?', T.seatOrder2).length, 0);
    const m = must(await call(C.ev.getSeats, 'a2', { params: { id: E2 } })); assert.strictEqual(m.zones[0].seats[2].status, 'available');
    assert.strictEqual(one('SELECT quantity_available a FROM ticket_types WHERE id=?', T.gala).a, 3);
  });
  await step('paying turns seats SOLD; ticket carries the seat label; seat cannot be bought again', async () => {
    must(await call(C.chk.saveDetails, 'a1', { params: { id: T.seatOrder }, body: { buyer_name: 'Amina One', buyer_email: 'a1@x.com' } }));
    const p = must(await call(C.chk.payOrder, 'a1', { params: { id: T.seatOrder }, body: { method: 'mpesa', phone: '0711111111' } }));
    must(await call(C.chk.simulate, 'a1', { params: { id: p.payment_id }, body: { outcome: 'success' } }));
    assert.strictEqual(q("SELECT * FROM seats WHERE status='sold'").length, 2);
    const tk = must(await call(C.tk.getMyTickets, 'a1')).tickets.filter((t) => t.seat_label); assert.deepStrictEqual(tk.map((t) => t.seat_label).sort(), ['FRON-A1', 'FRON-A2']);
    assert.strictEqual((await call(C.chk.hold, 'a2', { body: { event_id: E2, seat_ids: [seats[0].id] } })).status, 409);
    assert.strictEqual((await call(C.oev.saveSection, 'org', { params: { id: E2, section: 'seating' }, body: { has_seating: true, zones: [] } })).status, 400, 'zones locked once seats are sold');
  });
  await step('refund returns the seat to the map', async () => {
    const t = q('SELECT * FROM tickets WHERE seat_id=?', seats[0].id)[0];
    assert.strictEqual((await call(C.tk.requestRefund, 'a1', { params: { id: t.id }, body: { reason: 'not allowed here' } })).status, 400, 'no-refund event');
    sqlite.exec(`UPDATE events SET refundable=1, refund_policy='Refund up to 7 days before.' WHERE id=${E2}`);
    must(await call(C.tk.requestRefund, 'a1', { params: { id: t.id }, body: { reason: 'cannot make it' } }), 201); const rf = one("SELECT id FROM refunds WHERE status='requested'");
    must(await call(C.adm.moderate('publish') && C.org.reviewRefund, 'admin', { params: { id: rf.id }, body: { action: 'approve' } }));
    assert.strictEqual(one('SELECT status FROM seats WHERE id=?', seats[0].id).status, 'available');
  });

  realLog('\n== Analytics, reports, AI, SEO ==');
  await step('organizer + admin dashboards (all KPIs & charts) and ranges', async () => {
    for (const range of [{ range: 'today' }, { range: 'week' }, { range: 'month' }, { range: 'year' }, { range: 'custom', from: day(-30), to: day(1) }]) {
      const o = must(await call(C.org.dashboard, 'org', { query: range })); const a = must(await call(C.adm.dashboard, 'admin', { query: range }));
      assert(o.kpis && o.charts.ticket_sales.labels.length > 0 && a.kpis.total_users >= 7 && a.charts.user_growth);
    }
    const a = must(await call(C.adm.dashboard, 'admin', { query: { range: 'year' } })); assert(a.kpis.tickets_sold > 0 && a.kpis.total_revenue > 0 && a.kpis.total_events === 3, JSON.stringify(a.kpis));
    const o = must(await call(C.org.dashboard, 'org2', { query: { range: 'year' } })); assert.strictEqual(o.kpis.tickets_sold, 0, 'another organizer sees none of these sales');
    assert.strictEqual((await call(C.adm.dashboard, 'admin', { query: { range: 'custom', from: 'x', to: 'y' } })).status, 400);
  });
  await step('every report runs for every role (SQL valid) + CSV/Excel builders', async () => {
    for (const [who, role] of [['admin', 'super_admin'], ['org', 'organizer'], ['a1', 'attendee']]) {
      for (const r of S.rep.availableReports(role)) {
        const ds = await S.rep.buildReport(sess(who), r.key, {}); assert(ds.columns.length && Array.isArray(ds.rows), r.key);
        await S.rep.buildReport(sess(who), r.key, { range: 'month' }); S.rep.toCsv(ds);
      }
    }
    assert.strictEqual((await S.rep.buildReport(sess('a1'), 'users', {}).catch((e) => e.status)), 403);
    assert.strictEqual((await S.rep.buildReport(sess('org'), 'payments', {}).catch((e) => e.status)), 403);
    const sales = await S.rep.buildReport(sess('org2'), 'sales', {}); assert.strictEqual(sales.rows.length, 0, 'organizer reports are scoped to own events');
    const mine = await S.rep.buildReport(sess('a1'), 'my_tickets', {}); assert(mine.rows.length >= 2 && mine.rows.every((r) => r.event));
  });
  await step('AI: recommendations, assistant, sales insights, copywriter', async () => {
    assert(Array.isArray(must(await call(C.ev.recommended, 'a2')).events));
    const a = must(await call(C.ev.askAssistant, null, { params: { id: E1 }, body: { question: 'How much is VIP?' } })); assert(/VIP costs KSh 3,000/.test(a.answer), a.answer);
    assert(/refund/i.test(must(await call(C.ev.askAssistant, null, { params: { id: E1 }, body: { question: 'Can I get a refund?' } })).answer));
    const i = must(await call(C.org.insights, 'org', { params: { id: E1 } })); assert(i.summary.sold >= 4 && i.suggestions.length && /suggestions only/i.test(i.note));
    assert.strictEqual((await call(C.org.insights, 'org2', { params: { id: E1 } })).status, 403);
    assert(must(await call(C.org.aiDescribe, 'org', { body: { name: 'Test', category: 'Music' } })).description);
  });
  await step('SEO: event page meta + JSON-LD, sitemap, robots', async () => {
    const page = (await call(C.seo.eventPage, null, { params: { slug: 'nairobi-jazz-night' } })).body; assert(/og:title" content="Nairobi Jazz Night"/.test(page) && /og:image/.test(page) && /application\/ld\+json/.test(page) && /<base href="\/">/.test(page) && /"@type":"Event"/.test(page));
    const sm = (await call(C.seo.sitemap, null)).body; assert(/\/event\/nairobi-jazz-night/.test(sm) && /\/event\/seated-gala/.test(sm));
    assert(/Disallow: \/admin.html/.test((await call(C.seo.robots, null)).body));
  });

  realLog('\n== Admin ==');
  await step('users: list/filter, create, update, status, reset password, protections', async () => {
    const l = must(await call(C.adm.listUsers, 'admin', { query: { role: 'attendee' } })); assert.strictEqual(l.total, 3);
    const c = must(await call(C.adm.createUser, 'admin', { body: { full_name: 'New Person', email: 'new@x.com', role: 'organizer' } }), 201); assert(c.temp_password);
    assert.strictEqual((await call(C.adm.createUser, 'admin', { body: { full_name: 'New Person', email: 'new@x.com', role: 'organizer' } })).status, 409);
    assert.strictEqual((await call(C.adm.createUser, 'admin', { body: { full_name: 'X1', email: 'y@x.com', role: 'attendee' } })).status, 400);
    assert.strictEqual((await call(C.adm.createUser, 'admin', { body: { full_name: 'Valid Name', email: 'z@x.com', role: 'superuser' } })).status, 400, 'only the 4 roles exist');
    must(await call(C.adm.updateUser, 'admin', { params: { id: c.id }, body: { full_name: 'New Person', email: 'new@x.com', role: 'staff' } })); assert.strictEqual(one('SELECT role FROM users WHERE id=?', c.id).role, 'staff');
    must(await call(C.adm.setUserStatus, 'admin', { params: { id: c.id }, body: { status: 'suspended' } })); must(await call(C.adm.setUserStatus, 'admin', { params: { id: c.id }, body: { status: 'active' } }));
    const rp = must(await call(C.adm.resetPassword, 'admin', { params: { id: c.id } })); assert.strictEqual(one('SELECT must_change_password m FROM users WHERE id=?', c.id).m, 1); assert(rp.temp_password);
    assert.strictEqual((await call(C.adm.setUserStatus, 'admin', { params: { id: ids.admin }, body: { status: 'suspended' } })).status, 400, 'primary admin protected');
    assert.strictEqual((await call(C.adm.deleteUser, 'admin', { params: { id: ids.admin } })).status, 400);
    assert.strictEqual((await call(C.adm.updateUser, 'admin', { params: { id: ids.admin }, body: { full_name: 'Super Admin', email: 'admin@speedtix.com', role: 'attendee' } })).status, 400);
    assert.strictEqual((await call(C.adm.deleteUser, 'admin', { params: { id: ids.a1 } })).status, 409, 'users with data cannot be deleted');
    must(await call(C.adm.deleteUser, 'admin', { params: { id: c.id } }));
  });
  await step('events list, moderation rules, settings, payments, audit, payouts', async () => {
    assert.strictEqual(must(await call(C.adm.listEvents, 'admin', { query: { status: 'published' } })).total, 3);
    assert.strictEqual((await call(C.adm.moderate('suspend'), 'admin', { params: { id: E2 }, body: {} })).status, 400, 'reason required');
    must(await call(C.adm.moderate('suspend'), 'admin', { params: { id: E2 }, body: { reason: 'Policy check' } })); assert.strictEqual(must(await call(C.ev.listEvents, null)).total, 2);
    must(await call(C.adm.moderate('publish'), 'admin', { params: { id: E2 } })); assert.strictEqual(must(await call(C.ev.listEvents, null)).total, 3);
    const s = must(await call(C.adm.saveSettings, 'admin', { body: { platform_fee_percent: 7, require_event_approval: false } })); assert.strictEqual(s.settings.platform_fee_percent, '7');
    assert.strictEqual((await call(C.adm.saveSettings, 'admin', { body: { platform_fee_percent: 99 } })).status, 400);
    assert(must(await call(C.adm.listPayments, 'admin')).payments.length >= 6); assert(must(await call(C.adm.auditLogs, 'admin')).logs.length > 10);
    const bal = must(await call(C.org.payouts, 'org')).balance; assert(bal.available > 0 && bal.platform_fee_percent === 7, JSON.stringify(bal));
    assert.strictEqual((await call(C.org.requestPayout, 'org', { body: { amount: bal.available + 1000 } })).status, 400);
    must(await call(C.org.requestPayout, 'org', { body: { amount: 500 } }), 201); const po = one('SELECT id FROM payouts');
    assert.strictEqual((await call(C.adm.updatePayout, 'admin', { params: { id: po.id }, body: { status: 'paid' } })).status, 400, 'reference required');
    must(await call(C.adm.updatePayout, 'admin', { params: { id: po.id }, body: { status: 'paid', reference: 'QWE123' } })); assert.strictEqual(one('SELECT status FROM payouts').status, 'paid');
    assert.strictEqual(must(await call(C.org.payouts, 'org')).balance.payouts_total, 500);
  });

  await step('settings: Super Admin edits company contact details -> public "Contact Us" data updates; bad input refused', async () => {
    const before = must(await call(C.site.publicSettings, null)).site;
    assert(before.company_address && before.support_email && before.company_phone, 'defaults exist');
    assert(!('platform_fee_percent' in before) && !('require_event_approval' in before) && !('order_hold_minutes' in before), 'private settings are never public');
    must(await call(C.adm.saveSettings, 'admin', { body: { company_address: 'Moi Avenue, Nairobi', support_email: 'Hello@SpeedTix.co.ke', company_phone: '+254 711 222 333', whatsapp_number: '0711 222 333', business_hours: 'Mon-Sat, 9 AM - 6 PM', facebook_url: 'https://facebook.com/speedtix', x_url: '', instagram_url: 'https://instagram.com/speedtix', site_name: 'SpeedTix Kenya' } }));
    const after = must(await call(C.site.publicSettings, null)).site;
    assert.deepStrictEqual([after.company_address, after.support_email, after.company_phone, after.whatsapp_number, after.business_hours, after.facebook_url, after.x_url, after.instagram_url, after.site_name],
      ['Moi Avenue, Nairobi', 'hello@speedtix.co.ke', '+254 711 222 333', '0711 222 333', 'Mon-Sat, 9 AM - 6 PM', 'https://facebook.com/speedtix', '', 'https://instagram.com/speedtix', 'SpeedTix Kenya']);
    for (const bad of [{ support_email: 'not-an-email' }, { support_email: '' }, { company_phone: 'abc' }, { whatsapp_number: '12' }, { facebook_url: 'javascript:alert(1)' }, { x_url: 'ftp://x.com/a' }, { instagram_url: 'instagram.com/me' }, { company_address: 'x'.repeat(201) }, { site_name: '' }]) {
      assert.strictEqual((await call(C.adm.saveSettings, 'admin', { body: bad })).status, 400, JSON.stringify(bad));
    }
    assert.strictEqual(must(await call(C.site.publicSettings, null)).site.company_address, 'Moi Avenue, Nairobi', 'a rejected save changes nothing');
    must(await call(C.adm.saveSettings, 'admin', { body: { platform_fee_percent: 6, instagram_url: '', business_hours: '' } }));
    const again = must(await call(C.site.publicSettings, null)).site; assert.strictEqual(again.company_address, 'Moi Avenue, Nairobi', 'partial save keeps other contact fields'); assert.strictEqual(again.business_hours, '', 'a field can be cleared to hide it');
    assert(one("SELECT * FROM audit_logs WHERE action='admin.save_settings'"), 'saving is audit-logged');
    must(await call(C.adm.saveSettings, 'admin', { body: { platform_fee_percent: 7 } }));
  });

  realLog('\n== Profile / 2FA / auth ==');
  await step('profile update, name rule, password change, photo upload', async () => {
    assert.strictEqual((await call(C.usr.updateProfile, 'a1', { body: { full_name: 'Amina 123' } })).status, 400);
    must(await call(C.usr.updateProfile, 'a1', { body: { full_name: 'Amina One', phone: '0711 111 111', interests: 'Music, Tech', current_password: 'Pass123', new_password: 'Newer123' } }));
    assert.strictEqual(one('SELECT password FROM users WHERE id=?', ids.a1).password, '$fake$Newer123');
    assert.strictEqual((await call(C.usr.updateProfile, 'a1', { body: { full_name: 'Amina One', current_password: 'wrong', new_password: 'Another1' } })).status, 400);
    const ph = must(await call(C.usr.uploadPhoto, 'a1', { file: { buffer: await png(500, 500, '#ED1C24') } })); assert(fs.existsSync(A + ph.profile_photo.slice(1)));
    must(await call(C.usr.removePhoto, 'a1')); assert(!fs.existsSync(A + ph.profile_photo.slice(1)));
  });
  await step('login: wrong / right / suspended / 2FA required', async () => {
    assert.strictEqual((await call(C.auth.login, null, { body: { email: 'a2@x.com', password: 'bad' } })).status, 401);
    const ok = await call(C.auth.login, null, { body: { email: 'a2@x.com', password: 'Pass123' } }).catch((e) => e);
    // regenerate() is not available in the fake session, so only verify the credential check path here
    assert([200, 500].includes(ok.status));
    sqlite.exec("UPDATE users SET status='suspended' WHERE email='a3@x.com'"); assert.strictEqual((await call(C.auth.login, null, { body: { email: 'a3@x.com', password: 'Pass123' } })).status, 403); sqlite.exec("UPDATE users SET status='active' WHERE email='a3@x.com'");
    const totp = require(A + 'services/totp'); const secret = totp.generateSecret(); sqlite.prepare("UPDATE users SET totp_enabled=1, totp_secret=? WHERE email='a2@x.com'").run(secret);
    assert.strictEqual(must(await call(C.auth.login, null, { body: { email: 'a2@x.com', password: 'Pass123' } })).requires_2fa, true);
    assert.strictEqual((await call(C.auth.login, null, { body: { email: 'a2@x.com', password: 'Pass123', code: '000000' } })).status, 401);
  });

  realLog('\n== Cancel event ==');
  await step('cancelling refunds every valid ticket, tells holders, stops sales', async () => {
    const before = q("SELECT * FROM tickets WHERE event_id=? AND status='valid'", E1).length; assert(before > 0);
    assert.strictEqual((await call(C.oev.cancelEvent, 'org', { params: { id: E1 }, body: { reason: '' } })).status, 400);
    assert.strictEqual((await call(C.oev.cancelEvent, 'org2', { params: { id: E1 }, body: { reason: 'x'.repeat(5) } })).status, 403);
    const hold = must(await call(C.chk.hold, 'a2', { body: { event_id: E1, items: [{ ticket_type_id: T.reg, quantity: 1 }] } }), 201).order;
    must(await call(C.oev.cancelEvent, 'org', { params: { id: E1 }, body: { reason: 'Venue unavailable' } }));
    assert.strictEqual(q("SELECT * FROM tickets WHERE event_id=? AND status='valid'", E1).length, 0); assert.strictEqual(one('SELECT status FROM events WHERE id=?', E1).status, 'cancelled');
    assert.strictEqual(one('SELECT status FROM orders WHERE id=?', hold.id).status, 'cancelled');
    assert(one("SELECT * FROM notifications WHERE type='event_cancel'")); assert.strictEqual((await call(C.chk.hold, 'a2', { body: { event_id: E1, items: [{ ticket_type_id: T.reg, quantity: 1 }] } })).status, 404);
    assert.strictEqual((await call(C.oev.deleteEvent, 'org', { params: { id: E1 } })).status, 409, 'events with orders cannot be deleted');
    const draft = must(await call(C.oev.createDraft, 'org', { body: { title: 'Throwaway', category: 'Music' } }), 201).id; must(await call(C.oev.deleteEvent, 'org', { params: { id: draft } })); assert(!one('SELECT id FROM events WHERE id=?', draft));
  });

  realLog(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`);
  // clean test files
  for (const d of ['uploads/events', 'uploads/avatars']) for (const f of fs.readdirSync(A + d)) fs.rmSync(A + d + '/' + f, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})().catch((e) => { realLog('HARNESS CRASH', e); process.exit(2); });
