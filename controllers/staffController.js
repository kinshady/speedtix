// Event Staff: assigned events, QR scanning, manual check-in. Staff never see financial data.
const db = require('../config/database');
const { ah, HttpError, bad, notFound, forbidden, str, intOr } = require('../utils/http');
const { TICKET_SELECT } = require('../services/ticketData');

// Staff may only operate events assigned to them; organizers may operate their own events (optional per permission matrix).
async function operable(user, eventId) {
  const id = Number(eventId);
  if (!Number.isInteger(id)) throw notFound('Event not found.');
  const [rows] = await db.query(
    `SELECT e.id, e.title, e.slug, e.status, e.event_date, e.event_time, e.end_time, e.location, e.organizer_id, e.image_sm, e.image, e.image_alt, v.name AS venue_name
     FROM events e LEFT JOIN venues v ON v.id = e.venue_id WHERE e.id = ?`, [id]
  );
  const ev = rows[0];
  if (!ev) throw notFound('Event not found.');
  if (user.role === 'staff') {
    const [a] = await db.query('SELECT es.id, es.gate_id, g.name AS gate_name FROM event_staff es LEFT JOIN gates g ON g.id = es.gate_id WHERE es.event_id = ? AND es.staff_id = ?', [id, user.id]);
    if (!a[0]) throw forbidden();
    return { ev, assignment: a[0] };
  }
  if (user.role === 'organizer' && ev.organizer_id === user.id) return { ev, assignment: null };
  throw forbidden();
}

async function stats(eventId) {
  const [[s]] = await db.query(
    `SELECT COALESCE(SUM(CASE WHEN status IN ('valid','used') THEN quantity END),0) AS expected,
            COALESCE(SUM(CASE WHEN status = 'used' THEN quantity END),0) AS checked_in
     FROM tickets WHERE event_id = ?`, [eventId]
  ).then((r) => [[r[0][0]]]);
  const [byGate] = await db.query(
    `SELECT COALESCE(g.name, 'No gate') AS gate, COUNT(*) AS n FROM check_ins c LEFT JOIN gates g ON g.id = c.gate_id
     WHERE c.event_id = ? AND c.result = 'valid' GROUP BY gate`, [eventId]
  );
  const expected = Number(s.expected), checked = Number(s.checked_in);
  return { expected, checked_in: checked, remaining: Math.max(0, expected - checked), by_gate: byGate.map((g) => ({ gate: g.gate, count: Number(g.n) })) };
}

// GET /api/staff/events
// Staff see EVERY published event (so they know what is on), but can only work on (scan / check in) the events
// they are assigned to. For events they are not assigned to they only get the public details - no attendee numbers.
exports.myEvents = ah(async (req, res) => {
  const u = req.session.user;
  const [events] = u.role === 'staff'
    ? await db.query(
      `SELECT e.id, e.title, e.slug, e.status, e.event_date, e.event_time, e.location, e.image_sm, e.image, e.image_alt,
              es.id AS assignment_id, g.name AS gate_name
       FROM events e
       LEFT JOIN event_staff es ON es.event_id = e.id AND es.staff_id = ?
       LEFT JOIN gates g ON g.id = es.gate_id
       WHERE e.status = 'published' OR (e.status = 'completed' AND es.id IS NOT NULL)
       ORDER BY (es.id IS NULL) ASC, e.event_date ASC, e.event_time ASC`, [u.id])
    : await db.query(
      `SELECT e.id, e.title, e.slug, e.status, e.event_date, e.event_time, e.location, e.image_sm, e.image, e.image_alt, NULL AS assignment_id, NULL AS gate_name
       FROM events e WHERE e.organizer_id = ? AND e.status IN ('published','completed') ORDER BY e.event_date DESC`, [u.id]);
  const out = [];
  for (const e of events) {
    const assigned = u.role !== 'staff' || !!e.assignment_id;
    if (!assigned) { out.push({ ...e, assigned: false, expected: null, checked_in: null, remaining: null, sessions: [] }); continue; }
    const s = await stats(e.id);
    let sessions = [];
    if (e.assignment_id) {
      [sessions] = await db.query(
        'SELECT s.id, s.title, s.start_time, s.end_time, s.room FROM event_staff_sessions ess JOIN event_sessions s ON s.id = ess.session_id WHERE ess.event_staff_id = ? ORDER BY s.start_time', [e.assignment_id]
      );
    }
    out.push({ ...e, assigned: true, expected: s.expected, checked_in: s.checked_in, remaining: s.remaining, sessions });
  }
  res.json({ events: out });
});

