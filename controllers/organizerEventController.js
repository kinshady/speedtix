// Event creation / editing (multi-step), images, publishing, cancelling.
// Organizers can only touch their own events; the Super Admin can manage every event.
const db = require('../config/database');
const { ah, HttpError, bad, notFound, forbidden, str, intOr, numOr, validDate, TIME_RE, EMAIL_RE, PHONE_RE, todayStr, dtStr } = require('../utils/http');
const { uniqueSlug, slugify } = require('../services/slug');
const images = require('../services/images');
const { syncInventory } = require('../services/inventory');
const { releaseAndNotifyWaitlist, processWaitlist } = require('../services/orders');
const { processRefund } = require('../services/refunds');
const { notify, notifyMany, notifyAdmins } = require('../services/notify');
const settings = require('../services/settings');
const { audit } = require('../services/audit');

async function tx(fn) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

async function loadEvent(req, id) {
  const eid = Number(id);
  if (!Number.isInteger(eid)) throw notFound('Event not found.');
  const [rows] = await db.query('SELECT * FROM events WHERE id = ?', [eid]);
  const ev = rows[0];
  if (!ev) throw notFound('Event not found.');
  const u = req.session.user;
  if (u.role !== 'super_admin' && ev.organizer_id !== u.id) throw forbidden();
  return ev;
}

function assertEditable(ev, user) {
  if (['cancelled', 'completed'].includes(ev.status)) throw bad('This event can no longer be edited.');
  if (ev.status === 'suspended' && user.role !== 'super_admin') throw new HttpError(403, 'This event is suspended. Please contact support.');
}

async function notifyChange(ev, title, message) {
  const [holders] = await db.query("SELECT DISTINCT user_id FROM tickets WHERE event_id = ? AND status = 'valid'", [ev.id]);
  const [favs] = await db.query('SELECT user_id FROM favorites WHERE event_id = ?', [ev.id]);
  const [staff] = await db.query('SELECT staff_id FROM event_staff WHERE event_id = ?', [ev.id]);
  const n = { type: 'event_change', title, message, link: `event/${ev.slug}` };
  await notifyMany([...holders.map((h) => h.user_id), ...favs.map((f) => f.user_id)], n, { sms: true });
  await notifyMany(staff.map((s) => s.staff_id), { ...n, link: 'staff.html' }, { email: false });
}

// ---------------------------------------------------------------- list / create / read
async function listWithStats(filters) {
  const where = [];
  const params = [];
  if (filters.organizerId) { where.push('e.organizer_id = ?'); params.push(filters.organizerId); }
  if (filters.status) { where.push('e.status = ?'); params.push(filters.status); }
  if (filters.category) { where.push('e.category = ?'); params.push(filters.category); }
  if (filters.q) { where.push('(e.title LIKE ? OR u.full_name LIKE ?)'); params.push(`%${filters.q}%`, `%${filters.q}%`); }
  const limit = Math.min(Math.max(intOr(filters.limit, 20), 1), 100);
  const page = Math.max(intOr(filters.page, 1), 1);
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const [[count]] = await db.query(`SELECT COUNT(*) AS n FROM events e LEFT JOIN users u ON u.id = e.organizer_id ${W}`, params).then((r) => [[r[0][0]]]);
  const [rows] = await db.query(
    `SELECT e.id, e.slug, e.title, e.status, e.category, e.event_date, e.event_time, e.location, e.image, e.image_sm, e.image_alt,
            e.total_tickets, e.available_tickets, e.organizer_id, e.rejected_reason, u.full_name AS organizer_name,
      (SELECT COALESCE(SUM(t.quantity),0) FROM tickets t WHERE t.event_id = e.id AND t.status IN ('valid','used')) AS sold,
      (SELECT COALESCE(SUM(t.quantity),0) FROM tickets t WHERE t.event_id = e.id AND t.status = 'used') AS checked_in,
      (SELECT COALESCE(SUM(o.total),0) FROM orders o WHERE o.event_id = e.id AND o.status IN ('paid','partially_refunded','refunded')) AS gross,
      (SELECT COALESCE(SUM(r.amount),0) FROM refunds r WHERE r.event_id = e.id AND r.status = 'processed') AS refunded
     FROM events e LEFT JOIN users u ON u.id = e.organizer_id ${W} ORDER BY e.created_at DESC LIMIT ? OFFSET ?`,
    [...params, limit, (page - 1) * limit]
  );
  return {
    events: rows.map((r) => ({ ...r, sold: Number(r.sold), checked_in: Number(r.checked_in), revenue: Number(r.gross) - Number(r.refunded), card_image: r.image_sm || r.image || null })),
    page, pages: Math.max(1, Math.ceil(count.n / limit)), total: Number(count.n)
  };
}
exports.listWithStats = listWithStats;

exports.listMine = ah(async (req, res) => {
  const u = req.session.user;
  res.json(await listWithStats({
    organizerId: u.role === 'super_admin' ? (req.query.organizer ? Number(req.query.organizer) : null) : u.id,
    status: str(req.query.status, 20), category: str(req.query.category, 60), q: str(req.query.q, 100), page: req.query.page, limit: req.query.limit
  }));
});

