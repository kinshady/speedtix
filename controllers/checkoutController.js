// Checkout: hold -> details -> pay -> verify -> tickets.
// Payment status is only ever set by the server (after verifying with M-Pesa / Paystack, or the explicit demo simulator).
const crypto = require('crypto');
const db = require('../config/database');
const { ah, HttpError, bad, notFound, forbidden, str, EMAIL_RE, NAME_RE, PHONE_RE } = require('../utils/http');
const orders = require('../services/orders');
const pay = require('../services/payments');
const { audit } = require('../services/audit');

async function ownOrder(req, id) {
  const oid = Number(id);
  if (!Number.isInteger(oid)) throw notFound('Order not found.');
  const [rows] = await db.query('SELECT * FROM orders WHERE id = ?', [oid]);
  const o = rows[0];
  if (!o) throw notFound('Order not found.');
  if (o.user_id !== req.session.user.id) throw forbidden(); // never reveal another user's order
  return o;
}

// POST /api/checkout/hold   { event_id, items:[{ticket_type_id, quantity}] | seat_ids:[], promo_code, ref }
exports.hold = ah(async (req, res) => {
  const [u] = await db.query('SELECT id, full_name, email, phone FROM users WHERE id = ?', [req.session.user.id]);
  const orderId = await orders.createHold(u[0], req.body || {});
  res.status(201).json({ order: await orders.orderSummary(orderId) });
});

// GET /api/orders/:id
exports.getOrder = ah(async (req, res) => {
  const o = await ownOrder(req, req.params.id);
  const summary = await orders.orderSummary(o.id);
  let tickets = [];
  if (['paid', 'partially_refunded', 'refunded'].includes(o.status)) {
    [tickets] = await db.query('SELECT id, ticket_code, attendee_name, status, seat_id FROM tickets WHERE order_id = ? ORDER BY id', [o.id]);
  }
  res.json({ order: summary, tickets, payments_mode: pay.MODE() });
});

// PUT /api/orders/:id/details   { buyer_name, buyer_email, buyer_phone, attendees:[{name,email}] }
exports.saveDetails = ah(async (req, res) => {
  const o = await ownOrder(req, req.params.id);
  if (o.status !== 'pending') throw bad('This order can no longer be changed.');
  const name = str(req.body.buyer_name, 120), email = str(req.body.buyer_email, 150).toLowerCase(), phone = str(req.body.buyer_phone, 30);
  if (name.length < 2 || !NAME_RE.test(name)) throw bad('Please enter your full name (letters only).');
  if (!EMAIL_RE.test(email)) throw bad('Please enter a valid email address.');
  if (phone && !PHONE_RE.test(phone)) throw bad('Please enter a valid phone number.');
  const [items] = await db.query('SELECT SUM(quantity) AS n FROM order_items WHERE order_id = ?', [o.id]);
  const count = Number(items[0].n);
  const attendees = [];
  const list = Array.isArray(req.body.attendees) ? req.body.attendees : [];
  for (let i = 0; i < count; i++) {
    const a = list[i] || {};
    const an = str(a.name, 120) || name;
    if (!NAME_RE.test(an)) throw bad(`Attendee ${i + 1}: names can only contain letters.`);
    const ae = str(a.email, 150).toLowerCase() || email;
    if (!EMAIL_RE.test(ae)) throw bad(`Attendee ${i + 1}: enter a valid email.`);
    attendees.push({ name: an, email: ae });
  }
  await db.query('UPDATE orders SET buyer_name = ?, buyer_email = ?, buyer_phone = ?, attendees_json = ? WHERE id = ?', [name, email, phone || null, JSON.stringify(attendees), o.id]);
  res.json({ order: await orders.orderSummary(o.id) });
});

// DELETE /api/orders/:id   (cancel an unpaid order and release the hold)
exports.cancelOrder = ah(async (req, res) => {
  const o = await ownOrder(req, req.params.id);
  if (o.status !== 'pending') throw bad('Only unpaid orders can be cancelled.');
  await orders.releaseAndNotifyWaitlist(o.id, 'cancelled');
  res.json({ message: 'Order cancelled and tickets released.' });
});

