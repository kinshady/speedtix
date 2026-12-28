// Role-scoped reports + export to CSV / Excel / PDF.
const db = require('../config/database');
const { HttpError } = require('../utils/http');
const { parseRange } = require('./analytics');

const col = (key, label) => ({ key, label });

const DEFS = {
  sales: {
    roles: ['super_admin', 'organizer'], title: 'Ticket sales', date: 't.purchase_date', org: 'e.organizer_id',
    sql: `SELECT t.ticket_code, e.title AS event, u.full_name AS customer, tt.name AS ticket_type, t.quantity, t.total_price AS amount, t.purchase_date, t.status
          FROM tickets t JOIN events e ON e.id=t.event_id JOIN users u ON u.id=t.user_id LEFT JOIN ticket_types tt ON tt.id=t.ticket_type_id`,
    columns: [col('ticket_code', 'Ticket ID'), col('event', 'Event'), col('customer', 'Customer'), col('ticket_type', 'Ticket type'), col('quantity', 'Qty'), col('amount', 'Amount (KSh)'), col('purchase_date', 'Date'), col('status', 'Status')]
  },
  revenue: {
    roles: ['super_admin', 'organizer'], title: 'Revenue', date: 'o.paid_at', org: 'e.organizer_id',
    sql: `SELECT o.order_number, e.title AS event, o.buyer_name AS customer, o.subtotal, o.discount_amount AS discount, o.total, o.paid_at, o.status
          FROM orders o JOIN events e ON e.id=o.event_id WHERE o.status IN ('paid','partially_refunded','refunded')`,
    hasWhere: true,
    columns: [col('order_number', 'Order'), col('event', 'Event'), col('customer', 'Customer'), col('subtotal', 'Subtotal'), col('discount', 'Discount'), col('total', 'Total (KSh)'), col('paid_at', 'Paid at'), col('status', 'Status')]
  },
  attendees: {
    roles: ['super_admin', 'organizer'], title: 'Attendees', date: 't.purchase_date', org: 'e.organizer_id',
    sql: `SELECT e.title AS event, t.attendee_name AS name, t.attendee_email AS email, tt.name AS ticket_type, s.label AS seat, t.ticket_code, t.status, t.checked_in_at
          FROM tickets t JOIN events e ON e.id=t.event_id LEFT JOIN ticket_types tt ON tt.id=t.ticket_type_id LEFT JOIN seats s ON s.id=t.seat_id`,
    columns: [col('event', 'Event'), col('name', 'Attendee'), col('email', 'Email'), col('ticket_type', 'Ticket type'), col('seat', 'Seat'), col('ticket_code', 'Ticket ID'), col('status', 'Status'), col('checked_in_at', 'Checked in')]
  },
  checkins: {
    roles: ['super_admin', 'organizer'], title: 'Check-ins', date: 'c.scanned_at', org: 'e.organizer_id',
    sql: `SELECT c.scanned_at, e.title AS event, t.ticket_code, t.attendee_name AS attendee, g.name AS gate, s.full_name AS staff, c.method, c.result
          FROM check_ins c JOIN events e ON e.id=c.event_id LEFT JOIN tickets t ON t.id=c.ticket_id LEFT JOIN gates g ON g.id=c.gate_id LEFT JOIN users s ON s.id=c.staff_id`,
    columns: [col('scanned_at', 'Time'), col('event', 'Event'), col('ticket_code', 'Ticket ID'), col('attendee', 'Attendee'), col('gate', 'Gate'), col('staff', 'Staff'), col('method', 'Method'), col('result', 'Result')]
  },
  refunds: {
    roles: ['super_admin', 'organizer'], title: 'Refunds', date: 'r.created_at', org: 'e.organizer_id',
    sql: `SELECT r.id, e.title AS event, u.full_name AS customer, r.amount, r.status, r.reason, r.created_at
          FROM refunds r JOIN events e ON e.id=r.event_id JOIN users u ON u.id=r.user_id`,
    columns: [col('id', 'Refund #'), col('event', 'Event'), col('customer', 'Customer'), col('amount', 'Amount (KSh)'), col('status', 'Status'), col('reason', 'Reason'), col('created_at', 'Requested')]
  },
  payments: {
    roles: ['super_admin'], title: 'Payments', date: 'p.created_at',
    sql: `SELECT p.id, o.order_number, e.title AS event, o.buyer_name AS customer, p.method, p.amount, p.status, p.created_at
          FROM payments p JOIN orders o ON o.id=p.order_id JOIN events e ON e.id=o.event_id`,
    columns: [col('id', 'Payment #'), col('order_number', 'Order'), col('event', 'Event'), col('customer', 'Customer'), col('method', 'Method'), col('amount', 'Amount (KSh)'), col('status', 'Status'), col('created_at', 'Date')]
  },
  users: {
    roles: ['super_admin'], title: 'Users', date: 'u.created_at',
    sql: `SELECT u.id, u.full_name AS name, u.email, u.role, u.status, u.created_at FROM users u`,
    columns: [col('id', 'ID'), col('name', 'Name'), col('email', 'Email'), col('role', 'Role'), col('status', 'Status'), col('created_at', 'Registered')]
  },
  events: {
    roles: ['super_admin'], title: 'Events', date: 'e.created_at',
    sql: `SELECT e.id, e.title, u.full_name AS organizer, e.category, e.event_date, e.status,
                 (e.total_tickets - e.available_tickets) AS tickets_sold
          FROM events e LEFT JOIN users u ON u.id = e.organizer_id`,
    columns: [col('id', 'ID'), col('title', 'Event'), col('organizer', 'Organizer'), col('category', 'Category'), col('event_date', 'Date'), col('status', 'Status'), col('tickets_sold', 'Tickets sold')]
  },
  purchases: {
    roles: ['attendee'], title: 'My purchases', date: 'o.created_at', user: 'o.user_id',
    sql: `SELECT o.order_number, e.title AS event, o.total, o.status, o.created_at FROM orders o JOIN events e ON e.id=o.event_id`,
    columns: [col('order_number', 'Order'), col('event', 'Event'), col('total', 'Total (KSh)'), col('status', 'Status'), col('created_at', 'Date')]
  },
  payment_history: {
    roles: ['attendee'], title: 'My payments', date: 'p.created_at', user: 'o.user_id',
    sql: `SELECT p.id, o.order_number, e.title AS event, p.method, p.amount, p.status, p.created_at
          FROM payments p JOIN orders o ON o.id=p.order_id JOIN events e ON e.id=o.event_id`,
    columns: [col('id', 'Payment #'), col('order_number', 'Order'), col('event', 'Event'), col('method', 'Method'), col('amount', 'Amount (KSh)'), col('status', 'Status'), col('created_at', 'Date')]
  },
  my_tickets: {
    roles: ['attendee'], title: 'My tickets / attendance history', date: 't.purchase_date', user: 't.user_id',
    sql: `SELECT t.ticket_code, e.title AS event, e.event_date, tt.name AS ticket_type, t.status, t.checked_in_at
          FROM tickets t JOIN events e ON e.id=t.event_id LEFT JOIN ticket_types tt ON tt.id=t.ticket_type_id`,
    columns: [col('ticket_code', 'Ticket ID'), col('event', 'Event'), col('event_date', 'Event date'), col('ticket_type', 'Ticket type'), col('status', 'Status'), col('checked_in_at', 'Attended')]
  }
};