// POST /api/organizer/events  -> creates the draft (step 1 "Next")
exports.createDraft = ah(async (req, res) => {
  const user = req.session.user;
  const title = str(req.body.title, 150);
  const category = str(req.body.category, 60);
  if (title.length < 3) throw bad('Event name must be at least 3 characters.');
  const [cat] = await db.query('SELECT 1 FROM categories WHERE name = ?', [category]);
  if (!cat.length) throw bad('Please choose a valid category.');
  const id = await tx(async (conn) => {
    const slug = await uniqueSlug(conn, title);
    const [r] = await conn.query(
      `INSERT INTO events (organizer_id, slug, title, description, category, event_kind, status, total_tickets, available_tickets, ticket_price, image)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', 0, 0, 0, '')`,
      [user.id, slug, title, str(req.body.description, 5000), category, str(req.body.event_kind, 40) || null]
    );
    await conn.query("INSERT IGNORE INTO gates (event_id, name) VALUES (?, 'Gate A')", [r.insertId]);
    return r.insertId;
  });
  await audit(req, 'event.create_draft', 'event', id, { title });
  res.status(201).json({ message: 'Draft created.', id });
});

exports.getEditor = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  const [venue] = ev.venue_id ? await db.query('SELECT * FROM venues WHERE id = ?', [ev.venue_id]) : [[]];
  const [types] = await db.query('SELECT * FROM ticket_types WHERE event_id = ? ORDER BY sort_order, id', [ev.id]);
  const [promos] = await db.query('SELECT * FROM promo_codes WHERE event_id = ? ORDER BY id', [ev.id]);
  const [zones] = await db.query(
    `SELECT z.*, (SELECT COUNT(*) FROM seats s WHERE s.zone_id = z.id) AS seat_count,
            (SELECT COUNT(*) FROM seats s WHERE s.zone_id = z.id AND s.status = 'sold') AS sold_count
     FROM seating_zones z WHERE z.event_id = ? ORDER BY z.sort_order, z.id`, [ev.id]
  );
  const [sessions] = await db.query('SELECT * FROM event_sessions WHERE event_id = ? ORDER BY session_date, start_time', [ev.id]);
  const [imgs] = await db.query('SELECT * FROM event_images WHERE event_id = ? ORDER BY is_cover DESC, sort_order, id', [ev.id]);
  const [categories] = await db.query('SELECT name FROM categories ORDER BY id');
  const conn = await db.getConnection();
  let missing;
  try { missing = await missingForPublish(conn, ev); } finally { conn.release(); }
  res.json({ event: ev, venue: venue[0] || null, ticket_types: types, promo_codes: promos, zones, sessions, images: imgs, categories: categories.map((c) => c.name), missing });
});

// ---------------------------------------------------------------- section savers
async function saveInfo(conn, ev, b) {
  const title = str(b.title, 150), description = str(b.description, 5000), category = str(b.category, 60);
  if (title.length < 3) throw bad('Event name must be at least 3 characters.');
  if (description.length < 20) throw bad('Please write a description of at least 20 characters.');
  const [cat] = await conn.query('SELECT 1 FROM categories WHERE name = ?', [category]);
  if (!cat.length) throw bad('Please choose a valid category.');
  let slug = ev.slug;
  if (ev.status !== 'published' && ev.title !== title) slug = await uniqueSlug(conn, title, ev.id);
  await conn.query(
    'UPDATE events SET title = ?, slug = ?, description = ?, short_description = ?, category = ?, event_kind = ?, image_alt = COALESCE(?, image_alt) WHERE id = ?',
    [title, slug, description, str(b.short_description, 300) || null, category, str(b.event_kind, 40) || null, str(b.image_alt, 255) || null, ev.id]
  );
  if (b.image_alt) await conn.query('UPDATE event_images SET alt_text = ? WHERE event_id = ? AND is_cover = 1', [str(b.image_alt, 255), ev.id]);
  return {};
}

async function saveDatetime(conn, ev, b) {
  const sd = str(b.event_date, 10), ed = str(b.end_date || b.event_date, 10);
  const st = str(b.event_time, 8), et = str(b.end_time, 8);
  const tz = str(b.timezone || 'Africa/Nairobi', 60);
  if (!validDate(sd) || !validDate(ed) || !TIME_RE.test(st) || !TIME_RE.test(et)) throw bad('Please fill in the start and end date and time.');
  if (ed < sd) throw bad('The end date cannot be before the start date.');
  if (ed === sd && et <= st) throw bad('The end time must be after the start time on the same day.');
  if (sd < todayStr() && sd !== String(ev.event_date || '').slice(0, 10)) throw bad('The start date cannot be in the past.');
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch (e) { throw bad('Please choose a valid time zone.'); }
  const rec = b.is_recurring ? 1 : 0;
  const rule = str(b.recurrence_rule, 120);
  if (rec && !/^(daily|weekly|monthly)/.test(rule)) throw bad('Choose how often the event repeats.');
  await conn.query(
    'UPDATE events SET event_date = ?, end_date = ?, event_time = ?, end_time = ?, timezone = ?, is_recurring = ?, recurrence_rule = ?, reminder_sent = 0 WHERE id = ?',
    [sd, ed, st, et, tz, rec, rec ? rule : null, ev.id]
  );
  const changed = ev.event_date && (String(ev.event_date).slice(0, 10) !== sd || String(ev.event_time).slice(0, 5) !== st.slice(0, 5));
  return { timeChanged: !!changed, when: `${sd} ${st.slice(0, 5)}` };
}

