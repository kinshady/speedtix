// Ticket queries + QR image + PDF ticket generation.
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');
const sharp = require('sharp');
const fs = require('fs');
const db = require('../config/database');
const images = require('./images');
const { qrPayload } = require('./inventory');

const TICKET_SELECT = `
  SELECT t.id, t.user_id, t.event_id, t.ticket_code, t.quantity, t.total_price, t.purchase_date, t.status,
         t.attendee_name, t.attendee_email, t.checked_in_at, t.order_id, t.seat_id, t.ticket_type_id, t.qr_token,
         e.title AS event_title, e.slug AS event_slug, e.event_date, e.event_time, e.end_date, e.end_time,
         e.location, e.image, e.image_sm, e.image_lg, e.image_alt, e.organizer_id, e.status AS event_status,
         e.refundable, e.refund_days_before, e.refund_policy, e.event_type,
         tt.name AS ticket_type_name, tt.access_level,
         s.label AS seat_label, z.name AS zone_name,
         u.full_name AS customer_name, u.email AS customer_email,
         v.name AS venue_name, v.address AS venue_address, v.city AS venue_city
  FROM tickets t
  JOIN events e ON e.id = t.event_id
  JOIN users u ON u.id = t.user_id
  LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id
  LEFT JOIN seats s ON s.id = t.seat_id
  LEFT JOIN seating_zones z ON z.id = s.zone_id
  LEFT JOIN venues v ON v.id = e.venue_id`;

async function loadTicket(id) {
  const [rows] = await db.query(TICKET_SELECT + ' WHERE t.id = ?', [id]);
  return rows[0] || null;
}

// Never send qr_token to the browser - only the server turns it into a QR image.
function publicTicket(t) {
  if (!t) return t;
  const { qr_token, ...rest } = t;
  return rest;
}

function qrBuffer(ticket) {
  return QRCode.toBuffer(qrPayload(ticket), { type: 'png', width: 360, margin: 1, errorCorrectionLevel: 'M' });
}

async function eventImageJpeg(ticket) {
  const file = images.localPath(ticket.image_lg || ticket.image_sm || ticket.image);
  if (!file || !fs.existsSync(file)) return null;
  try {
    return await sharp(file).resize(840, 340, { fit: 'cover' }).jpeg({ quality: 85 }).toBuffer();
  } catch (e) {
    return null;
  }
}

async function ticketPdf(ticket) {
  const [qr, banner] = await Promise.all([qrBuffer(ticket), eventImageJpeg(ticket)]);
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A5', margin: 0 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width;
    doc.rect(0, 0, W, 64).fill('#007624');
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(20).text('SPEEDTIX', 0, 16, { align: 'center', characterSpacing: 4 });
    doc.fillColor('#D2AC67').fontSize(9).text('DIGITAL EVENT TICKET', 0, 42, { align: 'center', characterSpacing: 2 });
    let y = 64;
    if (banner) { doc.image(banner, 0, y, { width: W, height: 170 }); y += 170; }
    y += 16;

    doc.fillColor('#007624').font('Helvetica-Bold').fontSize(16).text(ticket.event_title, 28, y, { width: W - 56 });
    y = doc.y + 8;
    const rows = [
      ['Attendee', ticket.attendee_name || ticket.customer_name],
      ['Ticket type', ticket.ticket_type_name || 'General'],
      ['Date', String(ticket.event_date || '').slice(0, 10)],
      ['Time', String(ticket.event_time || '').slice(0, 5)],
      ['Venue', ticket.venue_name || ticket.location || '-'],
      ['Seat', ticket.seat_label || (ticket.quantity > 1 ? `General (x${ticket.quantity})` : 'General admission')],
      ['Ticket ID', ticket.ticket_code],
      ['Status', String(ticket.status).toUpperCase()]
    ];
    doc.fontSize(9);
    rows.forEach(([k, v]) => {
      doc.fillColor('#667085').font('Helvetica').text(k.toUpperCase(), 28, y, { width: 90 });
      doc.fillColor('#222222').font('Helvetica-Bold').text(String(v), 120, y, { width: 150 });
      y += 18;
    });
    doc.image(qr, W - 150, 64 + (banner ? 170 : 0) + 70, { width: 120 });
    doc.fillColor('#667085').font('Helvetica').fontSize(7).text('Scan at the entrance', W - 150, 64 + (banner ? 170 : 0) + 192, { width: 120, align: 'center' });
    doc.rect(0, doc.page.height - 34, W, 34).fill('#007624');
    doc.fillColor('#FFFFFF').fontSize(8).text('Present this ticket (printed or on your phone). One entry per ticket.', 0, doc.page.height - 22, { align: 'center' });
    doc.end();
  });
}

module.exports = { TICKET_SELECT, loadTicket, publicTicket, qrBuffer, ticketPdf };
