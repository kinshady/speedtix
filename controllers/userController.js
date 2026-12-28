const bcrypt = require('bcrypt');
const QRCode = require('qrcode');
const db = require('../config/database');
const { ah, HttpError, bad, NAME_RE, PHONE_RE, str } = require('../utils/http');
const totp = require('../services/totp');
const images = require('../services/images');
const { audit } = require('../services/audit');

const SAFE = 'id, full_name, email, role, phone, profile_photo, organization, organization_info, interests, totp_enabled, must_change_password, created_at, last_login';

// GET /api/users/profile
exports.getProfile = ah(async (req, res) => {
  const [rows] = await db.query(`SELECT ${SAFE} FROM users WHERE id = ?`, [req.session.user.id]);
  res.json({ profile: rows[0] });
});

// PUT /api/users/profile   (name, phone, organization, interests, optional password change)
exports.updateProfile = ah(async (req, res) => {
  const user = req.session.user;
  const full_name = str(req.body.full_name, 100);
  const phone = str(req.body.phone, 30);
  const organization = str(req.body.organization, 150);
  const organization_info = str(req.body.organization_info, 2000);
  const interests = str(req.body.interests, 500);
  const current = String(req.body.current_password || '');
  const next = String(req.body.new_password || '');

  if (full_name.length < 2) throw bad('Full name must be between 2 and 100 characters.');
  if (!NAME_RE.test(full_name)) throw bad('Full name can only contain letters, spaces, hyphens and apostrophes (no numbers).');
  if (phone && !PHONE_RE.test(phone)) throw bad('Please enter a valid phone number.');

  const sets = ['full_name = ?', 'phone = ?', 'interests = ?'];
  const params = [full_name, phone || null, interests || null];
  if (user.role === 'organizer' || user.role === 'super_admin') {
    sets.push('organization = ?', 'organization_info = ?');
    params.push(organization || null, organization_info || null);
  }

  if (next) {
    if (next.length < 6 || next.length > 72) throw bad('New password must be between 6 and 72 characters.');
    const [rows] = await db.query('SELECT password, must_change_password FROM users WHERE id = ?', [user.id]);
    if (!current || !(await bcrypt.compare(current, rows[0].password))) throw bad('Current password is incorrect.');
    sets.push('password = ?', 'must_change_password = 0');
    params.push(await bcrypt.hash(next, 10));
  }
  await db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...params, user.id]);
  req.session.user.full_name = full_name;
  await audit(req, 'user.update_profile', 'user', user.id, { password_changed: !!next });
  res.json({ message: 'Profile updated successfully.' });
});

// POST /api/users/photo  (multipart, field "photo")
exports.uploadPhoto = ah(async (req, res) => {
  if (!req.file) throw bad('Please select an image.');
  const [old] = await db.query('SELECT profile_photo FROM users WHERE id = ?', [req.session.user.id]);
  const path = await images.processAvatar(req.file.buffer, req.session.user.id);
  await db.query('UPDATE users SET profile_photo = ? WHERE id = ?', [path, req.session.user.id]);
  if (old[0] && old[0].profile_photo) await images.removeFiles([old[0].profile_photo]);
  res.json({ message: 'Profile photo updated.', profile_photo: path });
});

exports.removePhoto = ah(async (req, res) => {
  const [old] = await db.query('SELECT profile_photo FROM users WHERE id = ?', [req.session.user.id]);
  await db.query('UPDATE users SET profile_photo = NULL WHERE id = ?', [req.session.user.id]);
  if (old[0] && old[0].profile_photo) await images.removeFiles([old[0].profile_photo]);
  res.json({ message: 'Profile photo removed.' });
});

// ---- Two-factor authentication ----
exports.twoFaSetup = ah(async (req, res) => {
  const secret = totp.generateSecret();
  req.session.totp_pending = secret;
  const url = totp.otpauthUrl(req.session.user.email, secret);
  res.json({ secret, otpauth_url: url, qr: await QRCode.toDataURL(url, { width: 220, margin: 1 }) });
});

exports.twoFaEnable = ah(async (req, res) => {
  const secret = req.session.totp_pending;
  if (!secret) throw bad('Start the 2FA setup first.');
  if (!totp.verify(secret, req.body.code)) throw bad('Invalid verification code. Check the code in your authenticator app.');
  await db.query('UPDATE users SET totp_secret = ?, totp_enabled = 1 WHERE id = ?', [secret, req.session.user.id]);
  delete req.session.totp_pending;
  await audit(req, 'user.2fa_enabled', 'user', req.session.user.id);
  res.json({ message: 'Two-factor authentication is now on.' });
});

exports.twoFaDisable = ah(async (req, res) => {
  const [rows] = await db.query('SELECT password, totp_secret FROM users WHERE id = ?', [req.session.user.id]);
  if (!(await bcrypt.compare(String(req.body.password || ''), rows[0].password))) throw bad('Password is incorrect.');
  if (!totp.verify(rows[0].totp_secret, req.body.code)) throw bad('Invalid verification code.');
  await db.query('UPDATE users SET totp_secret = NULL, totp_enabled = 0 WHERE id = ?', [req.session.user.id]);
  await audit(req, 'user.2fa_disabled', 'user', req.session.user.id);
  res.json({ message: 'Two-factor authentication is now off.' });
});

// GET /api/users/stats  (kept from v1: attendee dashboard numbers)
exports.getCustomerStats = ah(async (req, res) => {
  const [rows] = await db.query(
    `SELECT COALESCE(SUM(t.quantity), 0) AS tickets_purchased, COALESCE(SUM(t.total_price), 0) AS total_spent,
            COUNT(DISTINCT CASE WHEN COALESCE(e.end_date, e.event_date) >= CURDATE() THEN e.id END) AS upcoming_events
     FROM tickets t JOIN events e ON e.id = t.event_id WHERE t.user_id = ? AND t.status IN ('valid', 'used')`,
    [req.session.user.id]
  );
  const s = rows[0];
  res.json({ stats: { tickets_purchased: Number(s.tickets_purchased), upcoming_events: Number(s.upcoming_events), total_spent: Number(s.total_spent) } });
});
