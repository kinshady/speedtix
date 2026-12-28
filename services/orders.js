// Order lifecycle: hold inventory/seats -> (payment) -> finalize into tickets, or release the hold.
// Also: waitlist processing and the background clean-up job.
const db = require('../config/database');
const { HttpError, money, bad } = require('../utils/http');
const { genTicketCode, genOrderNumber, genQrToken, syncInventory } = require('./inventory');
const { unitPriceForQuantity, validatePromo } = require('./pricing');
const settings = require('./settings');
const { notify, notifyMany } = require('./notify');

const MAX_PER_ORDER = 10;

// ---------- release a pending hold (inventory + seats go back on sale) ----------
async function releaseOrder(conn, orderId, newStatus = 'cancelled') {
  const [orders] = await conn.query('SELECT * FROM orders WHERE id = ? FOR UPDATE', [orderId]);
  const order = orders[0];
  if (!order || order.status !== 'pending') return null;
  const [items] = await conn.query('SELECT * FROM order_items WHERE order_id = ?', [orderId]);
  for (const it of items) {
    await conn.query('UPDATE ticket_types SET quantity_available = quantity_available + ? WHERE id = ?', [it.quantity, it.ticket_type_id]);
  }
  await conn.query('DELETE FROM seat_locks WHERE order_id = ?', [orderId]);
  await conn.query('UPDATE orders SET status = ? WHERE id = ?', [newStatus, orderId]);
  await conn.query("UPDATE payments SET status = 'cancelled' WHERE order_id = ? AND status = 'pending'", [orderId]);
  await syncInventory(conn, order.event_id);
  return order.event_id;
}