// GET /api/staff/events/:id
exports.eventDetail = ah(async (req, res) => {
  const { ev, assignment } = await operable(req.session.user, req.params.id);
  const [gates] = await db.query('SELECT id, name FROM gates WHERE event_id = ? ORDER BY id', [ev.id]);
  const [scans] = await db.query(
    `SELECT c.id, c.result, c.method, c.scanned_at, t.ticket_code, t.attendee_name, tt.name AS ticket_type_name, g.name AS gate_name
     FROM check_ins c LEFT JOIN tickets t ON t.id = c.ticket_id LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id LEFT JOIN gates g ON g.id = c.gate_id
     WHERE c.event_id = ? ORDER BY c.id DESC LIMIT 20`, [ev.id]
  );
  res.json({ event: ev, assignment, gates, stats: await stats(ev.id), recent_scans: scans });
});

// Writes the check-in log entry (including failed attempts)
async function logScan(eventId, ticketId, staffId, gateId, result, method, code, note) {
  await db.query(
    'INSERT INTO check_ins (ticket_id, event_id, staff_id, gate_id, result, method, code_scanned, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [ticketId || null, eventId, staffId, gateId || null, result, method, code ? String(code).slice(0, 120) : null, note || null]
  );
}

async function resolveGate(ev, gateId) {
  const g = gateId ? Number(gateId) : null;
  if (!g) return null;
  const [rows] = await db.query('SELECT id FROM gates WHERE id = ? AND event_id = ?', [g, ev.id]);
  if (!rows[0]) throw bad('That gate does not belong to this event.');
  return g;
}

// Atomic check-in: only one request can flip valid -> used, so a ticket can never be admitted twice (even across gates).
async function doCheckIn(ev, ticket, user, gateId, method, code) {
  const [r] = await db.query(
    "UPDATE tickets SET status = 'used', checked_in_at = NOW(), checked_in_by = ?, gate_id = ? WHERE id = ? AND status = 'valid'",
    [user.id, gateId, ticket.id]
  );
  if (r.affectedRows === 1) {
    await logScan(ev.id, ticket.id, user.id, gateId, 'valid', method, code);
    return { result: 'valid' };
  }
  const [prev] = await db.query(
    `SELECT t.checked_in_at, g.name AS gate_name, u.full_name AS staff_name FROM tickets t LEFT JOIN gates g ON g.id = t.gate_id LEFT JOIN users u ON u.id = t.checked_in_by WHERE t.id = ?`, [ticket.id]
  );
  await logScan(ev.id, ticket.id, user.id, gateId, 'duplicate', method, code, 'Ticket already used');
  return { result: 'duplicate', previous: prev[0] || null };
}

const ticketCard = (t) => ({
  ticket_code: t.ticket_code, attendee_name: t.attendee_name || t.customer_name, ticket_type_name: t.ticket_type_name || 'General',
  event_title: t.event_title, seat_label: t.seat_label, quantity: t.quantity, access_level: t.access_level
});

