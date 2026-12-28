// Organizer tools: dashboard, attendees, orders, staff + gates, refunds review, payouts, promotions, AI helpers.
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const db = require('../config/database');
const { ah, HttpError, bad, notFound, forbidden, str, intOr, numOr, NAME_RE, EMAIL_RE, PHONE_RE, money } = require('../utils/http');
const { analytics, parseRange } = require('../services/analytics');
const { loadEvent } = require('./organizerEventController');
const { processRefund } = require('../services/refunds');
const { notify, notifyMany, notifyAdmins } = require('../services/notify');
const settings = require('../services/settings');
const ai = require('../services/ai');
const { audit } = require('../services/audit');

// ---------------------------------------------------------------- dashboard
exports.dashboard = ah(async (req, res) => {
  res.json(await analytics({ orgId: req.session.user.id }, parseRange(req.query)));
});

// ---------------------------------------------------------------- attendees & orders
exports.attendees = ah(async (req, res) => {
  const u = req.session.user;
  const where = [];
  const params = [];
  if (u.role === 'organizer') { where.push('e.organizer_id = ?'); params.push(u.id); }
  if (req.query.event_id) { where.push('e.id = ?'); params.push(Number(req.query.event_id)); }
  const q = str(req.query.q, 80);
  if (q) { where.push('(t.attendee_name LIKE ? OR t.ticket_code LIKE ? OR t.attendee_email LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (req.query.status) { where.push('t.status = ?'); params.push(str(req.query.status, 20)); }
  const limit = Math.min(intOr(req.query.limit, 25), 100);
  const page = Math.max(intOr(req.query.page, 1), 1);
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const from = `FROM tickets t JOIN events e ON e.id = t.event_id LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id LEFT JOIN seats s ON s.id = t.seat_id ${W}`;
  const [cnt] = await db.query(`SELECT COUNT(*) AS n ${from}`, params);
  const [rows] = await db.query(
    `SELECT t.id, t.ticket_code, t.status, t.attendee_name, t.attendee_email, t.checked_in_at, t.purchase_date, t.total_price, t.quantity,
            e.id AS event_id, e.title AS event_title, tt.name AS ticket_type_name, s.label AS seat_label ${from}
     ORDER BY t.purchase_date DESC, t.id DESC LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]
  );
  res.json({ tickets: rows, page, pages: Math.max(1, Math.ceil(cnt[0].n / limit)), total: Number(cnt[0].n) });
});

exports.orders = ah(async (req, res) => {
  const u = req.session.user;
  const where = ["o.status <> 'cancelled'"];
  const params = [];
  if (u.role === 'organizer') { where.push('e.organizer_id = ?'); params.push(u.id); }
  if (req.query.event_id) { where.push('e.id = ?'); params.push(Number(req.query.event_id)); }
  if (req.query.status) { where.push('o.status = ?'); params.push(str(req.query.status, 20)); }
  const limit = Math.min(intOr(req.query.limit, 25), 100);
  const page = Math.max(intOr(req.query.page, 1), 1);
  const from = `FROM orders o JOIN events e ON e.id = o.event_id WHERE ${where.join(' AND ')}`;
  const [cnt] = await db.query(`SELECT COUNT(*) AS n ${from}`, params);
  const [rows] = await db.query(
    `SELECT o.id, o.order_number, o.status, o.total, o.discount_amount, o.buyer_name, o.buyer_email, o.created_at, o.paid_at, e.title AS event_title,
            (SELECT p.method FROM payments p WHERE p.order_id = o.id ORDER BY p.id DESC LIMIT 1) AS method,
            (SELECT p.status FROM payments p WHERE p.order_id = o.id ORDER BY p.id DESC LIMIT 1) AS payment_status,
            (SELECT p.id FROM payments p WHERE p.order_id = o.id ORDER BY p.id DESC LIMIT 1) AS payment_id
     ${from} ORDER BY o.created_at DESC LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]
  );
  res.json({ orders: rows, page, pages: Math.max(1, Math.ceil(cnt[0].n / limit)), total: Number(cnt[0].n) });
});

// ---------------------------------------------------------------- gates
exports.listGates = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  const [gates] = await db.query('SELECT id, name FROM gates WHERE event_id = ? ORDER BY id', [ev.id]);
  res.json({ gates });
});

exports.addGate = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  const name = str(req.body.name, 60);
  if (!name) throw bad('Enter a gate name.');
  try { await db.query('INSERT INTO gates (event_id, name) VALUES (?, ?)', [ev.id, name]); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'This gate already exists.'); throw e; }
  res.status(201).json({ message: 'Gate added.' });
});