async function saveVenue(conn, ev, b) {
  const type = str(b.event_type, 10);
  if (!['physical', 'virtual', 'hybrid'].includes(type)) throw bad('Please choose Physical, Virtual or Hybrid.');
  const name = str(b.venue_name, 200), address = str(b.address, 255), city = str(b.city, 100), country = str(b.country || 'Kenya', 100);
  if (type !== 'virtual' && (!name || !address || !city)) throw bad('Please enter the venue name, address and city.');
  const url = str(b.virtual_url, 500);
  if (type !== 'physical' && !/^https?:\/\//i.test(url)) throw bad('Please enter the online event link (starting with https://).');
  const lat = numOr(b.latitude), lng = numOr(b.longitude);
  if ((lat !== null && (lat < -90 || lat > 90)) || (lng !== null && (lng < -180 || lng > 180))) throw bad('The map coordinates are not valid.');
  const capacity = intOr(b.capacity);
  if (capacity !== null && (capacity < 1 || capacity > 1000000)) throw bad('Capacity must be a whole number of at least 1.');
  if (capacity) {
    const [s] = await conn.query('SELECT COALESCE(SUM(quantity_total), 0) AS n FROM ticket_types WHERE event_id = ?', [ev.id]);
    if (Number(s[0].n) > capacity) throw bad(`You already have ${s[0].n} tickets, which is more than this capacity.`);
  }
  let venueId = ev.venue_id;
  if (name || address || city) {
    const vals = [name || 'Online', address || null, city || null, country, lat, lng, capacity, str(b.parking_info, 1000) || null, str(b.facilities, 1000) || null];
    if (venueId) {
      await conn.query('UPDATE venues SET name = ?, address = ?, city = ?, country = ?, latitude = ?, longitude = ?, capacity = ?, parking_info = ?, facilities = ? WHERE id = ?', [...vals, venueId]);
    } else {
      const [r] = await conn.query('INSERT INTO venues (name, address, city, country, latitude, longitude, capacity, parking_info, facilities, organizer_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [...vals, ev.organizer_id]);
      venueId = r.insertId;
    }
  }
  const location = type === 'virtual' ? 'Online event' : [name, city].filter(Boolean).join(', ') + (type === 'hybrid' ? ' (+ online)' : '');
  await conn.query('UPDATE events SET event_type = ?, venue_id = ?, location = ?, virtual_url = ? WHERE id = ?', [type, venueId, location, type === 'physical' ? null : url, ev.id]);
  const changed = (ev.location || '') !== location && !!ev.location;
  return { venueChanged: changed, where: location };
}

async function syncPromos(conn, ev, promos) {
  if (!Array.isArray(promos)) return;
  if (promos.length > 30) throw bad('You can add up to 30 promo codes per event.');
  const [existing] = await conn.query('SELECT * FROM promo_codes WHERE event_id = ?', [ev.id]);
  const keep = new Set();
  for (const p of promos) {
    const code = str(p.code, 40).toUpperCase();
    if (!/^[A-Z0-9_-]{3,40}$/.test(code)) throw bad('Promo codes must be 3-40 letters, numbers, - or _.');
    const kind = ['promo', 'discount', 'referral', 'group', 'flash'].includes(p.kind) ? p.kind : 'promo';
    const type = p.discount_type === 'fixed' ? 'fixed' : 'percent';
    const value = numOr(p.discount_value);
    if (value === null || value <= 0 || (type === 'percent' && value > 100)) throw bad(`Code ${code}: enter a valid discount value.`);
    const row = p.id ? existing.find((x) => x.id === Number(p.id)) : null;
    const vals = [kind, type, value, intOr(p.min_quantity), intOr(p.max_uses), dtStr(p.starts_at), dtStr(p.ends_at), p.status === 'inactive' ? 'inactive' : 'active'];
    try {
      if (row) {
        await conn.query('UPDATE promo_codes SET code = ?, kind = ?, discount_type = ?, discount_value = ?, min_quantity = ?, max_uses = ?, starts_at = ?, ends_at = ?, status = ? WHERE id = ?', [code, ...vals, row.id]);
        keep.add(row.id);
      } else {
        await conn.query('INSERT INTO promo_codes (event_id, organizer_id, code, kind, discount_type, discount_value, min_quantity, max_uses, starts_at, ends_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [ev.id, ev.organizer_id, code, ...vals]);
      }
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') throw bad(`The promo code ${code} already exists. Please choose another.`);
      throw e;
    }
  }
  for (const row of existing) {
    if (keep.has(row.id)) continue;
    if (row.used_count > 0) await conn.query("UPDATE promo_codes SET status = 'inactive' WHERE id = ?", [row.id]);
    else await conn.query('DELETE FROM promo_codes WHERE id = ?', [row.id]);
  }
}

async function saveTickets(conn, ev, b) {
  const incoming = Array.isArray(b.ticket_types) ? b.ticket_types : [];
  if (incoming.length > 20) throw bad('You can add up to 20 ticket types.');
  const [existing] = await conn.query('SELECT * FROM ticket_types WHERE event_id = ? FOR UPDATE', [ev.id]);
  const [zoned] = await conn.query('SELECT DISTINCT ticket_type_id FROM seating_zones WHERE event_id = ?', [ev.id]);
  const zonedIds = new Set(zoned.map((z) => z.ticket_type_id));
  const keep = new Set();
  let increased = false;

  for (let i = 0; i < incoming.length; i++) {
    const t = incoming[i];
    const name = str(t.name, 100);
    if (!name) throw bad(`Ticket #${i + 1} needs a name.`);
    const price = numOr(t.price);
    if (price === null || price < 0 || price > 10000000) throw bad(`"${name}": enter a valid price (0 or more).`);
    const row = t.id ? existing.find((x) => x.id === Number(t.id)) : null;
    const isZoned = row && zonedIds.has(row.id);
    const qty = intOr(t.quantity);
    if (!isZoned && (qty === null || qty < 1 || qty > 1000000)) throw bad(`"${name}": quantity must be a whole number of at least 1.`);
    const maxPer = intOr(t.max_per_attendee, 10);
    if (maxPer < 1 || maxPer > 50) throw bad(`"${name}": maximum per attendee must be between 1 and 50.`);
    const ss = dtStr(t.sales_start), se = dtStr(t.sales_end);
    if (ss && se && se <= ss) throw bad(`"${name}": the sales end must be after the sales start.`);
    const gMin = intOr(t.group_min_qty), gPct = numOr(t.group_discount_pct);
    if (!!gMin !== !!gPct) throw bad(`"${name}": set both the group size and the group discount, or neither.`);
    if (gMin && (gMin < 2 || gPct < 1 || gPct > 90)) throw bad(`"${name}": group size must be at least 2 and the discount between 1% and 90%.`);
    const dTh = numOr(t.dynamic_threshold_pct), dInc = numOr(t.dynamic_increase_pct);
    if (!!dTh !== !!dInc) throw bad(`"${name}": set both dynamic-pricing fields, or neither.`);
    if (dTh && (dTh < 1 || dTh > 100 || dInc < 1 || dInc > 200)) throw bad(`"${name}": dynamic pricing values are out of range.`);
    const status = t.status === 'paused' ? 'paused' : 'active';
    const access = str(t.access_level || 'general', 40).toLowerCase();
    const common = [name, str(t.description, 500) || null, price, ss, se, maxPer, access, status, gMin || null, gPct || null, dTh || null, dInc || null, i];

    if (row) {
      keep.add(row.id);
      if (isZoned) {
        await conn.query('UPDATE ticket_types SET name = ?, description = ?, price = ?, sales_start = ?, sales_end = ?, max_per_attendee = ?, access_level = ?, status = ?, group_min_qty = ?, group_discount_pct = ?, dynamic_threshold_pct = ?, dynamic_increase_pct = ?, sort_order = ? WHERE id = ?', [...common, row.id]);
      } else {
        const sold = row.quantity_total - row.quantity_available;
        if (qty < sold) throw bad(`"${name}": ${sold} ticket(s) are already sold or reserved, so the quantity cannot be lower than that.`);
        const delta = qty - row.quantity_total;
        if (delta > 0) increased = true;
        await conn.query('UPDATE ticket_types SET name = ?, description = ?, price = ?, sales_start = ?, sales_end = ?, max_per_attendee = ?, access_level = ?, status = ?, group_min_qty = ?, group_discount_pct = ?, dynamic_threshold_pct = ?, dynamic_increase_pct = ?, sort_order = ?, quantity_total = ?, quantity_available = quantity_available + ? WHERE id = ?', [...common, qty, delta, row.id]);
      }
    } else {
      await conn.query('INSERT INTO ticket_types (name, description, price, sales_start, sales_end, max_per_attendee, access_level, status, group_min_qty, group_discount_pct, dynamic_threshold_pct, dynamic_increase_pct, sort_order, event_id, quantity_total, quantity_available) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [...common, ev.id, qty, qty]);
    }
  }

  for (const row of existing) {
    if (keep.has(row.id)) continue;
    if (row.quantity_total !== row.quantity_available) throw bad(`"${row.name}" has sales or reservations. Pause it instead of deleting it.`);
    const [oi] = await conn.query('SELECT 1 FROM order_items WHERE ticket_type_id = ? LIMIT 1', [row.id]);
    if (oi.length) throw bad(`"${row.name}" already has orders. Pause it instead of deleting it.`);
    if (zonedIds.has(row.id)) throw bad(`"${row.name}" is used by a seating zone. Remove the zone first.`);
    await conn.query('DELETE FROM ticket_types WHERE id = ?', [row.id]);
  }

  const [cap] = await conn.query('SELECT COALESCE(SUM(quantity_total), 0) AS n FROM ticket_types WHERE event_id = ?', [ev.id]);
  if (ev.venue_id) {
    const [v] = await conn.query('SELECT capacity FROM venues WHERE id = ?', [ev.venue_id]);
    if (v[0] && v[0].capacity && Number(cap[0].n) > v[0].capacity) throw bad(`Total tickets (${cap[0].n}) cannot be more than the venue capacity (${v[0].capacity}).`);
  }
  await syncPromos(conn, ev, b.promo_codes);
  await syncInventory(conn, ev.id);
  return { increased };
}

function rowName(i) {
  let s = ''; let n = i + 1;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

async function saveSeating(conn, ev, b) {
  const [sold] = await conn.query("SELECT COUNT(*) AS c FROM seats WHERE event_id = ? AND status = 'sold'", [ev.id]);
  const [locks] = await conn.query('SELECT COUNT(*) AS c FROM seat_locks l JOIN seats s ON s.id = l.seat_id WHERE s.event_id = ? AND l.expires_at > NOW()', [ev.id]);
  if (Number(sold[0].c) > 0 || Number(locks[0].c) > 0) throw bad('Seating cannot be changed while seats are sold or being purchased. You can still block or unblock seats.');
  const enable = !!b.has_seating;
  if (enable && !ev.has_seating) {
    const [t] = await conn.query("SELECT COUNT(*) AS c FROM tickets WHERE event_id = ? AND status IN ('valid','used')", [ev.id]);
    if (Number(t[0].c) > 0) throw bad('Assigned seating cannot be turned on after tickets were sold.');
  }
  await conn.query('DELETE FROM seating_zones WHERE event_id = ?', [ev.id]);
  if (!enable) {
    await conn.query('UPDATE events SET has_seating = 0 WHERE id = ?', [ev.id]);
    await syncInventory(conn, ev.id);
    return {};
  }
  const zones = Array.isArray(b.zones) ? b.zones : [];
  if (zones.length < 1 || zones.length > 12) throw bad('Add between 1 and 12 seating zones.');
  const [types] = await conn.query('SELECT id FROM ticket_types WHERE event_id = ?', [ev.id]);
  const typeIds = new Set(types.map((t) => t.id));
  const used = new Set();
  const perType = new Map();
  let totalSeats = 0;

  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    const name = str(z.name, 80);
    const type = ['regular', 'vip', 'table'].includes(z.zone_type) ? z.zone_type : 'regular';
    const rows = intOr(z.rows_count), per = intOr(z.seats_per_row), typeId = Number(z.ticket_type_id);
    if (!name) throw bad(`Zone #${i + 1} needs a name.`);
    if (!rows || rows < 1 || rows > 60 || !per || per < 1 || per > 100) throw bad(`"${name}": rows must be 1-60 and seats per row 1-100.`);
    if (!typeIds.has(typeId)) throw bad(`"${name}": choose a ticket type for this zone (save your ticket types first).`);
    totalSeats += rows * per;
    if (totalSeats > 5000) throw bad('An event can have up to 5,000 seats.');
    const [zr] = await conn.query('INSERT INTO seating_zones (event_id, ticket_type_id, name, zone_type, rows_count, seats_per_row, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)', [ev.id, typeId, name, type, rows, per, i]);
    let prefix = slugify(name).replace(/-/g, '').toUpperCase().slice(0, 4) || 'Z';
    if (used.has(prefix)) prefix = `${prefix}${i + 1}`;
    used.add(prefix);
    const seatRows = [];
    for (let r = 0; r < rows; r++) {
      const rl = type === 'table' ? `T${r + 1}` : rowName(r);
      for (let n = 1; n <= per; n++) {
        seatRows.push([ev.id, zr.insertId, type === 'table' ? `${prefix}-${rl}-S${n}` : `${prefix}-${rl}${n}`, rl, n]);
      }
    }
    for (let k = 0; k < seatRows.length; k += 500) {
      await conn.query('INSERT INTO seats (event_id, zone_id, label, row_label, seat_number) VALUES ?', [seatRows.slice(k, k + 500)]);
    }
    perType.set(typeId, (perType.get(typeId) || 0) + rows * per);
  }
  for (const [typeId, count] of perType) {
    await conn.query('UPDATE ticket_types SET quantity_total = ?, quantity_available = ? WHERE id = ?', [count, count, typeId]);
  }
  await conn.query('UPDATE events SET has_seating = 1 WHERE id = ?', [ev.id]);
  await syncInventory(conn, ev.id);
  return {};
}

async function saveSchedule(conn, ev, b) {
  const list = Array.isArray(b.sessions) ? b.sessions : [];
  if (list.length > 100) throw bad('You can add up to 100 sessions.');
  const [existing] = await conn.query('SELECT id FROM event_sessions WHERE event_id = ?', [ev.id]);
  const keep = new Set();
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const title = str(s.title, 200);
    const st = str(s.start_time, 8), et = str(s.end_time, 8);
    if (!title) throw bad(`Session #${i + 1} needs a title.`);
    if (!TIME_RE.test(st) || !TIME_RE.test(et)) throw bad(`"${title}": enter a start and end time.`);
    if (et <= st) throw bad(`"${title}": the end time must be after the start time.`);
    const date = str(s.session_date, 10);
    if (date && !validDate(date)) throw bad(`"${title}": the session date is not valid.`);
    const vals = [date || null, title, str(s.description, 1000) || null, str(s.speaker, 150) || null, st, et, str(s.room, 100) || null];
    const row = s.id ? existing.find((x) => x.id === Number(s.id)) : null;
    if (row) {
      await conn.query('UPDATE event_sessions SET session_date = ?, title = ?, description = ?, speaker = ?, start_time = ?, end_time = ?, room = ? WHERE id = ?', [...vals, row.id]);
      keep.add(row.id);
    } else {
      await conn.query('INSERT INTO event_sessions (session_date, title, description, speaker, start_time, end_time, room, event_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [...vals, ev.id]);
    }
  }
  for (const row of existing) if (!keep.has(row.id)) await conn.query('DELETE FROM event_sessions WHERE id = ?', [row.id]);
  return {};
}

async function savePolicies(conn, ev, b) {
  const email = str(b.contact_email, 150), phone = str(b.contact_phone, 30);
  if (email && !EMAIL_RE.test(email)) throw bad('Please enter a valid contact email.');
  if (phone && !PHONE_RE.test(phone)) throw bad('Please enter a valid contact phone number.');
  const days = intOr(b.refund_days_before, 7);
  if (days < 0 || days > 365) throw bad('Refund deadline must be between 0 and 365 days.');
  await conn.query(
    'UPDATE events SET terms = ?, refund_policy = ?, refundable = ?, refund_days_before = ?, age_restriction = ?, event_rules = ?, contact_email = ?, contact_phone = ? WHERE id = ?',
    [str(b.terms, 5000) || null, str(b.refund_policy, 3000) || null, b.refundable === false || b.refundable === 0 || b.refundable === '0' ? 0 : 1, days,
     str(b.age_restriction, 100) || null, str(b.event_rules, 3000) || null, email || null, phone || null, ev.id]
  );
  return {};
}

const SECTIONS = { info: saveInfo, datetime: saveDatetime, venue: saveVenue, tickets: saveTickets, seating: saveSeating, schedule: saveSchedule, policies: savePolicies };

// PUT /api/organizer/events/:id/:section
exports.saveSection = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  assertEditable(ev, req.session.user);
  const handler = SECTIONS[req.params.section];
  if (!handler) throw notFound('Unknown section.');
  const result = await tx((conn) => handler(conn, ev, req.body || {}));
  await audit(req, `event.save_${req.params.section}`, 'event', ev.id);

  if (ev.status === 'published') {
    if (result.timeChanged) await notifyChange(ev, 'Event time changed', `The date/time of "${ev.title}" changed to ${result.when}.`);
    if (result.venueChanged) await notifyChange(ev, 'Event venue changed', `The venue of "${ev.title}" changed to ${result.where}.`);
  }
  if (result.increased) await processWaitlist(ev.id);
  res.json({ message: 'Saved.' });
});

// ---------------------------------------------------------------- seat blocking
exports.blockSeats = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  assertEditable(ev, req.session.user);
  const ids = [...new Set((req.body.seat_ids || []).map(Number))].filter(Number.isInteger).slice(0, 500);
  if (!ids.length) throw bad('Select at least one seat.');
  const block = req.body.blocked !== false;
  const changed = await tx(async (conn) => {
    const [seats] = await conn.query(
      'SELECT s.id, s.status, z.ticket_type_id FROM seats s JOIN seating_zones z ON z.id = s.zone_id WHERE s.id IN (?) AND s.event_id = ? FOR UPDATE', [ids, ev.id]
    );
    let n = 0;
    for (const s of seats) {
      if (block && s.status === 'available') {
        const [lock] = await conn.query('SELECT 1 FROM seat_locks WHERE seat_id = ? AND expires_at > NOW()', [s.id]);
        if (lock.length) continue;
        await conn.query("UPDATE seats SET status = 'blocked' WHERE id = ?", [s.id]);
        await conn.query('UPDATE ticket_types SET quantity_total = quantity_total - 1, quantity_available = quantity_available - 1 WHERE id = ? AND quantity_available > 0', [s.ticket_type_id]);
        n++;
      } else if (!block && s.status === 'blocked') {
        await conn.query("UPDATE seats SET status = 'available' WHERE id = ?", [s.id]);
        await conn.query('UPDATE ticket_types SET quantity_total = quantity_total + 1, quantity_available = quantity_available + 1 WHERE id = ?', [s.ticket_type_id]);
        n++;
      }
    }
    await syncInventory(conn, ev.id);
    return n;
  });
  res.json({ message: `${changed} seat(s) ${block ? 'blocked' : 'unblocked'}.`, changed });
});

