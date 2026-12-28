// Attendee tickets: list, view, QR image, PDF, email, transfer, refund request.
const db = require('../config/database');
const { ah, HttpError, bad, notFound, forbidden, str, EMAIL_RE } = require('../utils/http');
const { TICKET_SELECT, loadTicket, publicTicket, qrBuffer, ticketPdf } = require('../services/ticketData');
const { genQrToken } = require('../services/inventory');
const { eligibility } = require('../services/refunds');
const { notify, notifyAdmins, sendEmail } = require('../services/notify');
const { audit } = require('../services/audit');

// Owner, the organizer of the event, or the Super Admin may open a ticket. Nobody else (even with the right ID).
async function accessibleTicket(req, id) {
  const tid = Number(id);
  if (!Number.isInteger(tid)) throw notFound('Ticket not found.');
  const t = await loadTicket(tid);
  if (!t) throw notFound('Ticket not found.');
  const u = req.session.user;
  const ok = t.user_id === u.id || u.role === 'super_admin' || (u.role === 'organizer' && t.organizer_id === u.id);
  if (!ok) throw forbidden();
  return t;
}

// GET /api/tickets/my
exports.getMyTickets = ah(async (req, res) => {
  const [rows] = await db.query(TICKET_SELECT + ' WHERE t.user_id = ? ORDER BY t.purchase_date DESC, t.id DESC', [req.session.user.id]);
  const [pend] = await db.query("SELECT ticket_id FROM ticket_transfers WHERE status = 'pending' AND from_user_id = ?", [req.session.user.id]);
  const pending = new Set(pend.map((p) => p.ticket_id));
  res.json({ tickets: rows.map((t) => ({ ...publicTicket(t), transfer_pending: pending.has(t.id) })) });
});

// GET /api/tickets/:id
exports.getTicket = ah(async (req, res) => {
  const t = await accessibleTicket(req, req.params.id);
  const [tr] = await db.query(
    `SELECT tr.id, tr.status, tr.to_email, tr.created_at, tr.completed_at, f.full_name AS from_name, tu.full_name AS to_name
     FROM ticket_transfers tr JOIN users f ON f.id = tr.from_user_id JOIN users tu ON tu.id = tr.to_user_id WHERE tr.ticket_id = ? ORDER BY tr.id DESC`, [t.id]
  );
  const elig = t.user_id === req.session.user.id ? eligibility(t) : { ok: false };
  const [pendingRefund] = await db.query("SELECT id FROM refunds WHERE ticket_id = ? AND status = 'requested'", [t.id]);
  res.json({ ticket: publicTicket(t), transfers: tr, refund: { eligible: elig.ok && pendingRefund.length === 0, reason: pendingRefund.length ? 'A refund request is already pending.' : elig.reason, pending: pendingRefund.length > 0 }, is_owner: t.user_id === req.session.user.id });
});

// GET /api/tickets/:id/qr.png
exports.qrImage = ah(async (req, res) => {
  const t = await accessibleTicket(req, req.params.id);
  if (t.user_id !== req.session.user.id) throw forbidden(); // only the holder sees the live QR
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' });
  res.send(await qrBuffer(t));
});

