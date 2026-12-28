// Public event discovery + event details + favorites, reviews, waitlist and the event assistant.
const db = require('../config/database');
const { ah, HttpError, bad, notFound, str, intOr } = require('../utils/http');
const { EVENT_CARD_COLS, shapeEvent } = require('../services/eventShape');
const { effectivePrice } = require('../services/pricing');
const { syncInventory } = require('../services/inventory');
const { processWaitlist } = require('../services/orders');
const { notify } = require('../services/notify');
const ai = require('../services/ai');

// ---------------- GET /api/events ----------------
exports.listEvents = ah(async (req, res) => {
  const q = req.query;
  const where = ["e.status = 'published'"];
  const params = [];

  if (q.include_past !== '1') where.push('COALESCE(e.end_date, e.event_date) >= CURDATE()');
  const text = str(q.q || q.search, 100);
  if (text) {
    const like = `%${text}%`;
    where.push('(e.title LIKE ? OR e.description LIKE ? OR e.location LIKE ? OR v.city LIKE ? OR e.category LIKE ?)');
    params.push(like, like, like, like, like);
  }
  if (q.category) { where.push('e.category = ?'); params.push(str(q.category, 60)); }
  if (q.city) { where.push('(v.city LIKE ? OR e.location LIKE ?)'); params.push(`%${str(q.city, 80)}%`, `%${str(q.city, 80)}%`); }
  if (q.date) { where.push('e.event_date = ?'); params.push(str(q.date, 10)); }
  if (q.from) { where.push('e.event_date >= ?'); params.push(str(q.from, 10)); }
  if (q.to) { where.push('e.event_date <= ?'); params.push(str(q.to, 10)); }
  if (q.price_min !== undefined && q.price_min !== '') { where.push('e.ticket_price >= ?'); params.push(Number(q.price_min) || 0); }
  if (q.price_max !== undefined && q.price_max !== '') { where.push('e.ticket_price <= ?'); params.push(Number(q.price_max) || 0); }
  if (['physical', 'virtual', 'hybrid'].includes(q.format)) { where.push('e.event_type = ?'); params.push(q.format); }
  if (q.kind) { where.push('e.event_kind = ?'); params.push(str(q.kind, 40)); }
  if (q.organizer && Number.isInteger(Number(q.organizer))) { where.push('e.organizer_id = ?'); params.push(Number(q.organizer)); }

  const orderBy = {
    popular: '(e.total_tickets - e.available_tickets) DESC, e.event_date ASC',
    newest: 'e.created_at DESC',
    price_asc: 'e.ticket_price ASC, e.event_date ASC',
    price_desc: 'e.ticket_price DESC, e.event_date ASC',
    date: 'e.event_date ASC, e.event_time ASC'
  }[q.sort] || 'e.event_date ASC, e.event_time ASC';

  const limit = Math.min(Math.max(intOr(q.limit, 12), 1), 50);
  const page = Math.max(intOr(q.page, 1), 1);
  const user = req.session.user;
  const favSelect = user ? ', (f.user_id IS NOT NULL) AS is_favorite' : ', 0 AS is_favorite';
  const favJoin = user ? 'LEFT JOIN favorites f ON f.event_id = e.id AND f.user_id = ?' : '';
  const base = `FROM events e LEFT JOIN venues v ON v.id = e.venue_id LEFT JOIN users u ON u.id = e.organizer_id ${favJoin} WHERE ${where.join(' AND ')}`;
  const baseParams = user ? [user.id, ...params] : params;

  const [[count]] = await db.query(`SELECT COUNT(*) AS n ${base}`, baseParams).then((r) => [[r[0][0]]]);
  const [rows] = await db.query(
    `SELECT ${EVENT_CARD_COLS}${favSelect} ${base} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    [...baseParams, limit, (page - 1) * limit]
  );
  res.json({ events: rows.map(shapeEvent), page, pages: Math.max(1, Math.ceil(count.n / limit)), total: Number(count.n) });
});

// ---------------- GET /api/events/:idOrSlug ----------------
exports.getEvent = ah(async (req, res) => {
  const key = String(req.params.id);
  const numeric = /^\d+$/.test(key);
  const [rows] = await db.query(
    `SELECT e.*, v.name AS venue_name, v.address AS venue_address, v.city AS venue_city, v.country AS venue_country,
            v.latitude, v.longitude, v.capacity AS venue_capacity, v.parking_info, v.facilities,
            u.full_name AS organizer_name, u.organization AS organizer_org, u.organization_info AS organizer_info, u.profile_photo AS organizer_photo,
            (COALESCE(e.end_date, e.event_date) < CURDATE()) AS is_past
     FROM events e LEFT JOIN venues v ON v.id = e.venue_id LEFT JOIN users u ON u.id = e.organizer_id
     WHERE ${numeric ? 'e.id = ?' : 'e.slug = ?'}`, [key]
  );
  const ev = rows[0];
  if (!ev) throw notFound('Event not found.');
  const user = req.session.user;
  const owner = user && (user.role === 'super_admin' || user.id === ev.organizer_id);
  if (!['published', 'completed', 'cancelled'].includes(ev.status) && !owner) throw notFound('Event not found.');
  if (ev.status === 'published') db.query('UPDATE events SET views = views + 1 WHERE id = ?', [ev.id]).catch(() => {});

  const [types] = await db.query(
    `SELECT *, (sales_start IS NULL OR sales_start <= NOW()) AS started, (sales_end IS NULL OR sales_end >= NOW()) AS not_ended
     FROM ticket_types WHERE event_id = ? ${owner ? '' : "AND status = 'active'"} ORDER BY sort_order, id`, [ev.id]
  );
  const ticket_types = types.map((t) => ({
    id: t.id, name: t.name, description: t.description, access_level: t.access_level, status: t.status,
    price: Number(t.price), unit_price: effectivePrice(t), quantity_available: t.quantity_available, quantity_total: t.quantity_total,
    max_per_attendee: t.max_per_attendee, sales_start: t.sales_start, sales_end: t.sales_end,
    group_min_qty: t.group_min_qty, group_discount_pct: t.group_discount_pct,
    dynamic_pricing: !!(t.dynamic_threshold_pct && t.dynamic_increase_pct),
    sold_out: t.quantity_available <= 0,
    on_sale: t.status === 'active' && !!t.started && !!t.not_ended && ev.status === 'published' && !ev.is_past
  }));
  const [sessions] = await db.query('SELECT * FROM event_sessions WHERE event_id = ? ORDER BY session_date, start_time', [ev.id]);
  const [gallery] = await db.query('SELECT id, path_lg, path_md, path_sm, alt_text, is_cover FROM event_images WHERE event_id = ? ORDER BY is_cover DESC, sort_order, id', [ev.id]);
  const [[sum]] = await db.query(
    `SELECT COUNT(*) AS n, AVG(overall) AS overall, AVG(event_rating) AS event_rating, AVG(venue_rating) AS venue_rating, AVG(organization_rating) AS organization_rating
     FROM reviews WHERE event_id = ?`, [ev.id]
  ).then((r) => [[r[0][0]]]);
  const [reviews] = await db.query(
    `SELECT r.overall, r.event_rating, r.venue_rating, r.organization_rating, r.comment, r.created_at, u.full_name
     FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.event_id = ? ORDER BY r.created_at DESC LIMIT 20`, [ev.id]
  );

  let is_favorite = false, can_review = false, has_reviewed = false, waitlist = [];
  if (user) {
    const [f] = await db.query('SELECT 1 FROM favorites WHERE user_id = ? AND event_id = ?', [user.id, ev.id]);
    is_favorite = f.length > 0;
    const [att] = await db.query("SELECT 1 FROM tickets WHERE user_id = ? AND event_id = ? AND status = 'used' LIMIT 1", [user.id, ev.id]);
    const [rev] = await db.query('SELECT 1 FROM reviews WHERE user_id = ? AND event_id = ?', [user.id, ev.id]);
    has_reviewed = rev.length > 0;
    can_review = att.length > 0 && !has_reviewed;
    const [wl] = await db.query("SELECT id, ticket_type_id, quantity, status, expires_at FROM waitlists WHERE user_id = ? AND event_id = ? AND status IN ('waiting','notified')", [user.id, ev.id]);
    waitlist = wl;
  }

  const { terms, ...rest } = ev; // eslint-disable-line no-unused-vars
  res.json({
    event: shapeEvent({ ...rest, terms }),
    ticket_types, sessions, images: gallery,
    review_summary: { count: Number(sum.n), overall: sum.overall && Number(sum.overall), event: sum.event_rating && Number(sum.event_rating), venue: sum.venue_rating && Number(sum.venue_rating), organization: sum.organization_rating && Number(sum.organization_rating) },
    reviews, is_favorite, can_review, has_reviewed, waitlist
  });
});

// ---------------- GET /api/events/:id/seats ----------------
exports.getSeats = ah(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw notFound('Event not found.');
  const [ev] = await db.query('SELECT id, has_seating, status FROM events WHERE id = ?', [id]);
  if (!ev[0] || !['published', 'completed'].includes(ev[0].status)) throw notFound('Event not found.');
  if (!ev[0].has_seating) return res.json({ has_seating: false, zones: [] });

  const [zones] = await db.query(
    `SELECT z.id, z.name, z.zone_type, z.rows_count, z.seats_per_row, z.ticket_type_id, tt.name AS ticket_type_name,
            tt.price, tt.quantity_total, tt.quantity_available, tt.dynamic_threshold_pct, tt.dynamic_increase_pct, tt.status AS type_status
     FROM seating_zones z JOIN ticket_types tt ON tt.id = z.ticket_type_id WHERE z.event_id = ? ORDER BY z.sort_order, z.id`, [id]
  );
  const [seats] = await db.query(
    `SELECT s.id, s.zone_id, s.label, s.row_label, s.seat_number, s.status,
            (SELECT l.user_id FROM seat_locks l WHERE l.seat_id = s.id AND l.expires_at > NOW() LIMIT 1) AS lock_user
     FROM seats s WHERE s.event_id = ? ORDER BY s.id`, [id]
  );
  const me = req.session.user ? req.session.user.id : null;
  const byZone = new Map();
  seats.forEach((s) => {
    let status = 'available';
    if (s.status === 'sold') status = 'sold';
    else if (s.status === 'blocked') status = 'blocked';
    else if (s.lock_user) status = s.lock_user === me ? 'mine' : 'reserved';
    if (!byZone.has(s.zone_id)) byZone.set(s.zone_id, []);
    byZone.get(s.zone_id).push({ id: s.id, label: s.label, row: s.row_label, number: s.seat_number, status });
  });
  res.json({
    has_seating: true,
    zones: zones.map((z) => ({
      id: z.id, name: z.name, zone_type: z.zone_type, ticket_type_id: z.ticket_type_id, ticket_type_name: z.ticket_type_name,
      price: effectivePrice(z), on_sale: z.type_status === 'active', seats: byZone.get(z.id) || []
    }))
  });
});

// ---------------- categories + recommendations ----------------
exports.listCategories = ah(async (req, res) => {
  const [rows] = await db.query(
    `SELECT c.name, c.slug, c.icon, COUNT(e.id) AS events FROM categories c
     LEFT JOIN events e ON e.category = c.name AND e.status = 'published' AND COALESCE(e.end_date, e.event_date) >= CURDATE()
     GROUP BY c.id, c.name, c.slug, c.icon ORDER BY c.id`
  );
  res.json({ categories: rows.map((r) => ({ ...r, events: Number(r.events) })) });
});

exports.recommended = ah(async (req, res) => {
  res.json({ events: await ai.recommend(req.session.user || null, Math.min(intOr(req.query.limit, 8), 20)) });
});

// ---------------- favorites ----------------
exports.addFavorite = ah(async (req, res) => {
  const id = Number(req.params.eventId);
  const [ev] = await db.query("SELECT id FROM events WHERE id = ? AND status IN ('published','completed')", [id]);
  if (!ev[0]) throw notFound('Event not found.');
  await db.query('INSERT IGNORE INTO favorites (user_id, event_id) VALUES (?, ?)', [req.session.user.id, id]);
  res.json({ message: 'Event saved to your favorites.', is_favorite: true });
});

exports.removeFavorite = ah(async (req, res) => {
  await db.query('DELETE FROM favorites WHERE user_id = ? AND event_id = ?', [req.session.user.id, Number(req.params.eventId)]);
  res.json({ message: 'Removed from favorites.', is_favorite: false });
});

exports.listFavorites = ah(async (req, res) => {
  const [rows] = await db.query(
    `SELECT ${EVENT_CARD_COLS}, 1 AS is_favorite FROM favorites f JOIN events e ON e.id = f.event_id
     LEFT JOIN venues v ON v.id = e.venue_id LEFT JOIN users u ON u.id = e.organizer_id WHERE f.user_id = ? ORDER BY f.created_at DESC`,
    [req.session.user.id]
  );
  res.json({ events: rows.map(shapeEvent) });
});

// ---------------- reviews ----------------
exports.createReview = ah(async (req, res) => {
  const id = Number(req.params.id);
  const user = req.session.user;
  const [evs] = await db.query('SELECT id, title, organizer_id, event_date, status FROM events WHERE id = ?', [id]);
  const ev = evs[0];
  if (!ev) throw notFound('Event not found.');
  const [att] = await db.query("SELECT 1 FROM tickets WHERE user_id = ? AND event_id = ? AND status = 'used' LIMIT 1", [user.id, id]);
  if (!att.length) throw new HttpError(403, 'Only attendees who were checked in at this event can review it.');
  const rating = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 5) throw bad('Ratings must be between 1 and 5 stars.'); return n; };
  const overall = rating(req.body.overall), eventR = rating(req.body.event_rating), venueR = rating(req.body.venue_rating), orgR = rating(req.body.organization_rating);
  const comment = str(req.body.comment, 1000);
  try {
    await db.query(
      'INSERT INTO reviews (event_id, user_id, overall, event_rating, venue_rating, organization_rating, comment) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, user.id, overall, eventR, venueR, orgR, comment || null]
    );
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'You have already reviewed this event.');
    throw e;
  }
  if (ev.organizer_id) await notify(ev.organizer_id, { type: 'review', title: 'New review', message: `${user.full_name} rated "${ev.title}" ${overall}/5.`, link: 'organizer.html' }, { email: false });
  res.status(201).json({ message: 'Thank you for your review!' });
});

// ---------------- waitlist ----------------
exports.joinWaitlist = ah(async (req, res) => {
  const eventId = Number(req.params.id);
  const typeId = Number(req.body.ticket_type_id);
  const qty = intOr(req.body.quantity, 1);
  if (qty < 1 || qty > 10) throw bad('Quantity must be between 1 and 10.');
  const [types] = await db.query(
    "SELECT t.*, e.has_seating FROM ticket_types t JOIN events e ON e.id = t.event_id WHERE t.id = ? AND t.event_id = ? AND e.status = 'published'", [typeId, eventId]
  );
  const t = types[0];
  if (!t) throw notFound('Ticket type not found.');
  if (t.has_seating) throw bad('Waitlists are not available for events with assigned seating.');
  if (t.quantity_available > 0) throw bad('Tickets are still available - you can buy them now.');
  const [dup] = await db.query("SELECT id FROM waitlists WHERE user_id = ? AND ticket_type_id = ? AND status IN ('waiting','notified')", [req.session.user.id, typeId]);
  if (dup.length) throw new HttpError(409, 'You are already on the waitlist for this ticket.');
  await db.query('INSERT INTO waitlists (event_id, ticket_type_id, user_id, quantity) VALUES (?, ?, ?, ?)', [eventId, typeId, req.session.user.id, qty]);
  res.status(201).json({ message: "You're on the waitlist. We'll notify you if tickets become available." });
});

exports.leaveWaitlist = ah(async (req, res) => {
  const id = Number(req.params.id);
  const [rows] = await db.query("SELECT * FROM waitlists WHERE id = ? AND user_id = ? AND status IN ('waiting','notified')", [id, req.session.user.id]);
  const w = rows[0];
  if (!w) throw notFound('Waitlist entry not found.');
  await db.query("UPDATE waitlists SET status = 'cancelled' WHERE id = ?", [id]);
  if (w.status === 'notified') {
    await db.query('UPDATE ticket_types SET quantity_available = quantity_available + ? WHERE id = ?', [w.quantity, w.ticket_type_id]);
    const conn = await db.getConnection();
    try { await syncInventory(conn, w.event_id); } finally { conn.release(); }
    await processWaitlist(w.event_id);
  }
  res.json({ message: 'You have left the waitlist.' });
});

// ---------------- event assistant ----------------
exports.askAssistant = ah(async (req, res) => {
  const id = Number(req.params.id);
  const question = str(req.body.question, 300);
  if (question.length < 2) throw bad('Please type a question.');
  const [rows] = await db.query(
    `SELECT e.*, v.name AS venue_name, v.city AS venue_city, v.parking_info FROM events e LEFT JOIN venues v ON v.id = e.venue_id
     WHERE e.id = ? AND e.status IN ('published','completed')`, [id]
  );
  if (!rows[0]) throw notFound('Event not found.');
  const [types] = await db.query("SELECT * FROM ticket_types WHERE event_id = ? AND status = 'active' ORDER BY sort_order, id", [id]);
  const [sessions] = await db.query('SELECT * FROM event_sessions WHERE event_id = ? ORDER BY session_date, start_time', [id]);
  res.json({ answer: await ai.answerQuestion(rows[0], types, sessions, question) });
});

// ---------------- v1 compatibility: POST/PUT/DELETE /api/events ----------------
// The old "simple event" payload still works: it creates/updates an event with one "General Admission" ticket type.
exports.legacyCreate = ah(async (req, res) => {
  const { uniqueSlug } = require('../services/slug');
  const settings = require('../services/settings');
  const b = req.body;
  const title = str(b.title, 150), description = str(b.description, 5000), category = str(b.category, 60);
  const location = str(b.location, 200), date = str(b.event_date, 10), time = str(b.event_time, 8);
  const price = Number(b.ticket_price), total = Number(b.total_tickets);
  if (!title || !description || !category || !location || !date || !time) throw bad('Please fill in all required fields.');
  if (!Number.isFinite(price) || price < 0) throw bad('Ticket price must be a valid number (0 or more).');
  if (!Number.isInteger(total) || total < 1) throw bad('Total tickets must be a whole number of at least 1.');
  const user = req.session.user;
  const approval = user.role === 'organizer' && (await settings.get('require_event_approval')) === '1';
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [v] = await conn.query('INSERT INTO venues (organizer_id, name, address, city) VALUES (?, ?, ?, ?)', [user.id, location, location, location.split(',').pop().trim()]);
    const slug = await uniqueSlug(conn, title);
    const [e] = await conn.query(
      `INSERT INTO events (organizer_id, venue_id, slug, title, description, category, location, event_date, event_time, end_date, end_time,
                           ticket_price, total_tickets, available_tickets, image, status, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '23:59:00', ?, 0, 0, ?, ?, ?)`,
      [user.id, v.insertId, slug, title, description, category, location, date, time, date, price, str(b.image, 500), approval ? 'pending' : 'published', approval ? null : new Date()]
    );
    await conn.query(
      "INSERT INTO ticket_types (event_id, name, price, quantity_total, quantity_available, access_level) VALUES (?, 'General Admission', ?, ?, ?, 'general')",
      [e.insertId, price, total, total]
    );
    await syncInventory(conn, e.insertId);
    await conn.commit();
    res.status(201).json({ message: 'Event created successfully.', id: e.insertId });
  } catch (err) { await conn.rollback().catch(() => {}); throw err; } finally { conn.release(); }
});

exports.legacyUpdate = ah(async (req, res) => {
  const id = Number(req.params.id);
  const user = req.session.user;
  const [rows] = await db.query('SELECT * FROM events WHERE id = ?', [id]);
  const ev = rows[0];
  if (!ev) throw notFound('Event not found.');
  if (user.role !== 'super_admin' && ev.organizer_id !== user.id) throw new HttpError(403, 'Unauthorized access.');
  const b = req.body;
  const price = Number(b.ticket_price), total = Number(b.total_tickets);
  if (!str(b.title) || !str(b.description) || !str(b.category) || !str(b.location) || !str(b.event_date) || !str(b.event_time)) throw bad('Please fill in all required fields.');
  if (!Number.isFinite(price) || price < 0) throw bad('Ticket price must be a valid number (0 or more).');
  const sold = ev.total_tickets - ev.available_tickets;
  if (!Number.isInteger(total) || total < Math.max(1, sold)) throw bad(`Total tickets cannot be less than the tickets already sold (${sold}).`);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      'UPDATE events SET title = ?, description = ?, category = ?, location = ?, event_date = ?, event_time = ?, image = ? WHERE id = ?',
      [str(b.title, 150), str(b.description, 5000), str(b.category, 60), str(b.location, 200), str(b.event_date, 10), str(b.event_time, 8), str(b.image, 500) || ev.image, id]
    );
    const [t] = await conn.query('SELECT id, quantity_total, quantity_available FROM ticket_types WHERE event_id = ? ORDER BY id LIMIT 1 FOR UPDATE', [id]);
    if (t[0]) {
      const delta = total - t[0].quantity_total;
      await conn.query('UPDATE ticket_types SET price = ?, quantity_total = ?, quantity_available = quantity_available + ? WHERE id = ?', [price, total, delta, t[0].id]);
    }
    await syncInventory(conn, id);
    await conn.commit();
  } catch (err) { await conn.rollback().catch(() => {}); throw err; } finally { conn.release(); }
  res.json({ message: 'Event updated successfully.' });
});
