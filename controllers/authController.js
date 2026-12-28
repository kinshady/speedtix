const bcrypt = require('bcrypt');
const db = require('../config/database');
const { ah, HttpError, bad, EMAIL_RE, NAME_RE, PHONE_RE, str } = require('../utils/http');
const totp = require('../services/totp');
const { csrfToken } = require('../middleware/csrf');
const { audit } = require('../services/audit');
const crypto = require('crypto');
const { sendEmail, sendSms, notify } = require('../services/notify');

const HOME = { super_admin: 'admin.html', organizer: 'organizer.html', staff: 'staff.html', attendee: 'dashboard.html' };

const publicUser = (u) => ({
  id: u.id, full_name: u.full_name, email: u.email, role: u.role,
  phone: u.phone || null, profile_photo: u.profile_photo || null
});

// GET /api/auth/csrf
// Persist the session before returning its token. This prevents a first-request
// race where the browser receives a token before the session store has saved it.
exports.csrf = (req, res, next) => {
  const token = csrfToken(req);
  req.session.save((err) => {
    if (err) return next(err);
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.json({ token });
  });
};

// POST /api/auth/register  (attendee or organizer; staff are added by organizers, admins by the Super Admin)
exports.register = ah(async (req, res) => {
  const full_name = str(req.body.full_name, 100);
  const email = str(req.body.email, 150).toLowerCase();
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm_password || '');
  const phone = str(req.body.phone, 30);
  const organization = str(req.body.organization, 150);
  const role = req.body.account_type === 'organizer' ? 'organizer' : 'attendee';

  if (!full_name || !email || !password || !confirm) throw bad('All fields are required.');
  if (full_name.length < 2) throw bad('Full name must be between 2 and 100 characters.');
  if (!NAME_RE.test(full_name)) throw bad('Full name can only contain letters, spaces, hyphens and apostrophes (no numbers).');
  if (!EMAIL_RE.test(email)) throw bad('Please enter a valid email address.');
  if (phone && !PHONE_RE.test(phone)) throw bad('Please enter a valid phone number.');
  if (password.length < 6 || password.length > 72) throw bad('Password must be between 6 and 72 characters.');
  if (password !== confirm) throw bad('Passwords do not match.');

  const [existing] = await db.query('SELECT id FROM users WHERE email = ?', [email]);
  if (existing.length) throw new HttpError(409, 'Email already exists.');

  const hash = await bcrypt.hash(password, 10);
  const [r] = await db.query(
    'INSERT INTO users (full_name, email, password, role, phone, organization) VALUES (?, ?, ?, ?, ?, ?)',
    [full_name, email, hash, role, phone || null, role === 'organizer' ? organization || null : null]
  );
  await audit(req, 'user.register', 'user', r.insertId, { role }, r.insertId);
  res.status(201).json({ message: 'Registration successful. You can now log in.' });
});

// POST /api/auth/login   (step 2 of 2FA: send the same request again with "code")
exports.login = ah(async (req, res) => {
  const email = str(req.body.email, 150).toLowerCase();
  const password = String(req.body.password || '');
  const code = str(req.body.code, 10);
  if (!email || !password) throw bad('Email and password are required.');

  const [rows] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password))) {
    await audit(req, 'auth.login_failed', 'user', user ? user.id : null, { email }, user ? user.id : null);
    throw new HttpError(401, 'Invalid email or password.');
  }
  if (user.status === 'suspended') throw new HttpError(403, 'Your account has been suspended. Please contact support.');
  if (user.status !== 'active') throw new HttpError(403, 'Your account is inactive. Please contact support.');

  if (user.totp_enabled) {
    if (!code) return res.json({ requires_2fa: true });
    if (!totp.verify(user.totp_secret, code)) throw new HttpError(401, 'Invalid verification code.');
  }

  const sessionUser = { id: user.id, full_name: user.full_name, email: user.email, role: user.role };
  await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
  req.session.user = sessionUser;
  await db.query('UPDATE users SET last_login = NOW() WHERE id = ?', [user.id]);
  await audit(req, 'auth.login', 'user', user.id, null, user.id);
  const newCsrf = csrfToken(req);
  // Save the regenerated authenticated session before the browser navigates.
  await new Promise((resolve, reject) => req.session.save((err) => err ? reject(err) : resolve()));
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.json({
    message: 'Login successful.',
    user: publicUser(user),
    redirect: user.must_change_password ? 'profile.html?force=1' : HOME[user.role],
    csrf: newCsrf
  });
});