// POST /api/orders/:id/pay   { method: 'mpesa'|'card'|'bank', phone }
exports.payOrder = ah(async (req, res) => {
  console.info('[SpeedTix Payments] Checkout pay endpoint reached:', { orderId: req.params.id, method: req.body?.method });
  const o = await ownOrder(req, req.params.id);
  if (o.status !== 'pending') throw bad('This order is not waiting for payment.');
  const [fresh] = await db.query('SELECT (expires_at < NOW()) AS expired FROM orders WHERE id = ?', [o.id]);
  if (fresh[0].expired) throw new HttpError(410, 'Your reservation has expired. Please select your tickets again.');
  if (!o.buyer_name || !o.buyer_email) throw bad('Please enter your details first.');

  await db.query("UPDATE payments SET status = 'cancelled' WHERE order_id = ? AND status = 'pending'", [o.id]);

  // Free orders skip payment
  if (Number(o.total) === 0) {
    const [p] = await db.query("INSERT INTO payments (order_id, method, amount, status) VALUES (?, 'free', 0, 'pending')", [o.id]);
    const r = await orders.finalizePaidOrder(o.id, p.insertId, 'FREE');
    return res.json({ status: 'successful', payment_id: p.insertId, ticket_ids: r.ticketIds || [] });
  }

  const method = ['mpesa', 'card', 'bank'].includes(req.body.method) ? req.body.method : null;
  if (!method) throw bad('Please choose a payment method.');
  const reference = `${o.order_number}-${crypto.randomBytes(3).toString('hex')}`.toUpperCase();

  if (method === 'mpesa') {
    const phone = pay.normalizePhone(req.body.phone);
    if (!pay.isLive()) {
      const [p] = await db.query("INSERT INTO payments (order_id, method, amount, status, phone, provider_ref) VALUES (?, 'mpesa', ?, 'pending', ?, ?)", [o.id, o.total, phone, reference]);
      return res.json({ status: 'pending', payment_id: p.insertId, simulation: true, action: { type: 'stk', message: `Demo mode only: no real M-Pesa prompt was sent to ${phone}.` } });
    }

    // Save the pending payment before contacting Daraja so the checkout has a traceable record.
    const [p] = await db.query(
      "INSERT INTO payments (order_id, method, amount, status, phone, provider_ref) VALUES (?, 'mpesa', ?, 'pending', ?, ?)",
      [o.id, o.total, phone, reference]
    );
    console.info('[SpeedTix Payments] M-Pesa payment requested:', { orderId: o.id, paymentId: p.insertId, amount: Number(o.total), phone });
    try {
      const stk = await pay.mpesaStkPush({ amount: Number(o.total), phone, reference: o.order_number, description: 'SpeedTix ticket' });
      await db.query(
        'UPDATE payments SET checkout_request_id = ?, raw_response = ? WHERE id = ?',
        [stk.checkoutRequestId, JSON.stringify(stk.raw || {}).slice(0, 4000), p.insertId]
      );
      console.info('[SpeedTix Payments] Daraja accepted STK Push:', { orderId: o.id, paymentId: p.insertId, checkoutRequestId: stk.checkoutRequestId });
      return res.json({ status: 'pending', payment_id: p.insertId, action: { type: 'stk', message: stk.customerMessage || `A payment request was sent to ${phone}. Check your phone and enter your M-Pesa PIN.` } });
    } catch (error) {
      await db.query("UPDATE payments SET status = 'failed', raw_response = ? WHERE id = ?", [String(error.message || 'STK request failed').slice(0, 1000), p.insertId]);
      console.error('[SpeedTix Payments] STK Push failed:', { orderId: o.id, paymentId: p.insertId, error: error.message });
      throw error;
    }
  }

  if (method === 'card') {
    if (pay.isLive()) {
      const base = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
      const init = await pay.paystackInit({ email: o.buyer_email, amount: Number(o.total), reference, callbackUrl: `${base}/checkout.html?order=${o.id}`, metadata: { order_id: o.id } });
      const [p] = await db.query("INSERT INTO payments (order_id, method, amount, status, provider_ref) VALUES (?, 'card', ?, 'pending', ?)", [o.id, o.total, reference]);
      return res.json({ status: 'pending', payment_id: p.insertId, action: { type: 'redirect', url: init.url } });
    }
    const [p] = await db.query("INSERT INTO payments (order_id, method, amount, status, provider_ref) VALUES (?, 'card', ?, 'pending', ?)", [o.id, o.total, reference]);
    return res.json({ status: 'pending', payment_id: p.insertId, simulation: true, action: { type: 'card', message: 'Demo mode: no card details are collected. Use the demo buttons below.' } });
  }

  const [p] = await db.query("INSERT INTO payments (order_id, method, amount, status, provider_ref) VALUES (?, 'bank', ?, 'pending', ?)", [o.id, o.total, reference]);
  res.json({
    status: 'pending', payment_id: p.insertId,
    action: { type: 'bank', reference, message: `Pay KSh ${Number(o.total).toLocaleString('en-KE')} by bank transfer using reference ${reference}. Your tickets are issued once the organizer confirms the transfer.` }
  });
});