// GET /api/tickets/:id/pdf
exports.pdf = ah(async (req, res) => {
  const t = await accessibleTicket(req, req.params.id);
  if (t.user_id !== req.session.user.id) throw forbidden();
  const buf = await ticketPdf(t);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="ticket-${t.ticket_code}.pdf"`, 'Cache-Control': 'private, no-store' });
  res.send(buf);
});

// POST /api/tickets/:id/email   (sends the PDF to the account email)
exports.emailTicket = ah(async (req, res) => {
  const t = await accessibleTicket(req, req.params.id);
  if (t.user_id !== req.session.user.id) throw forbidden();
  const buf = await ticketPdf(t);
  await sendEmail(t.customer_email, `Your ticket for ${t.event_title}`,
    `Hello ${t.customer_name},\n\nYour ticket for "${t.event_title}" is attached.\nTicket ID: ${t.ticket_code}\n\nShow the QR code at the entrance.`,
    [{ filename: `ticket-${t.ticket_code}.pdf`, content: buf }]);
  res.json({ message: `Ticket sent to ${t.customer_email}.` });
});

// ---------------------------------------------------------------- transfers
// POST /api/tickets/:id/transfer   { email }
exports.startTransfer = ah(async (req, res) => {
  const t = await accessibleTicket(req, req.params.id);
  const user = req.session.user;
  if (t.user_id !== user.id) throw forbidden();
  if (t.status !== 'valid') throw bad('Only valid, unused tickets can be transferred.');
  if (t.event_status !== 'published') throw bad('This event is not open for transfers.');
  if (String(t.event_date).slice(0, 10) < new Date().toLocaleDateString('en-CA')) throw bad('This event has already taken place.');
  const email = str(req.body.email, 150).toLowerCase();
  if (!EMAIL_RE.test(email)) throw bad('Please enter a valid email address.');
  if (email === user.email.toLowerCase()) throw bad('You cannot transfer a ticket to yourself.');
  const [rec] = await db.query("SELECT id, full_name, role, status FROM users WHERE email = ?", [email]);
  if (!rec[0] || rec[0].status !== 'active') throw bad('The recipient needs an active SpeedTix account with that email. Ask them to register first.');
  if (rec[0].role !== 'attendee') throw bad('Tickets can only be transferred to attendee accounts.');
  const [open] = await db.query("SELECT id FROM ticket_transfers WHERE ticket_id = ? AND status = 'pending'", [t.id]);
  if (open.length) throw new HttpError(409, 'This ticket already has a pending transfer. Cancel it first.');
  const [r] = await db.query('INSERT INTO ticket_transfers (ticket_id, from_user_id, to_user_id, to_email) VALUES (?, ?, ?, ?)', [t.id, user.id, rec[0].id, email]);
  await notify(rec[0].id, { type: 'ticket_transfer', title: 'A ticket was sent to you', message: `${user.full_name} wants to transfer a ticket for "${t.event_title}" to you. Accept it from your dashboard.`, link: 'dashboard.html#transfers' }, { sms: true });
  await audit(req, 'ticket.transfer_start', 'ticket', t.id, { to: email });
  res.status(201).json({ message: `Transfer sent to ${rec[0].full_name}. The ticket moves to them once they accept.`, id: r.insertId });
});

// GET /api/transfers/incoming
exports.incomingTransfers = ah(async (req, res) => {
  const [rows] = await db.query(
    `SELECT tr.id, tr.created_at, f.full_name AS from_name, e.title AS event_title, e.event_date, t.ticket_code, tt.name AS ticket_type_name, e.image_sm, e.image
     FROM ticket_transfers tr JOIN tickets t ON t.id = tr.ticket_id JOIN events e ON e.id = t.event_id JOIN users f ON f.id = tr.from_user_id
     LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id
     WHERE tr.to_user_id = ? AND tr.status = 'pending' ORDER BY tr.id DESC`, [req.session.user.id]
  );
  res.json({ transfers: rows });
});

// POST /api/transfers/:id/(accept|decline|cancel)
exports.respondTransfer = ah(async (req, res) => {
  const action = req.params.action;
  if (!['accept', 'decline', 'cancel'].includes(action)) throw notFound('Unknown action.');
  const user = req.session.user;
  const conn = await db.getConnection();
  let info;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT * FROM ticket_transfers WHERE id = ? FOR UPDATE', [Number(req.params.id)]);
    const tr = rows[0];
    if (!tr || tr.status !== 'pending') throw notFound('Transfer not found or already finished.');
    if (action === 'cancel' ? tr.from_user_id !== user.id : tr.to_user_id !== user.id) throw forbidden();
    const [tk] = await conn.query('SELECT * FROM tickets WHERE id = ? FOR UPDATE', [tr.ticket_id]);
    const t = tk[0];
    if (action === 'accept') {
      if (!t || t.status !== 'valid' || t.user_id !== tr.from_user_id) throw bad('This ticket can no longer be transferred.');
      // New owner + brand new QR token => the old QR code stops working immediately
      await conn.query('UPDATE tickets SET user_id = ?, attendee_name = ?, attendee_email = ?, qr_token = ? WHERE id = ?', [user.id, user.full_name, user.email, genQrToken(), t.id]);
      await conn.query("UPDATE ticket_transfers SET status = 'accepted', completed_at = NOW() WHERE id = ?", [tr.id]);
    } else {
      await conn.query("UPDATE ticket_transfers SET status = ?, completed_at = NOW() WHERE id = ?", [action === 'decline' ? 'declined' : 'cancelled', tr.id]);
    }
    await conn.commit();
    info = { tr, t };
  } catch (err) { await conn.rollback().catch(() => {}); throw err; } finally { conn.release(); }

  if (action === 'accept') {
    await notify(info.tr.from_user_id, { type: 'ticket_transfer', title: 'Ticket transfer accepted', message: `${user.full_name} accepted your ticket. Your old QR code is no longer valid.`, link: 'tickets.html' }, { sms: true });
    await notify(user.id, { type: 'ticket_transfer', title: 'Ticket added to your account', message: 'The transferred ticket now has a new QR code in My Tickets.', link: `ticket.html?id=${info.tr.ticket_id}` }, { email: false });
  } else if (action === 'decline') {
    await notify(info.tr.from_user_id, { type: 'ticket_transfer', title: 'Ticket transfer declined', message: `${user.full_name} declined the ticket you sent.`, link: 'tickets.html' }, { email: false });
  }
  await audit(req, `ticket.transfer_${action}`, 'ticket', info.tr.ticket_id);
  res.json({ message: action === 'accept' ? 'Ticket accepted. It is now in My Tickets.' : action === 'decline' ? 'Transfer declined.' : 'Transfer cancelled.' });
});

// ---------------------------------------------------------------- refund request
// POST /api/tickets/:id/refund   { reason }
exports.requestRefund = ah(async (req, res) => {
  const t = await accessibleTicket(req, req.params.id);
  const user = req.session.user;
  if (t.user_id !== user.id) throw forbidden();
  const el = eligibility(t);
  if (!el.ok) throw bad(el.reason);
  const reason = str(req.body.reason, 500);
  if (reason.length < 5) throw bad('Please tell us why you are requesting a refund.');
  const [open] = await db.query("SELECT id FROM refunds WHERE ticket_id = ? AND status = 'requested'", [t.id]);
  if (open.length) throw new HttpError(409, 'A refund request is already pending for this ticket.');
  const [pt] = await db.query("SELECT id FROM ticket_transfers WHERE ticket_id = ? AND status = 'pending'", [t.id]);
  if (pt.length) throw bad('Cancel the pending transfer before requesting a refund.');
  const [r] = await db.query('INSERT INTO refunds (ticket_id, order_id, event_id, user_id, amount, reason) VALUES (?, ?, ?, ?, ?, ?)', [t.id, t.order_id, t.event_id, user.id, t.total_price, reason]);
  await notify(t.organizer_id, { type: 'refund_request', title: 'New refund request', message: `${user.full_name} requested a refund for "${t.event_title}".`, link: 'organizer.html#refunds' }, { email: false });
  await notifyAdmins({ type: 'refund_request', title: 'Refund requested', message: `${user.full_name} requested a refund for "${t.event_title}".`, link: 'admin.html#refunds' });
  await audit(req, 'refund.request', 'refund', r.insertId);
  res.status(201).json({ message: 'Refund requested. The organizer will review it.' });
});

// GET /api/orders   (attendee order + payment history)
exports.myOrders = ah(async (req, res) => {
  const [orders] = await db.query(
    `SELECT o.id, o.order_number, o.status, o.total, o.created_at, e.title AS event_title, e.slug AS event_slug,
            (SELECT COUNT(*) FROM tickets t WHERE t.order_id = o.id) AS ticket_count,
            (SELECT p.method FROM payments p WHERE p.order_id = o.id ORDER BY p.id DESC LIMIT 1) AS method
     FROM orders o JOIN events e ON e.id = o.event_id WHERE o.user_id = ? AND o.status <> 'cancelled' ORDER BY o.created_at DESC LIMIT 100`, [req.session.user.id]
  );
  const [payments] = await db.query(
    `SELECT p.id, p.method, p.amount, p.status, p.created_at, p.provider_ref, o.order_number, e.title AS event_title
     FROM payments p JOIN orders o ON o.id = p.order_id JOIN events e ON e.id = o.event_id WHERE o.user_id = ? ORDER BY p.id DESC LIMIT 100`, [req.session.user.id]
  );
  res.json({ orders, payments });
});

// GET /api/attendee/dashboard
exports.attendeeDashboard = ah(async (req, res) => {
  const uid = req.session.user.id;
  const [tickets] = await db.query(TICKET_SELECT + " WHERE t.user_id = ? AND t.status IN ('valid','used','refunded') ORDER BY e.event_date DESC", [uid]);
  const today = new Date().toLocaleDateString('en-CA');
  const shaped = tickets.map(publicTicket);
  const upcoming = shaped.filter((t) => t.status === 'valid' && String(t.event_date).slice(0, 10) >= today && t.event_status !== 'cancelled');
  const past = shaped.filter((t) => t.status === 'used' || String(t.event_date).slice(0, 10) < today);
  const [stats] = await db.query(
    `SELECT COALESCE(SUM(CASE WHEN status IN ('valid','used') THEN quantity END),0) AS tickets_purchased,
            COALESCE(SUM(CASE WHEN status IN ('valid','used') THEN total_price END),0) AS total_spent FROM tickets WHERE user_id = ?`, [uid]
  );
  const [wl] = await db.query(
    `SELECT w.id, w.quantity, w.status, w.expires_at, e.title AS event_title, e.slug AS event_slug, tt.name AS ticket_type_name
     FROM waitlists w JOIN events e ON e.id = w.event_id JOIN ticket_types tt ON tt.id = w.ticket_type_id WHERE w.user_id = ? AND w.status IN ('waiting','notified')`, [uid]
  );
  res.json({
    stats: { tickets_purchased: Number(stats[0].tickets_purchased), total_spent: Number(stats[0].total_spent), upcoming_events: new Set(upcoming.map((t) => t.event_id)).size },
    upcoming, past, waitlist: wl
  });
});