// POST /api/auth/logout
exports.logout = (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.json({ message: 'Logged out successfully.' });
  });
};

// GET /api/auth/me   (guests get user: null)
exports.me = ah(async (req, res) => {
  const token = csrfToken(req);
  // Make sure the session containing this token is committed before it is used.
  await new Promise((resolve, reject) => req.session.save((err) => err ? reject(err) : resolve()));
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const s = req.session.user;
  if (!s) return res.json({ user: null, csrf: token });
  const [rows] = await db.query('SELECT id, full_name, email, role, phone, profile_photo, must_change_password FROM users WHERE id = ?', [s.id]);
  const [unread] = await db.query('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', [s.id]);
  res.json({ user: { ...rows[0], unread: Number(unread[0].n) }, csrf: token });
});

exports.HOME = HOME;

// ============================================================
// Forgot password: one-time code (OTP) by email or SMS -> verify -> choose a new password
// - the answer never reveals whether an account exists
// - the code is stored only as a keyed hash, expires in 10 minutes, allows 5 attempts, one use
// ============================================================
const OTP_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const COOLDOWN_SECONDS = 60;
const MAX_PER_HOUR = 5;

const otpHash = (otp, id) => crypto.createHmac('sha256', process.env.SESSION_SECRET || 'speedtix-dev-secret').update(`${otp}:${id}`).digest('hex');
const last9 = (v) => String(v || '').replace(/\D/g, '').slice(-9);

// POST /api/auth/forgot   { identifier: email or phone }
exports.forgot = ah(async (req, res) => {
  const ident = str(req.body.identifier, 150);
  if (!ident) throw bad('Enter your email address or phone number.');
  const isEmail = ident.includes('@');
  if (isEmail && !EMAIL_RE.test(ident)) throw bad('Please enter a valid email address.');
  if (!isEmail && last9(ident).length < 9) throw bad('Please enter a valid phone number.');

  const channel = isEmail ? 'email' : 'sms';
  const generic = {
    message: `If an account matches, a 6-digit code was sent to your ${isEmail ? 'email' : 'phone'}. It expires in ${OTP_MINUTES} minutes.`,
    channel, cooldown: COOLDOWN_SECONDS
  };
  req.session.reset = { rowId: null, verified: false, attempts: 0 };

  // find exactly one active account
  let user = null;
  if (isEmail) {
    const [rows] = await db.query('SELECT id, full_name, email, phone, status FROM users WHERE email = ?', [ident.toLowerCase()]);
    user = rows[0] || null;
  } else {
    const [rows] = await db.query(
      "SELECT id, full_name, email, phone, status FROM users WHERE phone IS NOT NULL AND REPLACE(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '+', ''), '(', '') LIKE ?",
      [`%${last9(ident)}`]
    );
    const matches = rows.filter((r) => last9(r.phone) === last9(ident));
    user = matches.length === 1 ? matches[0] : null; // a number shared by several accounts is never used for reset
  }
  if (!user || user.status !== 'active') return res.json(generic);

  // throttle: 1 code per minute, 5 per hour per account
  const [recent] = await db.query('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 60 SECOND)', [user.id]);
  const [hour] = await db.query('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)', [user.id]);
  if (Number(recent[0].n) > 0 || Number(hour[0].n) >= MAX_PER_HOUR) {
    // keep the person's existing pending code usable
    const [open] = await db.query('SELECT id FROM password_resets WHERE user_id = ? AND used_at IS NULL AND expires_at > NOW() ORDER BY id DESC LIMIT 1', [user.id]);
    if (open[0]) req.session.reset.rowId = open[0].id;
    return res.json(generic);
  }

  await db.query('UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL', [user.id]); // older codes stop working
  const destination = isEmail ? user.email : user.phone;
  const [ins] = await db.query(
    "INSERT INTO password_resets (user_id, channel, destination, otp_hash, expires_at) VALUES (?, ?, ?, '', DATE_ADD(NOW(), INTERVAL ? MINUTE))",
    [user.id, channel, destination, OTP_MINUTES]
  );
  const otp = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await db.query('UPDATE password_resets SET otp_hash = ? WHERE id = ?', [otpHash(otp, ins.insertId), ins.insertId]);
  req.session.reset.rowId = ins.insertId;

  const text = `Your SpeedTix password reset code is ${otp}. It expires in ${OTP_MINUTES} minutes. If you did not ask for this, ignore this message - your password has not changed.`;
  const providerReady = isEmail ? !!process.env.SMTP_HOST : !!(process.env.AT_API_KEY && process.env.AT_USERNAME);
  if (!providerReady) console.log(`[SpeedTix DEV] ${channel === 'email' ? 'Email' : 'SMS'} provider not configured - password reset code for ${destination}: ${otp}`);
  // sent in the background so the response time does not reveal whether the account exists
  (isEmail ? sendEmail(destination, 'Your SpeedTix password reset code', text) : sendSms(destination, text)).catch(() => {});
  await audit(req, 'auth.forgot_password', 'user', user.id, { channel }, user.id);
  res.json(generic);
});