// GET /api/payments/:id   (poll for status; the server checks with the provider)
exports.paymentStatus = ah(async (req, res) => {
  const [rows] = await db.query('SELECT p.*, o.user_id, o.id AS oid FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = ?', [Number(req.params.id)]);
  const p = rows[0];
  if (!p) throw notFound('Payment not found.');
  if (p.user_id !== req.session.user.id) throw forbidden();

  if (p.status === 'pending' && pay.isLive() && p.method === 'mpesa' && p.checkout_request_id) {
    const seconds = p.last_checked_at ? (Date.now() - new Date(p.last_checked_at).getTime()) / 1000 : 99;
    if (seconds > 4) {
      await db.query('UPDATE payments SET last_checked_at = NOW() WHERE id = ?', [p.id]);
      const q = await pay.mpesaQuery(p.checkout_request_id);
      if (q.done) await settle(p, q.success, q.message);
    }
  }
  if (p.status === 'pending' && pay.isLive() && p.method === 'card' && p.provider_ref) {
    const q = await pay.paystackVerify(p.provider_ref, Number(p.amount));
    if (q.done) await settle(p, q.success, q.message);
  }
  const [fresh] = await db.query('SELECT status FROM payments WHERE id = ?', [p.id]);
  const [tix] = fresh[0].status === 'successful' ? await db.query('SELECT id FROM tickets WHERE order_id = ? ORDER BY id', [p.order_id]) : [[]];
  res.json({ status: fresh[0].status, order_id: p.order_id, ticket_ids: tix.map((t) => t.id) });
});

// Moves a payment to its final state (server side only)
async function settle(payment, success, message) {
  if (success) return orders.finalizePaidOrder(payment.order_id, payment.id, payment.provider_ref);
  await db.query("UPDATE payments SET status = 'failed', raw_response = ? WHERE id = ? AND status = 'pending'", [String(message || 'Payment failed').slice(0, 500), payment.id]);
  const { notify } = require('../services/notify');
  await notify(payment.user_id || (await db.query('SELECT user_id FROM orders WHERE id = ?', [payment.order_id]))[0][0].user_id, {
    type: 'payment_failed', title: 'Payment failed', message: 'Your payment did not go through. Your tickets are still reserved for a few minutes - please try again.', link: `checkout.html?order=${payment.order_id}`
  }, { sms: true });
}

// POST /api/payments/mpesa/callback   (called by Safaricom - no session; we never trust the body, we re-query Safaricom)
exports.mpesaCallback = async (req, res) => {
  // Acknowledge Safaricom quickly; processing and verification happen below.
  res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  try {
    if (!pay.isLive() || !pay.callbackTokenMatches(req.query.token)) {
      console.warn('[SpeedTix Payments] Rejected M-Pesa callback: invalid token or payments are not live.');
      return;
    }
    const cb = req.body?.Body?.stkCallback;
    if (!cb?.CheckoutRequestID) {
      console.warn('[SpeedTix Payments] M-Pesa callback did not contain a CheckoutRequestID.');
      return;
    }
    const [rows] = await db.query(
      "SELECT p.*, o.user_id FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.checkout_request_id = ? AND p.method = 'mpesa' ORDER BY p.id DESC LIMIT 1",
      [cb.CheckoutRequestID]
    );
    if (!rows[0]) {
      console.warn('[SpeedTix Payments] Callback received for unknown CheckoutRequestID:', cb.CheckoutRequestID);
      return;
    }
    const payment = rows[0];
    if (payment.status === 'successful') return;
    await db.query('UPDATE payments SET raw_response = ? WHERE id = ?', [JSON.stringify(cb).slice(0, 4000), payment.id]);
    // Never trust callback metadata as proof of payment: query Daraja directly.
    const q = await pay.mpesaQuery(cb.CheckoutRequestID);
    if (q.done) {
      const items = cb.CallbackMetadata?.Item || [];
      const receiptItem = items.find((i) => i.Name === 'MpesaReceiptNumber');
      const receipt = receiptItem ? String(receiptItem.Value) : payment.provider_ref;
      await settle({ ...payment, provider_ref: receipt }, q.success, q.message);
    }
  } catch (err) {
    console.error('[SpeedTix Payments] M-Pesa callback processing failed:', err.message);
  }
};