exports.listSeatsForEditor = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  const [seats] = await db.query('SELECT id, zone_id, label, row_label, seat_number, status FROM seats WHERE event_id = ? ORDER BY id', [ev.id]);
  res.json({ seats });
});

// ---------------------------------------------------------------- images
async function applyCover(conn, evId, img, alt) {
  await conn.query('UPDATE events SET image = ?, image_sm = ?, image_lg = ?, image_alt = ? WHERE id = ?', [img.path_md, img.path_sm, img.path_lg, alt, evId]);
}

exports.uploadImage = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  assertEditable(ev, req.session.user);
  if (!req.file) throw bad('Please select an event image.');
  const alt = str(req.body.alt_text, 255);
  if (alt.length < 3) throw bad('Please describe the image (alt text) so everyone can understand it.');
  const kind = req.body.kind === 'gallery' ? 'gallery' : 'cover';
  if (kind === 'gallery') {
    const [n] = await db.query('SELECT COUNT(*) AS c FROM event_images WHERE event_id = ? AND is_cover = 0', [ev.id]);
    if (Number(n[0].c) >= 12) throw bad('You can add up to 12 gallery images.');
  }
  const out = await images.processEventImage(req.file.buffer, ev.id);
  let oldFiles = [];
  let imageId;
  try {
    imageId = await tx(async (conn) => {
      if (kind === 'cover') {
        const [old] = await conn.query('SELECT * FROM event_images WHERE event_id = ? AND is_cover = 1', [ev.id]);
        oldFiles = old.flatMap((o) => [o.path_lg, o.path_md, o.path_sm]);
        await conn.query('DELETE FROM event_images WHERE event_id = ? AND is_cover = 1', [ev.id]);
      }
      const [r] = await conn.query(
        'INSERT INTO event_images (event_id, path_lg, path_md, path_sm, alt_text, is_cover, width, height) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [ev.id, out.lg, out.md, out.sm, alt, kind === 'cover' ? 1 : 0, out.width, out.height]
      );
      if (kind === 'cover') await applyCover(conn, ev.id, { path_md: out.md, path_sm: out.sm, path_lg: out.lg }, alt);
      return r.insertId;
    });
  } catch (err) {
    await images.removeFiles([out.lg, out.md, out.sm]);
    throw err;
  }
  await images.removeFiles(oldFiles); // clean up the replaced image
  await audit(req, 'event.upload_image', 'event', ev.id, { kind });
  res.status(201).json({ message: kind === 'cover' ? 'Event image saved.' : 'Gallery image added.', image: { id: imageId, path_lg: out.lg, path_md: out.md, path_sm: out.sm, alt_text: alt, is_cover: kind === 'cover' ? 1 : 0 } });
});