// POST /api/auth/forgot/verify   { code }
exports.forgotVerify = ah(async (req, res) => {
  const flow = req.session.reset;
  const code = str(req.body.code, 10);
  if (!flow) throw bad('Please request a code first.');
  if (!/^\d{6}$/.test(code)) throw bad('Enter the 6-digit code.');
  const wrong = () => { throw bad('Incorrect or expired code. Please check it or request a new one.'); };
  flow.attempts = (flow.attempts || 0) + 1;
  if (flow.attempts > MAX_ATTEMPTS + 2) throw new HttpError(429, 'Too many attempts. Please request a new code.');
  if (!flow.rowId) wrong();

  const [rows] = await db.query('SELECT * FROM password_resets WHERE id = ? AND used_at IS NULL AND expires_at > NOW()', [flow.rowId]);
  const row = rows[0];
  if (!row) wrong();
  if (row.attempts >= MAX_ATTEMPTS) throw new HttpError(429, 'Too many wrong attempts. Please request a new code.');

  const good = otpHash(code, row.id);
  const same = good.length === row.otp_hash.length && crypto.timingSafeEqual(Buffer.from(good), Buffer.from(row.otp_hash));
  if (!same) {
    await db.query('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?', [row.id]);
    wrong();
  }
  await db.query('UPDATE password_resets SET verified_at = NOW() WHERE id = ?', [row.id]);
  flow.verified = true;
  res.json({ message: 'Code verified. Choose your new password.' });
});

// POST /api/auth/forgot/reset   { new_password, confirm_password }
exports.forgotReset = ah(async (req, res) => {
  const flow = req.session.reset;
  if (!flow || !flow.verified || !flow.rowId) throw new HttpError(403, 'Please verify the code we sent you first.');
  const pass = String(req.body.new_password || ''), confirm = String(req.body.confirm_password || '');
  if (pass.length < 6 || pass.length > 72) throw bad('Password must be between 6 and 72 characters.');
  if (pass !== confirm) throw bad('Passwords do not match.');

  const [rows] = await db.query(
    'SELECT * FROM password_resets WHERE id = ? AND verified_at IS NOT NULL AND used_at IS NULL AND verified_at > DATE_SUB(NOW(), INTERVAL 15 MINUTE)', [flow.rowId]
  );
  const row = rows[0];
  if (!row) throw new HttpError(410, 'This reset session expired. Please request a new code.');

  await db.query('UPDATE users SET password = ?, must_change_password = 0 WHERE id = ?', [await bcrypt.hash(pass, 10), row.user_id]);
  await db.query('UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL', [row.user_id]);
  delete req.session.reset;
  await audit(req, 'auth.password_reset', 'user', row.user_id, null, row.user_id);
  await notify(row.user_id, { type: 'security', title: 'Your password was changed', message: 'Your SpeedTix password was reset. If this was not you, contact support immediately.', link: 'login.html' }, { sms: true });
  res.json({ message: 'Your password has been reset. You can now log in.' });
});
