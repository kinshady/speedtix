// Inventory + code generation helpers shared by checkout, refunds and organizer tools.
const crypto = require('crypto');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no confusing characters (0/O, 1/I)

function genTicketCode() {
  const bytes = crypto.randomBytes(5);
  let part = '';
  for (const b of bytes) part += CODE_CHARS[b % CODE_CHARS.length];
  return `STX-${new Date().getFullYear()}-${part}`;
}

function genOrderNumber() {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const bytes = crypto.randomBytes(4);
  let part = '';
  for (const b of bytes) part += CODE_CHARS[b % CODE_CHARS.length];
  return `ORD-${ymd}-${part}`;
}

const genQrToken = () => crypto.randomBytes(16).toString('hex');

// What is encoded in the QR image. Changing qr_token (transfer / refund) instantly invalidates old QR codes.
const qrPayload = (ticket) => `STX:${ticket.ticket_code}:${ticket.qr_token}`;

// Keeps the cached summary columns on "events" (price / total / available) in step with ticket_types.
async function syncInventory(conn, eventId) {
  await conn.query(
    `UPDATE events SET
       total_tickets = (SELECT COALESCE(SUM(quantity_total), 0) FROM ticket_types WHERE event_id = ?),
       available_tickets = (SELECT COALESCE(SUM(quantity_available), 0) FROM ticket_types WHERE event_id = ? AND status = 'active'),
       ticket_price = (SELECT COALESCE(MIN(price), 0) FROM ticket_types WHERE event_id = ? AND status = 'active')
     WHERE id = ?`,
    [eventId, eventId, eventId, eventId]
  );
}

module.exports = { genTicketCode, genOrderNumber, genQrToken, qrPayload, syncInventory };