exports.deleteImage = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  assertEditable(ev, req.session.user);
  const [rows] = await db.query('SELECT * FROM event_images WHERE id = ? AND event_id = ?', [Number(req.params.imageId), ev.id]);
  const img = rows[0];
  if (!img) throw notFound('Image not found.');
  await tx(async (conn) => {
    await conn.query('DELETE FROM event_images WHERE id = ?', [img.id]);
    if (img.is_cover) await conn.query("UPDATE events SET image = '', image_sm = NULL, image_lg = NULL, image_alt = NULL WHERE id = ?", [ev.id]);
  });
  await images.removeFiles([img.path_lg, img.path_md, img.path_sm]);
  res.json({ message: 'Image removed.' });
});

exports.setCover = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  assertEditable(ev, req.session.user);
  const [rows] = await db.query('SELECT * FROM event_images WHERE id = ? AND event_id = ?', [Number(req.params.imageId), ev.id]);
  if (!rows[0]) throw notFound('Image not found.');
  await tx(async (conn) => {
    await conn.query('UPDATE event_images SET is_cover = 0 WHERE event_id = ?', [ev.id]);
    await conn.query('UPDATE event_images SET is_cover = 1 WHERE id = ?', [rows[0].id]);
    await applyCover(conn, ev.id, rows[0], rows[0].alt_text);
  });
  res.json({ message: 'Cover image changed.' });
});

