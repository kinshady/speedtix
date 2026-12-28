// Refund rules + processing (restores inventory, invalidates the QR code, updates order/payment status).
const db = require('../config/database');
const { HttpError } = require('../utils/http');
const { genQrToken, syncInventory } = require('./inventory');
const { notify } = require('./notify');
const { processWaitlist } = require('./orders');

// Can this ticket be refunded right now according to the event's policy?
function eligibility(ticket) {
  if (ticket.status !== 'valid') return { ok: false, reason: 'Only valid, unused tickets can be refunded.' };
  if (ticket.event_status === 'cancelled') return { ok: true, reason: 'Event cancelled' };
  if (!ticket.refundable) return { ok: false, reason: 'This event does not allow refunds.' };
  const start = new Date(`${String(ticket.event_date).slice(0, 10)}T00:00:00`);
  const days = Math.floor((start - new Date()) / 86400000);
  if (days < Number(ticket.refund_days_before)) {
    return { ok: false, reason: `Refunds close ${ticket.refund_days_before} day(s) before the event.` };
  }
  return { ok: true };
}

async function processRefund(refundId, reviewerId, note) {
  const conn = await db.getConnection();
  let info;
  try {
    await conn.beginTransaction();
    const [rr] = await conn.query('SELECT * FROM refunds WHERE id = ? FOR UPDATE', [refundId]);
    const refund = rr[0];
    if (!refund || !['requested', 'approved'].includes(refund.status)) throw new HttpError(409, 'This refund was already handled.');
    const [tt] = await conn.query('SELECT * FROM tickets WHERE id = ? FOR UPDATE', [refund.ticket_id]);
    const ticket = tt[0];
    if (!ticket) throw new HttpError(404, 'Ticket not found.');
    if (ticket.status === 'used') throw new HttpError(400, 'This ticket has already been used.');
    if (ticket.status !== 'refunded') {
      await conn.query("UPDATE tickets SET status = 'refunded', qr_token = ? WHERE id = ?", [genQrToken(), ticket.id]);
      if (ticket.ticket_type_id) {
        await conn.query('UPDATE ticket_types SET quantity_available = quantity_available + ? WHERE id = ?', [ticket.quantity, ticket.ticket_type_id]);
      }
      if (ticket.seat_id) await conn.query("UPDATE seats SET status = 'available' WHERE id = ? AND status = 'sold'", [ticket.seat_id]);
    }
    await conn.query(
      `UPDATE refunds SET status = 'processed', reviewed_by = COALESCE(reviewed_by, ?), reviewed_at = COALESCE(reviewed_at, NOW()),
         review_note = COALESCE(?, review_note) WHERE id = ?`, [reviewerId || null, note || null, refundId]
    );
    const [left] = await conn.query("SELECT COUNT(*) AS c FROM tickets WHERE order_id = ? AND status NOT IN ('refunded', 'cancelled')", [refund.order_id]);
    const full = Number(left[0].c) === 0;
    await conn.query('UPDATE orders SET status = ? WHERE id = ?', [full ? 'refunded' : 'partially_refunded', refund.order_id]);
    if (full) await conn.query("UPDATE payments SET status = 'refunded' WHERE order_id = ? AND status = 'successful'", [refund.order_id]);
    await syncInventory(conn, refund.event_id);
    await conn.commit();
    info = { refund, ticket };
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
  await notify(info.refund.user_id, {
    type: 'refund', title: 'Refund processed',
    message: `Your refund of KSh ${Number(info.refund.amount).toLocaleString('en-KE')} for ticket ${info.ticket.ticket_code} has been processed. The ticket is no longer valid.`,
    link: 'dashboard.html'
  }, { sms: true });
  await processWaitlist(info.refund.event_id);
  return info;
}

module.exports = { eligibility, processRefund };