function availableReports(role) {
  return Object.entries(DEFS).filter(([, d]) => d.roles.includes(role)).map(([key, d]) => ({ key, title: d.title }));
}

async function buildReport(user, type, query) {
  const def = DEFS[type];
  if (!def || !def.roles.includes(user.role)) throw new HttpError(403, 'Unauthorized access.');
  const where = [];
  const params = [];
  if (def.org && user.role === 'organizer') { where.push(`${def.org} = ?`); params.push(user.id); }
  if (def.user) { where.push(`${def.user} = ?`); params.push(user.id); }
  if (query.range) {
    const r = parseRange(query);
    where.push(`${def.date} >= ?`, `${def.date} < ?`);
    params.push(r.start, r.end);
  }
  const glue = def.hasWhere ? ' AND ' : ' WHERE ';
  const sql = `${def.sql}${where.length ? glue + where.join(' AND ') : ''} ORDER BY ${def.date} DESC LIMIT 5000`;
  const [rows] = await db.query(sql, params);
  return { title: def.title, columns: def.columns, rows };
}

// ---- exporters ----
const cell = (v) => (v === null || v === undefined ? '' : String(v));

function toCsv(ds) {
  // A leading = + - @ could run as a formula in Excel, so such cells are prefixed with an apostrophe.
  const safe = (v) => { const s = cell(v); return /^[=+\-@]/.test(s) ? `'${s}` : s; };
  const esc = (v) => `"${safe(v).replace(/"/g, '""')}"`;
  const lines = [ds.columns.map((c) => esc(c.label)).join(',')];
  ds.rows.forEach((r) => lines.push(ds.columns.map((c) => esc(r[c.key])).join(',')));
  return '\ufeff' + lines.join('\r\n');
}

async function toXlsx(ds) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(ds.title.slice(0, 30));
  ws.columns = ds.columns.map((c) => ({ header: c.label, key: c.key, width: Math.max(14, c.label.length + 4) }));
  ds.rows.forEach((r) => ws.addRow(ds.columns.reduce((o, c) => { o[c.key] = r[c.key] instanceof Date ? r[c.key] : cell(r[c.key]); return o; }, {})));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF007624' } };
  return wb.xlsx.writeBuffer();
}

function toPdf(ds) {
  const PDFDocument = require('pdfkit');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const W = doc.page.width - 60;
    const colW = W / ds.columns.length;
    doc.fillColor('#007624').font('Helvetica-Bold').fontSize(16).text(`SpeedTix - ${ds.title}`);
    doc.fillColor('#667085').font('Helvetica').fontSize(8).text(`Generated ${new Date().toLocaleString('en-GB')} - ${ds.rows.length} row(s)`);
    let y = doc.y + 10;
    const header = () => {
      doc.rect(30, y, W, 18).fill('#007624');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7);
      ds.columns.forEach((c, i) => doc.text(c.label, 34 + i * colW, y + 5, { width: colW - 6, height: 10, ellipsis: true }));
      y += 20;
    };
    header();
    doc.font('Helvetica').fontSize(7);
    ds.rows.forEach((r, n) => {
      if (y > doc.page.height - 50) { doc.addPage(); y = 30; header(); doc.font('Helvetica').fontSize(7); }
      if (n % 2) doc.rect(30, y - 2, W, 14).fill('#F4F7F4');
      doc.fillColor('#222222');
      ds.columns.forEach((c, i) => doc.text(cell(r[c.key]), 34 + i * colW, y, { width: colW - 6, height: 10, ellipsis: true }));
      y += 14;
    });
    doc.end();
  });
}

module.exports = { availableReports, buildReport, toCsv, toXlsx, toPdf };