// POST /api/staff/scan   { event_id, code, gate_id }
exports.scan = ah(async (req, res) => {
  const user = req.session.user;
  const { ev } = await operable(user, req.body.event_id);
  if (ev.status !== 'published') return res.json({ result: 'invalid', message: 'This event is not open for check-in.' });
  const gateId = await resolveGate(ev, req.body.gate_id);
  const raw = str(req.body.code, 120);
  const m = /^(?:STX|EVH):([A-Z0-9-]{6,30}):([a-f0-9]{32})$/.exec(raw);
  if (!m) {
    await logScan(ev.id, null, user.id, gateId, 'invalid', 'qr', raw, 'Not an SpeedTix QR code');
    return res.json({ result: 'invalid', message: 'This is not an SpeedTix ticket.' });
  }
  const [rows] = await db.query(TICKET_SELECT + ' WHERE t.ticket_code = ?', [m[1]]);
  const t = rows[0];
  if (!t || t.qr_token !== m[2]) {
    await logScan(ev.id, null, user.id, gateId, 'invalid', 'qr', raw, 'Unknown or outdated QR code');
    return res.json({ result: 'invalid', message: 'Ticket not found or this QR code is no longer valid.' });
  }
  if (t.event_id !== ev.id) {
    await logScan(ev.id, t.id, user.id, gateId, 'invalid', 'qr', raw, 'Ticket for another event');
    return res.json({ result: 'invalid', message: `This ticket is for a different event (${t.event_title}).` });
  }
  if (['refunded', 'cancelled'].includes(t.status)) {
    await logScan(ev.id, t.id, user.id, gateId, 'invalid', 'qr', raw, `Ticket ${t.status}`);
    return res.json({ result: 'invalid', message: `This ticket was ${t.status}.`, ticket: ticketCard(t) });
  }
  const out = await doCheckIn(ev, t, user, gateId, 'qr', raw);
  res.json({
    ...out, ticket: ticketCard(t), entry_time: new Date().toISOString(),
    message: out.result === 'valid' ? 'Valid ticket - admit entry.' : 'This ticket has already been used.',
    stats: await stats(ev.id)
  });
});

// POST /api/staff/checkin   { event_id, ticket_id, gate_id }   (manual)
exports.manualCheckin = ah(async (req, res) => {
  const user = req.session.user;
  const { ev } = await operable(user, req.body.event_id);
  if (ev.status !== 'published') throw bad('This event is not open for check-in.');
  const gateId = await resolveGate(ev, req.body.gate_id);
  const [rows] = await db.query(TICKET_SELECT + ' WHERE t.id = ? AND t.event_id = ?', [Number(req.body.ticket_id), ev.id]);
  const t = rows[0];
  if (!t) throw notFound('Ticket not found for this event.');
  if (['refunded', 'cancelled'].includes(t.status)) return res.json({ result: 'invalid', message: `This ticket was ${t.status}.`, ticket: ticketCard(t) });
  const out = await doCheckIn(ev, t, user, gateId, 'manual', t.ticket_code);
  res.json({ ...out, ticket: ticketCard(t), message: out.result === 'valid' ? 'Attendee checked in.' : 'This ticket has already been used.', stats: await stats(ev.id) });
});

// GET /api/staff/events/:id/tickets?q=
exports.searchTickets = ah(async (req, res) => {
  const { ev } = await operable(req.session.user, req.params.id);
  const q = str(req.query.q, 60);
  if (q.length < 2) return res.json({ tickets: [] });
  const like = `%${q}%`;
  const [rows] = await db.query(
    `SELECT t.id, t.ticket_code, t.status, t.attendee_name, t.attendee_email, t.checked_in_at, t.quantity, tt.name AS ticket_type_name, s.label AS seat_label
     FROM tickets t LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id LEFT JOIN seats s ON s.id = t.seat_id
     WHERE t.event_id = ? AND (t.attendee_name LIKE ? OR t.ticket_code LIKE ? OR t.attendee_email LIKE ?) ORDER BY t.attendee_name LIMIT 30`,
    [ev.id, like, like, like]
  );
  res.json({ tickets: rows });
});

// GET /api/staff/events/:id/scans
exports.recentScans = ah(async (req, res) => {
  const { ev } = await operable(req.session.user, req.params.id);
  const [rows] = await db.query(
    `SELECT c.id, c.result, c.method, c.scanned_at, t.ticket_code, t.attendee_name, g.name AS gate_name, u.full_name AS staff_name
     FROM check_ins c LEFT JOIN tickets t ON t.id = c.ticket_id LEFT JOIN gates g ON g.id = c.gate_id LEFT JOIN users u ON u.id = c.staff_id
     WHERE c.event_id = ? ORDER BY c.id DESC LIMIT ?`, [ev.id, Math.min(intOr(req.query.limit, 50), 200)]
  );
  res.json({ scans: rows });
});
