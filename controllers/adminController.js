// Super Administrator: dashboard, users, events moderation, payments, audit logs, settings, payouts.
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const db = require('../config/database');
const { ROLES } = require('../middleware/authMiddleware');
const { ah, HttpError, bad, notFound, forbidden, str, intOr, numOr, EMAIL_RE, NAME_RE, PHONE_RE } = require('../utils/http');
const { analytics, parseRange } = require('../services/analytics');
const settingsSvc = require('../services/settings');
const { notify } = require('../services/notify');
const { audit } = require('../services/audit');
const eventCtl = require('./organizerEventController');

exports.dashboard = ah(async (req, res) => {
  res.json(await analytics({}, parseRange(req.query)));
});

// v1 compatibility: simple all-time numbers
exports.statistics = ah(async (req, res) => {
  const r = parseRange({ range: 'custom', from: '2000-01-01', to: new Date().toLocaleDateString('en-CA') });
  const a = await analytics({}, r);
  res.json({ statistics: { total_events: a.kpis.total_events, total_users: a.kpis.total_users, tickets_sold: a.kpis.tickets_sold, total_revenue: a.kpis.total_revenue } });
});

// ---------------------------------------------------------------- users
exports.listUsers = ah(async (req, res) => {
  const where = [];
  const params = [];
  const q = str(req.query.q, 80);
  if (q) { where.push('(u.full_name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (ROLES.includes(req.query.role)) { where.push('u.role = ?'); params.push(req.query.role); }
  if (['active', 'inactive', 'suspended'].includes(req.query.status)) { where.push('u.status = ?'); params.push(req.query.status); }
  const limit = Math.min(Math.max(intOr(req.query.limit, 20), 1), 100);
  const page = Math.max(intOr(req.query.page, 1), 1);
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const [cnt] = await db.query(`SELECT COUNT(*) AS n FROM users u ${W}`, params);
  const [users] = await db.query(
    `SELECT u.id, u.full_name, u.email, u.phone, u.role, u.status, u.is_primary, u.organization, u.created_at, u.last_login, u.totp_enabled,
            (SELECT COUNT(*) FROM events e WHERE e.organizer_id = u.id) AS events_count,
            (SELECT COUNT(*) FROM tickets t WHERE t.user_id = u.id) AS tickets_count
     FROM users u ${W} ORDER BY u.id ASC LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]
  );
  res.json({ users, page, pages: Math.max(1, Math.ceil(cnt[0].n / limit)), total: Number(cnt[0].n) });
});

async function targetUser(id) {
  const [rows] = await db.query('SELECT * FROM users WHERE id = ?', [Number(id)]);
  if (!rows[0]) throw notFound('User not found.');
  return rows[0];
}

async function activeAdminCount() {
  const [r] = await db.query("SELECT COUNT(*) AS n FROM users WHERE role = 'super_admin' AND status = 'active'");
  return Number(r[0].n);
}

exports.createUser = ah(async (req, res) => {
  const name = str(req.body.full_name, 100), email = str(req.body.email, 150).toLowerCase(), phone = str(req.body.phone, 30);
  const role = req.body.role;
  if (name.length < 2 || !NAME_RE.test(name)) throw bad('Full name can only contain letters, spaces, hyphens and apostrophes (no numbers).');
  if (!EMAIL_RE.test(email)) throw bad('Please enter a valid email address.');
  if (phone && !PHONE_RE.test(phone)) throw bad('Please enter a valid phone number.');
  if (!ROLES.includes(role)) throw bad('Choose one of the four roles.');
  const [dup] = await db.query('SELECT id FROM users WHERE email = ?', [email]);
  if (dup.length) throw new HttpError(409, 'Email already exists.');
  const temp = crypto.randomBytes(6).toString('base64url');
  const [r] = await db.query(
    'INSERT INTO users (full_name, email, password, role, phone, organization, must_change_password) VALUES (?, ?, ?, ?, ?, ?, 1)',
    [name, email, await bcrypt.hash(temp, 10), role, phone || null, str(req.body.organization, 150) || null]
  );
  await audit(req, 'admin.create_user', 'user', r.insertId, { role });
  res.status(201).json({ message: 'User created. Share the temporary password securely - it is shown only once.', id: r.insertId, temp_password: temp });
});

exports.updateUser = ah(async (req, res) => {
  const me = req.session.user;
  const u = await targetUser(req.params.id);
  const name = str(req.body.full_name, 100), email = str(req.body.email, 150).toLowerCase(), phone = str(req.body.phone, 30);
  const role = req.body.role || u.role;
  if (name.length < 2 || !NAME_RE.test(name)) throw bad('Full name can only contain letters, spaces, hyphens and apostrophes (no numbers).');
  if (!EMAIL_RE.test(email)) throw bad('Please enter a valid email address.');
  if (phone && !PHONE_RE.test(phone)) throw bad('Please enter a valid phone number.');
  if (!ROLES.includes(role)) throw bad('Choose one of the four roles.');
  if (role !== u.role) {
    if (u.is_primary) throw bad('The primary Super Administrator role cannot be changed.');
    if (u.id === me.id) throw bad('You cannot change your own role.');
    if (u.role === 'super_admin' && (await activeAdminCount()) <= 1) throw bad('At least one active Super Administrator is required.');
  }
  if (email !== u.email) {
    const [dup] = await db.query('SELECT id FROM users WHERE email = ? AND id <> ?', [email, u.id]);
    if (dup.length) throw new HttpError(409, 'Email already exists.');
  }
  await db.query('UPDATE users SET full_name = ?, email = ?, phone = ?, role = ?, organization = ? WHERE id = ?', [name, email, phone || null, role, str(req.body.organization, 150) || null, u.id]);
  await audit(req, 'admin.update_user', 'user', u.id, role !== u.role ? { role_from: u.role, role_to: role } : null);
  res.json({ message: 'User updated.' });
});

exports.setUserStatus = ah(async (req, res) => {
  const me = req.session.user;
  const u = await targetUser(req.params.id);
  const status = req.body.status;
  if (!['active', 'inactive', 'suspended'].includes(status)) throw bad('Choose active, inactive or suspended.');
  if (status !== 'active') {
    if (u.is_primary) throw bad('The primary Super Administrator cannot be deactivated or suspended.');
    if (u.id === me.id) throw bad('You cannot deactivate your own account.');
    if (u.role === 'super_admin' && (await activeAdminCount()) <= 1) throw bad('At least one active Super Administrator is required.');
  }
  await db.query('UPDATE users SET status = ? WHERE id = ?', [status, u.id]);
  await audit(req, `admin.user_${status}`, 'user', u.id);
  if (status !== 'active') await notify(u.id, { type: 'account', title: 'Account status changed', message: `Your account is now ${status}. Contact support if you think this is a mistake.`, link: 'index.html' }, { sms: false });
  res.json({ message: `User is now ${status}.` });
});

exports.resetPassword = ah(async (req, res) => {
  const u = await targetUser(req.params.id);
  const temp = crypto.randomBytes(6).toString('base64url');
  await db.query('UPDATE users SET password = ?, must_change_password = 1 WHERE id = ?', [await bcrypt.hash(temp, 10), u.id]);
  await audit(req, 'admin.reset_password', 'user', u.id);
  res.json({ message: 'Password reset. The user must change it at next login. Share the temporary password securely - it is shown only once.', temp_password: temp });
});

exports.deleteUser = ah(async (req, res) => {
  const me = req.session.user;
  const u = await targetUser(req.params.id);
  if (u.is_primary) throw bad('The primary Super Administrator cannot be deleted.');
  if (u.id === me.id) throw bad('You cannot delete your own account.');
  if (u.role === 'super_admin' && (await activeAdminCount()) <= 1) throw bad('At least one active Super Administrator is required.');
  const [[c]] = await db.query('SELECT (SELECT COUNT(*) FROM orders WHERE user_id = ?) AS o, (SELECT COUNT(*) FROM events WHERE organizer_id = ?) AS e, (SELECT COUNT(*) FROM tickets WHERE user_id = ?) AS t', [u.id, u.id, u.id]).then((r) => [[r[0][0]]]);
  if (Number(c.o) + Number(c.e) + Number(c.t) > 0) throw new HttpError(409, 'This user has orders, tickets or events. Deactivate or suspend the account instead of deleting it.');
  await db.query('DELETE FROM users WHERE id = ?', [u.id]);
  await audit(req, 'admin.delete_user', 'user', u.id, { email: u.email });
  res.json({ message: 'User deleted.' });
});

// ---------------------------------------------------------------- events
exports.listEvents = ah(async (req, res) => {
  res.json(await eventCtl.listWithStats({
    status: str(req.query.status, 20), category: str(req.query.category, 60), q: str(req.query.q, 100),
    organizerId: req.query.organizer ? Number(req.query.organizer) : null, page: req.query.page, limit: req.query.limit
  }));
});

async function moderate(req, res, action) {
  const [rows] = await db.query('SELECT * FROM events WHERE id = ?', [Number(req.params.id)]);
  const ev = rows[0];
  if (!ev) throw notFound('Event not found.');
  const reason = str(req.body.reason, 300);
  const tell = (title, message) => (ev.organizer_id ? notify(ev.organizer_id, { type: 'event_approval', title, message, link: 'organizer.html' }, { sms: false }) : null);

  if (action === 'approve') {
    if (ev.status !== 'pending') throw bad('Only events waiting for approval can be approved.');
    await db.query("UPDATE events SET status = 'published', published_at = NOW(), approved_by = ?, approved_at = NOW(), rejected_reason = NULL WHERE id = ?", [req.session.user.id, ev.id]);
    await tell('Event approved', `"${ev.title}" was approved and is now live.`);
  } else if (action === 'reject') {
    if (ev.status !== 'pending') throw bad('Only events waiting for approval can be rejected.');
    if (reason.length < 3) throw bad('Please give a reason for rejecting this event.');
    await db.query("UPDATE events SET status = 'rejected', rejected_reason = ? WHERE id = ?", [reason, ev.id]);
    await tell('Event rejected', `"${ev.title}" was not approved. Reason: ${reason}. You can edit it and submit again.`);
  } else if (action === 'publish') {
    if (!['draft', 'rejected', 'suspended', 'pending'].includes(ev.status)) throw bad('This event cannot be published from its current status.');
    const conn = await db.getConnection();
    let missing;
    try { missing = await eventCtl.missingForPublish(conn, ev); } finally { conn.release(); }
    if (missing.length) throw bad(`Cannot publish yet. Missing: ${missing.join(', ')}.`);
    await db.query("UPDATE events SET status = 'published', published_at = COALESCE(published_at, NOW()), approved_by = ?, approved_at = NOW(), rejected_reason = NULL WHERE id = ?", [req.session.user.id, ev.id]);
    await tell('Event published', `"${ev.title}" was published by an administrator.`);
  } else if (action === 'unpublish') {
    if (ev.status !== 'published') throw bad('Only published events can be unpublished.');
    const [t] = await db.query("SELECT COUNT(*) AS c FROM tickets WHERE event_id = ? AND status IN ('valid','used')", [ev.id]);
    if (Number(t[0].c) > 0) throw bad('This event has tickets sold. Suspend or cancel it instead.');
    await db.query("UPDATE events SET status = 'draft' WHERE id = ?", [ev.id]);
    await tell('Event unpublished', `"${ev.title}" was unpublished.`);
  } else if (action === 'suspend') {
    if (!['published', 'pending'].includes(ev.status)) throw bad('Only published events can be suspended.');
    if (reason.length < 3) throw bad('Please give a reason for suspending this event.');
    await db.query("UPDATE events SET status = 'suspended', rejected_reason = ? WHERE id = ?", [reason, ev.id]);
    await tell('Event suspended', `"${ev.title}" was suspended. Reason: ${reason}.`);
  } else if (action === 'cancel') {
    if (['cancelled', 'completed'].includes(ev.status)) throw bad('This event is already cancelled or completed.');
    if (reason.length < 3) throw bad('Please give a reason for cancelling this event.');
    const n = await eventCtl.cancelEventCore(req, ev, reason);
    await tell('Event cancelled', `"${ev.title}" was cancelled by an administrator. Reason: ${reason}.`);
    return res.json({ message: `Event cancelled. ${n} ticket(s) refunded.` });
  }
  await audit(req, `admin.event_${action}`, 'event', ev.id, reason ? { reason } : null);
  res.json({ message: `Event ${action} done.` });
}
exports.moderate = (action) => ah((req, res) => moderate(req, res, action));

// ---------------------------------------------------------------- payments / audit / settings / payouts
exports.listPayments = ah(async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.status) { where.push('p.status = ?'); params.push(str(req.query.status, 20)); }
  if (req.query.method) { where.push('p.method = ?'); params.push(str(req.query.method, 20)); }
  const limit = 25;
  const page = Math.max(intOr(req.query.page, 1), 1);
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const [cnt] = await db.query(`SELECT COUNT(*) AS n FROM payments p ${W}`, params);
  const [rows] = await db.query(
    `SELECT p.id, p.method, p.amount, p.status, p.provider_ref, p.created_at, o.order_number, o.status AS order_status, o.buyer_name, e.title AS event_title
     FROM payments p JOIN orders o ON o.id = p.order_id JOIN events e ON e.id = o.event_id ${W} ORDER BY p.id DESC LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]
  );
  res.json({ payments: rows, page, pages: Math.max(1, Math.ceil(cnt[0].n / limit)) });
});

exports.auditLogs = ah(async (req, res) => {
  const where = [];
  const params = [];
  const q = str(req.query.q, 60);
  if (q) { where.push('(a.action LIKE ? OR u.full_name LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  const limit = 50;
  const page = Math.max(intOr(req.query.page, 1), 1);
  const W = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const [cnt] = await db.query(`SELECT COUNT(*) AS n FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ${W}`, params);
  const [rows] = await db.query(
    `SELECT a.id, a.action, a.entity_type, a.entity_id, a.details, a.ip, a.created_at, u.full_name AS actor
     FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ${W} ORDER BY a.id DESC LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]
  );
  res.json({ logs: rows, page, pages: Math.max(1, Math.ceil(cnt[0].n / limit)) });
});

exports.getSettings = ah(async (req, res) => res.json({ settings: await settingsSvc.getAll() }));

exports.saveSettings = ah(async (req, res) => {
  const b = req.body || {};
  const out = {};
  const text = (key, max, label, required) => {
    if (b[key] === undefined) return;
    const v = str(b[key], max + 1);
    if (v.length > max) throw bad(`${label} must be ${max} characters or less.`);
    if (required && !v) throw bad(`${label} cannot be empty.`);
    out[key] = v;
  };
  const url = (key, label) => {
    if (b[key] === undefined) return;
    const v = str(b[key], 300);
    if (v && !/^https?:\/\/[^\s]+\.[^\s]+$/i.test(v)) throw bad(`${label} must be a full link starting with https://`);
    out[key] = v;
  };
  const phone = (key, label) => {
    if (b[key] === undefined) return;
    const v = str(b[key], 30);
    if (v && !PHONE_RE.test(v)) throw bad(`${label} is not a valid phone number.`);
    out[key] = v;
  };
  text('site_name', 60, 'Site name', true);
  text('company_address', 200, 'Address', false);
  text('business_hours', 100, 'Opening hours', false);
  if (b.support_email !== undefined) {
    const e = str(b.support_email, 150).toLowerCase();
    if (!EMAIL_RE.test(e)) throw bad('Enter a valid contact email address.');
    out.support_email = e;
  }
  phone('company_phone', 'Phone number');
  phone('whatsapp_number', 'WhatsApp number');
  url('facebook_url', 'Facebook link');
  url('x_url', 'X (Twitter) link');
  url('instagram_url', 'Instagram link');

  const num = (key, min, max, label) => {
    if (b[key] === undefined) return;
    const n = numOr(b[key]);
    if (n === null || n < min || n > max) throw bad(`${label} must be between ${min} and ${max}.`);
    out[key] = String(n);
  };
  num('platform_fee_percent', 0, 50, 'Platform fee');
  num('order_hold_minutes', 5, 60, 'Checkout hold time');
  num('waitlist_window_minutes', 5, 240, 'Waitlist purchase window');
  if (b.require_event_approval !== undefined) out.require_event_approval = b.require_event_approval ? '1' : '0';

  for (const [k, v] of Object.entries(out)) {
    await db.query('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', [k, v]);
  }
  await audit(req, 'admin.save_settings', 'settings', null, out);
  res.json({ message: 'Settings saved. The Contact Us section and footer now show your new details.', settings: await settingsSvc.getAll() });
});

exports.listPayouts = ah(async (req, res) => {
  const [rows] = await db.query('SELECT p.*, u.full_name AS organizer_name, u.email AS organizer_email FROM payouts p JOIN users u ON u.id = p.organizer_id ORDER BY (p.status = \'requested\') DESC, p.requested_at DESC LIMIT 200');
  res.json({ payouts: rows });
});

exports.updatePayout = ah(async (req, res) => {
  const [rows] = await db.query('SELECT * FROM payouts WHERE id = ?', [Number(req.params.id)]);
  const p = rows[0];
  if (!p) throw notFound('Payout not found.');
  if (p.status !== 'requested') throw new HttpError(409, 'This payout was already handled.');
  const status = req.body.status;
  if (!['paid', 'rejected'].includes(status)) throw bad('Choose paid or rejected.');
  const ref = str(req.body.reference, 100);
  if (status === 'paid' && !ref) throw bad('Enter the payment reference (e.g. M-Pesa code).');
  await db.query('UPDATE payouts SET status = ?, reference = ?, paid_at = IF(? = \'paid\', NOW(), NULL) WHERE id = ?', [status, ref || null, status, p.id]);
  await notify(p.organizer_id, { type: 'payout', title: `Payout ${status}`, message: `Your payout of KSh ${Number(p.amount).toLocaleString('en-KE')} was ${status}.${ref ? ' Reference: ' + ref : ''}`, link: 'organizer.html#payouts' }, { sms: true });
  await audit(req, `admin.payout_${status}`, 'payout', p.id);
  res.json({ message: `Payout marked ${status}.` });
});