// ---------------------------------------------------------------- publishing
async function missingForPublish(conn, ev) {
  const missing = [];
  if (!ev.title || ev.title.length < 3) missing.push('Event name');
  if (!ev.description || ev.description.length < 20) missing.push('Description');
  if (!ev.category) missing.push('Category');
  if (!ev.event_date || !ev.event_time || !ev.end_date || !ev.end_time) missing.push('Date & time');
  else if (String(ev.end_date).slice(0, 10) < todayStr()) missing.push('A future date');
  if (!ev.location) missing.push('Venue');
  if (ev.event_type !== 'physical' && !ev.virtual_url) missing.push('Online event link');
  const [types] = await conn.query("SELECT COUNT(*) AS c FROM ticket_types WHERE event_id = ? AND status = 'active' AND quantity_total > 0", [ev.id]);
  if (Number(types[0].c) < 1) missing.push('At least one ticket type');
  if (!ev.image_sm && !ev.image) missing.push('Event image');
  if (!ev.contact_email && !ev.contact_phone) missing.push('Contact information');
  if (ev.refundable && !ev.refund_policy) missing.push('Refund policy');
  return missing;
}

exports.submitEvent = ah(async (req, res) => {
  const user = req.session.user;
  const ev = await loadEvent(req, req.params.id);
  if (!['draft', 'rejected'].includes(ev.status)) throw bad('This event is already submitted or published.');
  const conn = await db.getConnection();
  let missing;
  try { missing = await missingForPublish(conn, ev); } finally { conn.release(); }
  if (missing.length) throw bad(`Please complete before publishing: ${missing.join(', ')}.`);

  const needsApproval = user.role === 'organizer' && (await settings.get('require_event_approval')) === '1';
  if (needsApproval) {
    await db.query("UPDATE events SET status = 'pending', rejected_reason = NULL WHERE id = ?", [ev.id]);
    await notifyAdmins({ type: 'event_approval', title: 'Event waiting for approval', message: `"${ev.title}" was submitted by ${user.full_name}.`, link: 'admin.html#events' });
    await audit(req, 'event.submit', 'event', ev.id);
    return res.json({ message: 'Your event was submitted for approval. You will be notified once it is reviewed.', status: 'pending' });
  }
  await db.query("UPDATE events SET status = 'published', published_at = NOW(), rejected_reason = NULL WHERE id = ?", [ev.id]);
  await audit(req, 'event.publish', 'event', ev.id);
  res.json({ message: 'Your event is now live!', status: 'published' });
});

