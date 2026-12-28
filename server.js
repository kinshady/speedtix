require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcrypt');
const db = require('./config/database');
const { migrate } = require('./database/migrate');
const { csrfProtect } = require('./middleware/csrf');
const { HttpError } = require('./utils/http');
const orders = require('./services/orders');
const checkout = require('./controllers/checkoutController');
const seo = require('./controllers/seoController');
const { HOME } = require('./controllers/authController');

const app = express();
const PORT = process.env.PORT || 3000;
const SECURE = String(process.env.BASE_URL || '').startsWith('https');
if (SECURE) app.set('trust proxy', 1);

// ---------- Security headers (CSP allows only our own scripts + cdnjs for the QR-scanner fallback) ----------
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://cdnjs.cloudflare.com'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      connectSrc: ["'self'"],
      mediaSrc: ["'self'", 'blob:'],
      frameSrc: ['https://www.openstreetmap.org'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

app.use(express.json({ limit: '1mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'speedtix-dev-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: SECURE, maxAge: 1000 * 60 * 60 * 24 }
}));

// ---------- Public SEO routes + uploaded images ----------
app.get('/robots.txt', seo.robots);
app.get('/sitemap.xml', seo.sitemap);
app.get('/event/:slug', seo.eventPage);
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), { maxAge: '30d', immutable: true }));

// ---------- Payment provider callbacks (server-to-server: no session, no CSRF; verified inside) ----------
app.post('/api/payments/mpesa/callback', checkout.mpesaCallback);
app.post('/api/payments/paystack/webhook', checkout.paystackWebhook);

// ---------- Keep session role/status in sync with the database ----------
// (a suspended user or a changed role takes effect on the very next request)
async function refreshUser(req, res, next) {
  try {
    const s = req.session.user;
    if (!s) return next();
    const [rows] = await db.query('SELECT id, full_name, email, role, status, phone, profile_photo FROM users WHERE id = ?', [s.id]);
    const u = rows[0];
    if (!u || u.status !== 'active') { delete req.session.user; return next(); }
    req.session.user = { id: u.id, full_name: u.full_name, email: u.email, role: u.role, phone: u.phone, profile_photo: u.profile_photo };
    next();
  } catch (err) { next(err); }
}

// ---------- Protected pages (redirect before the HTML is even sent) ----------
const PAGES = {
  '/admin.html': ['super_admin'],
  '/organizer.html': ['organizer', 'super_admin'],
  '/organizer-event.html': ['organizer', 'super_admin'],
  '/staff.html': ['staff', 'organizer'],
  '/dashboard.html': ['attendee'],
  '/tickets.html': ['attendee', 'organizer'],
  '/ticket.html': ['attendee', 'organizer', 'super_admin'],
  '/checkout.html': ['attendee', 'organizer'],
  '/profile.html': null // any logged-in user
};
Object.entries(PAGES).forEach(([route, roles]) => {
  app.get(route, refreshUser, (req, res) => {
    const user = req.session.user;
    if (!user) return res.redirect('/login.html?next=' + encodeURIComponent(req.originalUrl.slice(1)));
    if (roles && !roles.includes(user.role)) return res.redirect('/' + HOME[user.role]);
    res.sendFile(path.join(__dirname, 'public', route));
  });
});

app.use(express.static(path.join(__dirname, 'public')));

// ---------- API ----------
const tooMany = { message: 'Too many attempts. Please wait a few minutes and try again.' };
app.use('/api', rateLimit({ windowMs: 10 * 60 * 1000, limit: 1500, standardHeaders: true, legacyHeaders: false, message: tooMany }));
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: tooMany }));
app.use('/api/auth/register', rateLimit({ windowMs: 60 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false, message: tooMany }));
app.use('/api/auth/forgot', rateLimit({ windowMs: 15 * 60 * 1000, limit: 25, standardHeaders: true, legacyHeaders: false, message: tooMany }));
app.use('/api/orders', rateLimit({ windowMs: 10 * 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false, message: tooMany }));
app.use('/api/checkout', rateLimit({ windowMs: 10 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, message: tooMany }));

app.use('/api', refreshUser);
app.use('/api', csrfProtect);

app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/events', require('./routes/eventRoutes'));
app.use('/api/tickets', require('./routes/ticketRoutes'));
app.use('/api/users', require('./routes/userRoutes'));
app.use('/api/organizer', require('./routes/organizerRoutes'));
app.use('/api/staff', require('./routes/staffRoutes'));
app.use('/api/admin', require('./routes/adminRoutes'));
app.use('/api', require('./routes/checkoutRoutes'));

app.use('/api', (req, res) => res.status(404).json({ message: 'Endpoint not found.' }));

// ---------- Error handler (users never see raw database errors) ----------
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message, code: err.code });
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ message: 'Image is too large. The maximum size is 5 MB.' });
  if (err && (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT')) return res.status(400).json({ message: 'Please upload a single image.' });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ message: 'Invalid request.' });
  console.error(err);
  res.status(500).json({ message: 'Something went wrong. Please try again.' });
});

// ---------- Default accounts ----------
// The migration creates these accounts with the placeholder password "SET_ON_FIRST_RUN";
// on first start it is replaced by a real bcrypt hash.
async function setDefaultPasswords() {
  const accounts = [
    ['admin@speedtix.com', process.env.ADMIN_PASSWORD || 'Admin@123'],
    ['organizer@speedtix.com', process.env.ORGANIZER_PASSWORD || 'Organizer@123'],
    ['staff@speedtix.com', process.env.STAFF_PASSWORD || 'Staff@123'],
    ['customer@speedtix.com', process.env.CUSTOMER_PASSWORD || 'Customer@123']
  ];
  for (const [email, password] of accounts) {
    const [rows] = await db.query("SELECT id FROM users WHERE email = ? AND password = 'SET_ON_FIRST_RUN'", [email]);
    if (rows.length) {
      await db.query('UPDATE users SET password = ? WHERE id = ?', [await bcrypt.hash(password, 10), rows[0].id]);
      console.log(`Default password set for ${email}`);
    }
  }
}

async function start() {
  try {
    await db.query('SELECT 1');
  } catch (err) {
    console.error('\nCould not connect to the MySQL database.');
    console.error('1) Is MySQL running?  2) Did you import database/eventhub.sql?  3) Are the DB_* values in .env correct?');
    console.error('Details:', err.message, '\n');
    process.exit(1);
  }
  try {
    await migrate();
    await setDefaultPasswords();
  } catch (err) {
    console.error('\nDatabase upgrade failed:', err.message);
    console.error('Your existing data was not deleted. Fix the problem above and start the server again (the upgrade is safe to repeat).\n');
    process.exit(1);
  }
  app.listen(PORT, () => {
    console.log(`SpeedTix is running at http://localhost:${PORT}`);
    console.log(`[SpeedTix Payments] Mode: ${String(process.env.PAYMENTS_MODE || 'simulation').toLowerCase()}`);
    if (String(process.env.PAYMENTS_MODE || '').toLowerCase() === 'live') {
      console.log(`[SpeedTix Payments] Daraja environment: ${String(process.env.MPESA_ENV || 'sandbox').toLowerCase()}`);
      console.log(`[SpeedTix Payments] M-Pesa callback configured: ${Boolean(process.env.MPESA_CALLBACK_URL && process.env.MPESA_CALLBACK_TOKEN)}`);
    }
  });

  // Background job: expire unpaid holds + seat locks, waitlist windows, reminders, mark finished events
  setInterval(() => orders.expireStale().catch((e) => console.error('Background job failed:', e.message)), 60 * 1000);
}

start();