// POST /api/payments/paystack/webhook   (signature-verified, then re-verified with Paystack)
exports.paystackWebhook = async (req, res) => {
  res.sendStatus(200);
  try {
    if (!process.env.PAYSTACK_SECRET_KEY || !req.rawBody) return;
    const sig = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(req.rawBody).digest('hex');
    if (sig !== req.get('x-paystack-signature')) return;
    const ref = req.body && req.body.data && req.body.data.reference;
    if (!ref) return;
    const [rows] = await db.query("SELECT * FROM payments WHERE provider_ref = ? AND method = 'card' AND status = 'pending'", [ref]);
    if (!rows[0]) return;
    const q = await pay.paystackVerify(ref, Number(rows[0].amount));
    if (q.done) await settle(rows[0], q.success, q.message);
  } catch (err) { console.error('Paystack webhook error:', err.message); }
};

// POST /api/payments/:id/simulate   { outcome: 'success'|'fail'|'cancel' }  -> ONLY when PAYMENTS_MODE=simulation
exports.simulate = ah(async (req, res) => {
  if (pay.isLive()) throw forbidden('Payment simulation is disabled.');
  const [rows] = await db.query('SELECT p.*, o.user_id FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.id = ?', [Number(req.params.id)]);
  const p = rows[0];
  if (!p) throw notFound('Payment not found.');
  if (p.user_id !== req.session.user.id) throw forbidden();
  if (p.status !== 'pending') throw bad('This payment is already finished.');
  if (!['mpesa', 'card'].includes(p.method)) throw bad('Only M-Pesa and card payments can be simulated.');
  const outcome = req.body.outcome;
  if (outcome === 'success') await settle({ ...p, provider_ref: `SIM${crypto.randomBytes(4).toString('hex').toUpperCase()}` }, true);
  else if (outcome === 'cancel') await db.query("UPDATE payments SET status = 'cancelled' WHERE id = ?", [p.id]);
  else await settle(p, false, 'Simulated failure');
  await audit(req, 'payment.simulate', 'payment', p.id, { outcome });
  res.json({ message: 'Simulated.' });
});

// GET /api/payments/paystack/verify?reference=   (customer returns from the card page)
exports.paystackReturn = ah(async (req, res) => {
  const ref = str(req.query.reference || req.query.trxref, 100);
  const [rows] = await db.query('SELECT p.*, o.user_id FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.provider_ref = ? AND p.method = \'card\'', [ref]);
  const p = rows[0];
  if (!p) throw notFound('Payment not found.');
  if (p.user_id !== req.session.user.id) throw forbidden();
  if (p.status === 'pending' && pay.isLive()) {
    const q = await pay.paystackVerify(ref, Number(p.amount));
    if (q.done) await settle(p, q.success, q.message);
  }
  const [fresh] = await db.query('SELECT status FROM payments WHERE id = ?', [p.id]);
  res.json({ status: fresh[0].status, payment_id: p.id, order_id: p.order_id });
});

// POST /api/organizer/payments/:id/confirm   (organizer of the event / admin confirms a bank transfer)
exports.confirmBank = ah(async (req, res) => {
  const u = req.session.user;
  const [rows] = await db.query(
    'SELECT p.*, o.user_id, e.organizer_id FROM payments p JOIN orders o ON o.id = p.order_id JOIN events e ON e.id = o.event_id WHERE p.id = ?', [Number(req.params.id)]
  );
  const p = rows[0];
  if (!p) throw notFound('Payment not found.');
  if (u.role !== 'super_admin' && p.organizer_id !== u.id) throw forbidden();
  if (p.method !== 'bank' || p.status !== 'pending') throw bad('Only pending bank transfers can be confirmed.');
  await orders.finalizePaidOrder(p.order_id, p.id, str(req.body.reference, 100) || p.provider_ref);
  await audit(req, 'payment.confirm_bank', 'payment', p.id);
  res.json({ message: 'Bank transfer confirmed. Tickets were issued.' });
});