exports.unpublishEvent = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  if (!['published', 'pending'].includes(ev.status)) throw bad('Only published or pending events can be unpublished.');
  const [t] = await db.query("SELECT COUNT(*) AS c FROM tickets WHERE event_id = ? AND status IN ('valid','used')", [ev.id]);
  if (Number(t[0].c) > 0) throw bad('This event already has tickets sold. Please cancel it instead of unpublishing.');
  await db.query("UPDATE events SET status = 'draft' WHERE id = ?", [ev.id]);
  await audit(req, 'event.unpublish', 'event', ev.id);
  res.json({ message: 'Event moved back to draft.' });
});

// Cancel: refunds every valid ticket automatically and tells everyone.
async function cancelEventCore(req, ev, reason) {
  await db.query("UPDATE events SET status = 'cancelled', rejected_reason = ? WHERE id = ?", [reason, ev.id]);
  await db.query("UPDATE waitlists SET status = 'cancelled' WHERE event_id = ? AND status IN ('waiting','notified')", [ev.id]);
  const [pending] = await db.query("SELECT id FROM orders WHERE event_id = ? AND status = 'pending'", [ev.id]);
  for (const o of pending) { try { await releaseAndNotifyWaitlist(o.id, 'cancelled'); } catch (e) { /* continue */ } }

  const [tickets] = await db.query("SELECT id, user_id, order_id, total_price FROM tickets WHERE event_id = ? AND status = 'valid'", [ev.id]);
  const holderIds = [...new Set(tickets.map((t) => t.user_id))];
  const [favs] = await db.query('SELECT user_id FROM favorites WHERE event_id = ?', [ev.id]);
  await notifyMany(holderIds, { type: 'event_cancel', title: 'Event cancelled', message: `"${ev.title}" has been cancelled. ${reason ? 'Reason: ' + reason + '. ' : ''}Your tickets will be refunded.`, link: 'tickets.html' }, { sms: true });
  await notifyMany(favs.map((f) => f.user_id).filter((id) => !holderIds.includes(id)), { type: 'event_cancel', title: 'Event cancelled', message: `"${ev.title}" has been cancelled.`, link: `event/${ev.slug}` }, { email: false });

  const actor = req.session.user.id;
  for (const t of tickets) {
    try {
      const [r] = await db.query(
        "INSERT INTO refunds (ticket_id, order_id, event_id, user_id, amount, reason, status, reviewed_by, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, 'approved', ?, NOW())",
        [t.id, t.order_id, ev.id, t.user_id, t.total_price, `Event cancelled${reason ? ': ' + reason : ''}`, actor]
      );
      await processRefund(r.insertId, actor, 'Event cancelled');
    } catch (e) { console.error('Auto-refund failed for ticket', t.id, e.message); }
  }
  await audit(req, 'event.cancel', 'event', ev.id, { reason, refunded_tickets: tickets.length });
  return tickets.length;
}
exports.cancelEventCore = cancelEventCore;