exports.defaultGates = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  for (const name of ['Gate A', 'Gate B', 'Gate C', 'VIP Gate', 'Staff Gate']) {
    await db.query('INSERT IGNORE INTO gates (event_id, name) VALUES (?, ?)', [ev.id, name]);
  }
  res.json({ message: 'Standard gates added.' });
});

exports.deleteGate = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  await db.query('DELETE FROM gates WHERE id = ? AND event_id = ?', [Number(req.params.gateId), ev.id]);
  res.json({ message: 'Gate removed.' });
});

// ---------------------------------------------------------------- staff assignment
exports.listStaff = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  const [staff] = await db.query(
    `SELECT es.id, es.staff_id, es.gate_id, g.name AS gate_name, u.full_name, u.email, u.phone, u.status
     FROM event_staff es JOIN users u ON u.id = es.staff_id LEFT JOIN gates g ON g.id = es.gate_id WHERE es.event_id = ? ORDER BY es.id`, [ev.id]
  );
  const [links] = await db.query(
    `SELECT ess.event_staff_id, s.id AS session_id, s.title FROM event_staff_sessions ess JOIN event_sessions s ON s.id = ess.session_id
     JOIN event_staff es ON es.id = ess.event_staff_id WHERE es.event_id = ?`, [ev.id]
  );
  const [sessions] = await db.query('SELECT id, title, start_time FROM event_sessions WHERE event_id = ? ORDER BY session_date, start_time', [ev.id]);
  const [gates] = await db.query('SELECT id, name FROM gates WHERE event_id = ? ORDER BY id', [ev.id]);
  res.json({ staff: staff.map((s) => ({ ...s, sessions: links.filter((l) => l.event_staff_id === s.id).map((l) => ({ id: l.session_id, title: l.title })) })), sessions, gates });
});

async function validateAssignment(conn, ev, body) {
  const gateId = body.gate_id ? Number(body.gate_id) : null;
  if (gateId) {
    const [g] = await conn.query('SELECT 1 FROM gates WHERE id = ? AND event_id = ?', [gateId, ev.id]);
    if (!g.length) throw bad('That gate does not belong to this event.');
  }
  let sessionIds = Array.isArray(body.session_ids) ? [...new Set(body.session_ids.map(Number))].filter(Number.isInteger) : [];
  if (sessionIds.length) {
    const [ss] = await conn.query('SELECT id FROM event_sessions WHERE event_id = ? AND id IN (?)', [ev.id, sessionIds]);
    sessionIds = ss.map((s) => s.id);
  }
  return { gateId, sessionIds };
}

exports.addStaff = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  const email = str(req.body.email, 150).toLowerCase();
  if (!EMAIL_RE.test(email)) throw bad('Please enter a valid staff email.');
  const conn = await db.getConnection();
  let temp = null, staffId, created = false;
  try {
    await conn.beginTransaction();
    const { gateId, sessionIds } = await validateAssignment(conn, ev, req.body);
    const [found] = await conn.query('SELECT * FROM users WHERE email = ?', [email]);
    if (found[0]) {
      if (found[0].role !== 'staff') throw bad('This email belongs to an account that is not an Event Staff account.');
      if (found[0].status !== 'active') throw bad('This staff account is not active.');
      staffId = found[0].id;
    } else {
      const name = str(req.body.full_name, 100);
      const phone = str(req.body.phone, 30);
      if (name.length < 2 || !NAME_RE.test(name)) throw bad('Enter the staff member\'s full name (letters only) to create their account.');
      if (phone && !PHONE_RE.test(phone)) throw bad('Please enter a valid phone number.');
      temp = crypto.randomBytes(6).toString('base64url');
      const [r] = await conn.query(
        "INSERT INTO users (full_name, email, password, role, phone, must_change_password) VALUES (?, ?, ?, 'staff', ?, 1)",
        [name, email, await bcrypt.hash(temp, 10), phone || null]
      );
      staffId = r.insertId; created = true;
    }
    let esId;
    try {
      const [es] = await conn.query('INSERT INTO event_staff (event_id, staff_id, gate_id) VALUES (?, ?, ?)', [ev.id, staffId, gateId]);
      esId = es.insertId;
    } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'This staff member is already assigned to the event.'); throw e; }
    for (const sid of sessionIds) await conn.query('INSERT INTO event_staff_sessions (event_staff_id, session_id) VALUES (?, ?)', [esId, sid]);
    await conn.commit();
  } catch (err) { await conn.rollback().catch(() => {}); throw err; } finally { conn.release(); }

  await notify(staffId, { type: 'staff_assignment', title: 'You were assigned to an event', message: `You are now on the staff for "${ev.title}". Open your staff dashboard to start scanning tickets.`, link: 'staff.html' }, { sms: true });
  await audit(req, 'event.add_staff', 'event', ev.id, { staff_id: staffId });
  res.status(201).json({ message: created ? 'Staff account created and assigned.' : 'Staff member assigned.', temp_password: temp });
});