async function releaseAndNotifyWaitlist(orderId, newStatus) {
  const conn = await db.getConnection();
  let eventId = null;
  try {
    await conn.beginTransaction();
    eventId = await releaseOrder(conn, orderId, newStatus);
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
  if (eventId) await processWaitlist(eventId);
  return eventId;
}

// ---------- create a hold ----------
async function createHold(user, body) {
  const eventId = Number(body.event_id);
  if (!Number.isInteger(eventId)) throw new HttpError(404, 'Event not found.');

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [events] = await conn.query(
      'SELECT *, (COALESCE(end_date, event_date) < CURDATE()) AS is_past FROM events WHERE id = ? FOR UPDATE', [eventId]
    );
    const event = events[0];
    if (!event || event.status !== 'published') throw new HttpError(404, 'Event not found.');
    if (event.is_past) throw bad('This event has already taken place.');

    // One active hold per user per event: drop the previous one first
    const [mine] = await conn.query("SELECT id FROM orders WHERE user_id = ? AND event_id = ? AND status = 'pending'", [user.id, eventId]);
    for (const o of mine) await releaseOrder(conn, o.id, 'cancelled');

    const holdMinutes = await settings.getNumber('order_hold_minutes', conn);
    const lines = []; // { type, qty, seatIds[] }

    if (event.has_seating) {
      const seatIds = [...new Set((body.seat_ids || []).map(Number))].filter(Number.isInteger);
      if (seatIds.length === 0) throw bad('Please select at least one seat.');
      if (seatIds.length > MAX_PER_ORDER) throw bad(`You can select up to ${MAX_PER_ORDER} seats per order.`);
      const [seats] = await conn.query(
        `SELECT s.id, s.status, s.label, z.ticket_type_id FROM seats s JOIN seating_zones z ON z.id = s.zone_id
         WHERE s.id IN (?) AND s.event_id = ? FOR UPDATE`, [seatIds, eventId]
      );
      if (seats.length !== seatIds.length) throw bad('One or more selected seats are not valid.');
      await conn.query('DELETE FROM seat_locks WHERE seat_id IN (?) AND expires_at < NOW()', [seatIds]);
      const [locked] = await conn.query('SELECT seat_id FROM seat_locks WHERE seat_id IN (?)', [seatIds]);
      if (seats.some((s) => s.status !== 'available') || locked.length > 0) {
        throw new HttpError(409, 'One or more seats were just taken. Please choose different seats.');
      }
      const byType = new Map();
      seats.forEach((s) => {
        if (!byType.has(s.ticket_type_id)) byType.set(s.ticket_type_id, []);
        byType.get(s.ticket_type_id).push(s.id);
      });
      for (const [typeId, ids] of byType) lines.push({ typeId, qty: ids.length, seatIds: ids });
    } else {
      const merged = new Map();
      for (const it of body.items || []) {
        const typeId = Number(it.ticket_type_id);
        const qty = Number(it.quantity);
        if (!Number.isInteger(typeId) || !Number.isInteger(qty) || qty < 1) throw bad('Please choose a valid ticket quantity.');
        merged.set(typeId, (merged.get(typeId) || 0) + qty);
      }
      if (merged.size === 0) throw bad('Please select at least one ticket.');
      for (const [typeId, qty] of merged) lines.push({ typeId, qty, seatIds: [] });
      if (lines.reduce((s, l) => s + l.qty, 0) > MAX_PER_ORDER) throw bad(`You can buy up to ${MAX_PER_ORDER} tickets per order.`);
    }

    const priced = [];
    let waitlistId = null;
    for (const line of lines) {
      const [types] = await conn.query(
        `SELECT *, (sales_start IS NULL OR sales_start <= NOW()) AS started, (sales_end IS NULL OR sales_end >= NOW()) AS not_ended
         FROM ticket_types WHERE id = ? AND event_id = ? FOR UPDATE`, [line.typeId, eventId]
      );
      const type = types[0];
      if (!type) throw bad('One of the selected ticket types is not available.');
      if (type.status !== 'active') throw bad(`${type.name} tickets are not on sale right now.`);
      if (!type.started) throw bad(`${type.name} tickets are not on sale yet.`);
      if (!type.not_ended) throw bad(`Sales for ${type.name} tickets have ended.`);

      const [bought] = await conn.query(
        "SELECT COALESCE(SUM(quantity), 0) AS n FROM tickets WHERE user_id = ? AND ticket_type_id = ? AND status IN ('valid', 'used')",
        [user.id, type.id]
      );
      if (Number(bought[0].n) + line.qty > type.max_per_attendee) {
        throw bad(`You can buy at most ${type.max_per_attendee} ${type.name} ticket(s) in total.`);
      }

      // Waitlist reservation: units already reserved for this user don't need to be taken from stock again
      let fromWaitlist = 0;
      if (!event.has_seating) {
        const [wl] = await conn.query(
          "SELECT * FROM waitlists WHERE user_id = ? AND ticket_type_id = ? AND status = 'notified' AND expires_at > NOW() ORDER BY id LIMIT 1 FOR UPDATE",
          [user.id, type.id]
        );
        if (wl[0]) {
          fromWaitlist = Math.min(line.qty, wl[0].quantity);
          waitlistId = wl[0].id;
          await conn.query("UPDATE waitlists SET status = 'purchased' WHERE id = ?", [wl[0].id]);
        }
      }
      const fromStock = line.qty - fromWaitlist;
      if (type.quantity_available < fromStock) throw new HttpError(409, 'Not enough tickets available.');
      if (fromStock > 0) {
        await conn.query('UPDATE ticket_types SET quantity_available = quantity_available - ? WHERE id = ?', [fromStock, type.id]);
      }
      priced.push({ type, qty: line.qty, seatIds: line.seatIds, unit: unitPriceForQuantity(type, line.qty) });
    }

    const subtotal = money(priced.reduce((s, p) => s + p.unit * p.qty, 0));
    const units = priced.reduce((s, p) => s + p.qty, 0);
    let discount = 0;
    let promoId = null;
    const code = String(body.promo_code || '').trim();
    const ref = String(body.ref || '').trim();
    if (code) {
      const r = await validatePromo(conn, code, eventId, units, subtotal);
      discount = r.discount; promoId = r.promo.id;
    } else if (ref) {
      try { const r = await validatePromo(conn, ref, eventId, units, subtotal); discount = r.discount; promoId = r.promo.id; } catch (e) { /* ignore bad referral */ }
    }
    const total = money(Math.max(0, subtotal - discount));

    let orderId = null;
    for (let i = 0; i < 5 && !orderId; i++) {
      try {
        const [res] = await conn.query(
          `INSERT INTO orders (order_number, user_id, event_id, subtotal, discount_amount, total, promo_code_id, status, expires_at,
                               buyer_name, buyer_email, buyer_phone, from_waitlist_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', DATE_ADD(NOW(), INTERVAL ? MINUTE), ?, ?, ?, ?)`,
          [genOrderNumber(), user.id, eventId, subtotal, discount, total, promoId, holdMinutes, user.full_name, user.email, user.phone || null, waitlistId]
        );
        orderId = res.insertId;
      } catch (e) { if (e.code !== 'ER_DUP_ENTRY') throw e; }
    }
    if (!orderId) throw new Error('Could not create order number.');

    for (const p of priced) {
      if (p.seatIds.length) {
        for (const seatId of p.seatIds) {
          await conn.query(
            'INSERT INTO order_items (order_id, ticket_type_id, seat_id, quantity, unit_price, line_total) VALUES (?, ?, ?, 1, ?, ?)',
            [orderId, p.type.id, seatId, p.unit, p.unit]
          );
          try {
            await conn.query('INSERT INTO seat_locks (seat_id, order_id, user_id, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))',
              [seatId, orderId, user.id, holdMinutes]);
          } catch (e) {
            if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'One or more seats were just taken. Please choose different seats.');
            throw e;
          }
        }
      } else {
        await conn.query(
          'INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price, line_total) VALUES (?, ?, ?, ?, ?)',
          [orderId, p.type.id, p.qty, p.unit, money(p.unit * p.qty)]
        );
      }
    }
    await syncInventory(conn, eventId);
    await conn.commit();
    return orderId;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

// ---------- order summary (used by checkout + order pages) ----------
async function orderSummary(orderId) {
  const [orders] = await db.query(
    `SELECT o.*, e.title AS event_title, e.slug AS event_slug, e.event_date, e.event_time, e.location, e.image, e.image_sm, e.image_alt,
            e.has_seating, e.organizer_id, TIMESTAMPDIFF(SECOND, NOW(), o.expires_at) AS seconds_left
     FROM orders o JOIN events e ON e.id = o.event_id WHERE o.id = ?`, [orderId]
  );
  if (!orders[0]) return null;
  const [items] = await db.query(
    `SELECT oi.*, tt.name AS ticket_type_name, s.label AS seat_label
     FROM order_items oi JOIN ticket_types tt ON tt.id = oi.ticket_type_id LEFT JOIN seats s ON s.id = oi.seat_id
     WHERE oi.order_id = ?`, [orderId]
  );
  const [payments] = await db.query(
    'SELECT id, method, amount, status, provider_ref, created_at, verified_at FROM payments WHERE order_id = ? ORDER BY id DESC', [orderId]
  );
  const { attendees_json, ...order } = orders[0];
  let attendees = [];
  try { attendees = JSON.parse(attendees_json || '[]'); } catch (e) { attendees = []; }
  return { ...order, attendees, items, payments };
}

// ---------- turn a paid order into tickets ----------
async function finalizePaidOrder(orderId, paymentId, providerRef) {
  const conn = await db.getConnection();
  let result;
  try {
    await conn.beginTransaction();
    const [orders] = await conn.query('SELECT * FROM orders WHERE id = ? FOR UPDATE', [orderId]);
    const order = orders[0];
    if (!order) throw new HttpError(404, 'Order not found.');

    if (['paid', 'partially_refunded', 'refunded'].includes(order.status)) {
      await conn.commit();
      return { already: true, order };
    }
    if (order.status !== 'pending') {
      // Money arrived after the hold had been released: record it and ask an admin to refund manually.
      if (paymentId) await conn.query("UPDATE payments SET status = 'successful', verified_at = NOW() WHERE id = ?", [paymentId]);
      await conn.commit();
      const { notifyAdmins } = require('./notify');
      await notifyAdmins({ type: 'payment_review', title: 'Payment needs review', message: `A payment arrived for order ${order.order_number} after the reservation expired. Please refund the customer.`, link: 'admin.html#payments' });
      await notify(order.user_id, { type: 'payment_failed', title: 'Reservation expired', message: `Your payment for order ${order.order_number} arrived after the reservation expired. Support will refund it.`, link: 'dashboard.html' }, { sms: true });
      return { late: true, order };
    }

    const [items] = await conn.query('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', [orderId]);
    let attendees = [];
    try { attendees = JSON.parse(order.attendees_json || '[]'); } catch (e) { attendees = []; }
    const unitCount = items.reduce((s, i) => s + i.quantity, 0);
    const perTicket = money(Number(order.total) / Math.max(1, unitCount));

    const ticketIds = [];
    let idx = 0;
    for (const item of items) {
      for (let i = 0; i < item.quantity; i++) {
        const who = attendees[idx] || {};
        let ticketId = null;
        for (let tries = 0; tries < 5 && !ticketId; tries++) {
          try {
            const [r] = await conn.query(
              `INSERT INTO tickets (user_id, event_id, ticket_code, quantity, total_price, status, order_id, order_item_id,
                                    ticket_type_id, seat_id, attendee_name, attendee_email, qr_token)
               VALUES (?, ?, ?, 1, ?, 'valid', ?, ?, ?, ?, ?, ?, ?)`,
              [order.user_id, order.event_id, genTicketCode(), perTicket, orderId, item.id, item.ticket_type_id, item.seat_id,
               (who.name || order.buyer_name || '').slice(0, 120), (who.email || order.buyer_email || '').slice(0, 150), genQrToken()]
            );
            ticketId = r.insertId;
          } catch (e) { if (e.code !== 'ER_DUP_ENTRY') throw e; }
        }
        if (!ticketId) throw new Error('Could not generate a unique ticket code.');
        ticketIds.push(ticketId);
        if (item.seat_id) await conn.query("UPDATE seats SET status = 'sold' WHERE id = ?", [item.seat_id]);
        idx++;
      }
    }
    await conn.query('DELETE FROM seat_locks WHERE order_id = ?', [orderId]);
    if (order.promo_code_id) await conn.query('UPDATE promo_codes SET used_count = used_count + 1 WHERE id = ?', [order.promo_code_id]);
    await conn.query("UPDATE orders SET status = 'paid', paid_at = NOW() WHERE id = ?", [orderId]);
    if (paymentId) {
      await conn.query(
        "UPDATE payments SET status = 'successful', verified_at = NOW(), provider_ref = COALESCE(?, provider_ref) WHERE id = ?",
        [providerRef || null, paymentId]
      );
    }
    await conn.commit();
    result = { order, ticketIds };
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  // Notifications are sent after the transaction so they can never undo a successful payment.
  try {
    const [ev] = await db.query('SELECT title, organizer_id FROM events WHERE id = ?', [result.order.event_id]);
    const title = ev[0] ? ev[0].title : 'your event';
    await notify(result.order.user_id, {
      type: 'payment_success', title: 'Payment successful - your tickets are ready',
      message: `Your payment for "${title}" was successful. ${result.ticketIds.length} ticket(s) are in your account.`,
      link: `ticket.html?id=${result.ticketIds[0]}`
    }, { sms: true });
    if (ev[0] && ev[0].organizer_id) {
      await notify(ev[0].organizer_id, {
        type: 'ticket_sale', title: 'New ticket sale',
        message: `${result.ticketIds.length} ticket(s) sold for "${title}" (order ${result.order.order_number}).`, link: 'organizer.html'
      }, { email: false });
    }
  } catch (e) { console.error('Post-payment notification failed:', e.message); }
  return result;
}

// ---------- waitlist ----------
async function processWaitlist(eventId) {
  const [evCheck] = await db.query('SELECT status FROM events WHERE id = ?', [eventId]);
  if (!evCheck[0] || evCheck[0].status !== 'published') return;
  const conn = await db.getConnection();
  const notified = [];
  let windowMin = 30;
  try {
    await conn.beginTransaction();
    windowMin = await settings.getNumber('waitlist_window_minutes', conn);
    const [types] = await conn.query(
      "SELECT id, name, quantity_available FROM ticket_types WHERE event_id = ? AND status = 'active' AND quantity_available > 0 FOR UPDATE", [eventId]
    );
    for (const t of types) {
      let avail = t.quantity_available;
      const [waiting] = await conn.query(
        "SELECT * FROM waitlists WHERE ticket_type_id = ? AND status = 'waiting' ORDER BY created_at, id FOR UPDATE", [t.id]
      );
      for (const w of waiting) {
        if (w.quantity > avail) continue;
        avail -= w.quantity;
        await conn.query('UPDATE ticket_types SET quantity_available = quantity_available - ? WHERE id = ?', [w.quantity, t.id]);
        await conn.query(
          "UPDATE waitlists SET status = 'notified', notified_at = NOW(), expires_at = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE id = ?", [windowMin, w.id]
        );
        notified.push({ userId: w.user_id, qty: w.quantity, typeName: t.name });
        if (avail <= 0) break;
      }
    }
    if (notified.length) await syncInventory(conn, eventId);
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error('Waitlist processing failed:', err.message);
    return;
  } finally {
    conn.release();
  }
  if (notified.length) {
    const [ev] = await db.query('SELECT title, slug FROM events WHERE id = ?', [eventId]);
    for (const n of notified) {
      await notify(n.userId, {
        type: 'waitlist', title: 'Tickets are available!',
        message: `${n.qty} ${n.typeName} ticket(s) for "${ev[0].title}" are reserved for you for ${windowMin} minutes. Buy them now before they go back on sale.`,
        link: `event/${ev[0].slug}`
      }, { sms: true });
    }
  }
}

// ---------- background clean-up (runs every minute from server.js) ----------
async function expireStale() {
  // 1. unpaid orders whose hold ran out (orders with a recent pending payment get extra time)
  const [orders] = await db.query(
    `SELECT o.id FROM orders o WHERE o.status = 'pending' AND o.expires_at < NOW()
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'pending'
                         AND p.method IN ('mpesa', 'card') AND p.created_at > DATE_SUB(NOW(), INTERVAL 15 MINUTE))`
  );
  for (const o of orders) {
    try { await releaseAndNotifyWaitlist(o.id, 'cancelled'); } catch (e) { console.error('Release failed:', e.message); }
  }
  await db.query('DELETE FROM seat_locks WHERE expires_at < DATE_SUB(NOW(), INTERVAL 1 HOUR)');

  // 2. waitlist reservations nobody used
  const [expired] = await db.query("SELECT * FROM waitlists WHERE status = 'notified' AND expires_at < NOW()");
  for (const w of expired) {
    await db.query("UPDATE waitlists SET status = 'expired' WHERE id = ? AND status = 'notified'", [w.id]);
    await db.query('UPDATE ticket_types SET quantity_available = quantity_available + ? WHERE id = ?', [w.quantity, w.ticket_type_id]);
    const conn = await db.getConnection();
    try { await syncInventory(conn, w.event_id); } finally { conn.release(); }
    await processWaitlist(w.event_id);
  }

  // 3. finished events
  await db.query("UPDATE events SET status = 'completed' WHERE status = 'published' AND COALESCE(end_date, event_date) < CURDATE()");

  // 4. 24-hour reminders
  const [soon] = await db.query(
    `SELECT id, title, slug, organizer_id FROM events
     WHERE status = 'published' AND reminder_sent = 0 AND event_date IS NOT NULL AND event_time IS NOT NULL
       AND TIMESTAMP(event_date, event_time) BETWEEN NOW() AND DATE_ADD(NOW(), INTERVAL 24 HOUR)`
  );
  for (const ev of soon) {
    await db.query('UPDATE events SET reminder_sent = 1 WHERE id = ?', [ev.id]);
    const [holders] = await db.query("SELECT DISTINCT user_id FROM tickets WHERE event_id = ? AND status = 'valid'", [ev.id]);
    await notifyMany(holders.map((h) => h.user_id), {
      type: 'reminder', title: 'Event reminder', message: `"${ev.title}" starts within 24 hours. Have your QR ticket ready!`, link: 'tickets.html'
    }, { sms: true });
    const [staff] = await db.query('SELECT staff_id FROM event_staff WHERE event_id = ?', [ev.id]);
    await notifyMany([...staff.map((s) => s.staff_id), ev.organizer_id].filter(Boolean), {
      type: 'reminder', title: 'Event reminder', message: `"${ev.title}" starts within 24 hours.`, link: 'staff.html'
    }, { email: false });
  }
}

module.exports = { createHold, releaseOrder, releaseAndNotifyWaitlist, orderSummary, finalizePaidOrder, processWaitlist, expireStale, MAX_PER_ORDER };