exports.cancelEvent = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  if (['cancelled', 'completed'].includes(ev.status)) throw bad('This event is already cancelled or completed.');
  const reason = str(req.body.reason, 300);
  if (reason.length < 3) throw bad('Please give a reason for cancelling.');
  const n = await cancelEventCore(req, ev, reason);
  res.json({ message: `Event cancelled. ${n} ticket(s) were refunded and attendees were notified.` });
});

exports.deleteEvent = ah(async (req, res) => {
  const ev = await loadEvent(req, req.params.id);
  const [o] = await db.query('SELECT COUNT(*) AS c FROM orders WHERE event_id = ?', [ev.id]);
  if (Number(o[0].c) > 0) throw new HttpError(409, 'This event already has orders and cannot be deleted. Cancel it instead.');
  await tx(async (conn) => {
    await conn.query('DELETE FROM events WHERE id = ?', [ev.id]);
    if (ev.venue_id) await conn.query('DELETE FROM venues WHERE id = ? AND id NOT IN (SELECT venue_id FROM events WHERE venue_id IS NOT NULL)', [ev.venue_id]);
  });
  await images.removeEventDir(ev.id);
  await audit(req, 'event.delete', 'event', ev.id, { title: ev.title });
  res.json({ message: 'Event deleted.' });
});

exports.loadEvent = loadEvent;
exports.missingForPublish = missingForPublish;