exports.updateStaff = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  const esId = Number(req.params.assignmentId);
  const conn = await db.getConnection();
  let staffId;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT * FROM event_staff WHERE id = ? AND event_id = ? FOR UPDATE', [esId, ev.id]);
    if (!rows[0]) throw notFound('Staff assignment not found.');
    staffId = rows[0].staff_id;
    const { gateId, sessionIds } = await validateAssignment(conn, ev, req.body);
    await conn.query('UPDATE event_staff SET gate_id = ? WHERE id = ?', [gateId, esId]);
    await conn.query('DELETE FROM event_staff_sessions WHERE event_staff_id = ?', [esId]);
    for (const sid of sessionIds) await conn.query('INSERT INTO event_staff_sessions (event_staff_id, session_id) VALUES (?, ?)', [esId, sid]);
    await conn.commit();
  } catch (err) { await conn.rollback().catch(() => {}); throw err; } finally { conn.release(); }
  await notify(staffId, { type: 'staff_assignment', title: 'Your assignment changed', message: `Your gate/session assignment for "${ev.title}" was updated.`, link: 'staff.html' }, { email: false });
  res.json({ message: 'Assignment updated.' });
});

exports.removeStaff = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  const [rows] = await db.query('SELECT staff_id FROM event_staff WHERE id = ? AND event_id = ?', [Number(req.params.assignmentId), ev.id]);
  if (!rows[0]) throw notFound('Staff assignment not found.');
  await db.query('DELETE FROM event_staff WHERE id = ?', [Number(req.params.assignmentId)]);
  await notify(rows[0].staff_id, { type: 'staff_assignment', title: 'Assignment removed', message: `You were removed from the staff of "${ev.title}".`, link: 'staff.html' }, { email: false });
  res.json({ message: 'Staff member removed from this event.' });
});

// ---------------------------------------------------------------- refunds
exports.listRefunds = ah(async (req, res) => {
  const u = req.session.user;
  const where = [];
  const params = [];
  if (u.role === 'organizer') { where.push('e.organizer_id = ?'); params.push(u.id); }
  if (req.query.status) { where.push('r.status = ?'); params.push(str(req.query.status, 20)); }
  const [rows] = await db.query(
    `SELECT r.id, r.amount, r.reason, r.status, r.review_note, r.created_at, r.reviewed_at, e.title AS event_title,
            u.full_name AS customer_name, t.ticket_code
     FROM refunds r JOIN events e ON e.id = r.event_id JOIN users u ON u.id = r.user_id JOIN tickets t ON t.id = r.ticket_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY (r.status = 'requested') DESC, r.created_at DESC LIMIT 200`, params
  );
  res.json({ refunds: rows });
});

exports.reviewRefund = ah(async (req, res) => {
  const u = req.session.user;
  const id = Number(req.params.id);
  const [rows] = await db.query('SELECT r.*, e.organizer_id, e.title FROM refunds r JOIN events e ON e.id = r.event_id WHERE r.id = ?', [id]);
  const r = rows[0];
  if (!r) throw notFound('Refund request not found.');
  if (u.role !== 'super_admin' && r.organizer_id !== u.id) throw forbidden();
  if (r.status !== 'requested') throw new HttpError(409, 'This refund was already handled.');
  const note = str(req.body.note, 500);
  if (req.body.action === 'reject') {
    if (note.length < 3) throw bad('Please explain why the refund is rejected.');
    await db.query("UPDATE refunds SET status = 'rejected', reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE id = ?", [u.id, note, id]);
    await notify(r.user_id, { type: 'refund', title: 'Refund request declined', message: `Your refund request for "${r.title}" was declined. ${note}`, link: 'dashboard.html' }, { sms: true });
    await audit(req, 'refund.reject', 'refund', id);
    return res.json({ message: 'Refund rejected.' });
  }
  if (req.body.action !== 'approve') throw bad('Choose approve or reject.');
  await processRefund(id, u.id, note || null);
  await audit(req, 'refund.approve', 'refund', id, { amount: r.amount });
  res.json({ message: 'Refund approved and processed. The ticket is no longer valid.' });
});

// ---------------------------------------------------------------- payouts
async function payoutBalance(orgId) {
  const [[g]] = await db.query("SELECT COALESCE(SUM(o.total),0) AS n FROM orders o JOIN events e ON e.id = o.event_id WHERE e.organizer_id = ? AND o.status IN ('paid','partially_refunded','refunded')", [orgId]).then((r) => [[r[0][0]]]);
  const [[rf]] = await db.query("SELECT COALESCE(SUM(r.amount),0) AS n FROM refunds r JOIN events e ON e.id = r.event_id WHERE e.organizer_id = ? AND r.status = 'processed'", [orgId]).then((r) => [[r[0][0]]]);
  const [[po]] = await db.query("SELECT COALESCE(SUM(amount),0) AS n FROM payouts WHERE organizer_id = ? AND status IN ('requested','paid')", [orgId]).then((r) => [[r[0][0]]]);
  const feePct = await settings.getNumber('platform_fee_percent');
  const net = Number(g.n) - Number(rf.n);
  const fee = money(net * feePct / 100);
  return { gross: Number(g.n), refunded: Number(rf.n), net_sales: money(net), platform_fee_percent: feePct, platform_fee: fee, earned: money(net - fee), payouts_total: Number(po.n), available: money(net - fee - Number(po.n)) };
}
exports.payoutBalance = payoutBalance;

exports.payouts = ah(async (req, res) => {
  const [rows] = await db.query('SELECT * FROM payouts WHERE organizer_id = ? ORDER BY requested_at DESC', [req.session.user.id]);
  res.json({ balance: await payoutBalance(req.session.user.id), payouts: rows });
});

exports.requestPayout = ah(async (req, res) => {
  const amount = numOr(req.body.amount);
  const bal = await payoutBalance(req.session.user.id);
  if (amount === null || amount < 100) throw bad('The minimum payout is KSh 100.');
  if (amount > bal.available) throw bad('That is more than your available balance.');
  const [r] = await db.query('INSERT INTO payouts (organizer_id, amount, note) VALUES (?, ?, ?)', [req.session.user.id, amount, str(req.body.note, 255) || null]);
  await notifyAdmins({ type: 'payout', title: 'Payout requested', message: `${req.session.user.full_name} requested KSh ${amount.toLocaleString('en-KE')}.`, link: 'admin.html#payouts' });
  await audit(req, 'payout.request', 'payout', r.insertId, { amount });
  res.status(201).json({ message: 'Payout requested. The SpeedTix team will process it shortly.' });
});

// ---------------------------------------------------------------- marketing + AI
exports.promote = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  if (ev.status !== 'published') throw bad('Only published events can be promoted.');
  const subject = str(req.body.subject, 150), message = str(req.body.message, 2000);
  if (subject.length < 3 || message.length < 10) throw bad('Please write a subject and a message.');
  const [recent] = await db.query("SELECT 1 FROM audit_logs WHERE action = 'event.promote' AND entity_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR) LIMIT 1", [ev.id]);
  if (recent.length) throw new HttpError(429, 'You already sent a promotion for this event in the last hour.');
  const audience = req.body.audience || 'favorites';
  const ids = new Set();
  if (audience === 'favorites' || audience === 'both') {
    const [f] = await db.query('SELECT user_id FROM favorites WHERE event_id = ?', [ev.id]);
    f.forEach((x) => ids.add(x.user_id));
  }
  if (audience === 'past_attendees' || audience === 'both') {
    const [p] = await db.query("SELECT DISTINCT t.user_id FROM tickets t JOIN events e ON e.id = t.event_id WHERE e.organizer_id = ? AND e.id <> ? AND t.status IN ('valid','used')", [ev.organizer_id, ev.id]);
    p.forEach((x) => ids.add(x.user_id));
  }
  const [mine] = await db.query("SELECT DISTINCT user_id FROM tickets WHERE event_id = ? AND status IN ('valid','used')", [ev.id]);
  mine.forEach((x) => ids.delete(x.user_id));
  const list = [...ids].slice(0, 1000);
  await notifyMany(list, { type: 'promotion', title: subject, message, link: `event/${ev.slug}` });
  await audit(req, 'event.promote', 'event', ev.id, { recipients: list.length });
  res.json({ message: `Promotion sent to ${list.length} people.`, recipients: list.length });
});

exports.insights = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  res.json(await ai.salesInsights(ev.id));
});

exports.aiDescribe = ah(async (req, res) => {
  const b = req.body || {};
  res.json(await ai.generateCopy({
    name: str(b.name, 150), category: str(b.category, 60), venue: str(b.venue, 150), city: str(b.city, 100),
    date: str(b.date, 40), highlights: str(b.highlights, 500), tone: str(b.tone, 20)
  }));
});

exports.auditLog = ah(async (req, res) => {
  // Organizers only see entries about their own events (limited view)
  const [rows] = await db.query(
    `SELECT a.id, a.action, a.entity_id, a.created_at, u.full_name AS actor, e.title AS event_title
     FROM audit_logs a JOIN events e ON a.entity_type = 'event' AND a.entity_id = e.id LEFT JOIN users u ON u.id = a.user_id
     WHERE e.organizer_id = ? ORDER BY a.created_at DESC LIMIT 100`, [req.session.user.id]
  );
  res.json({ logs: rows });
});
