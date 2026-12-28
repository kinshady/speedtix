// ============================================================
//  SpeedTix database migration (v1 -> v2)
//  - Runs automatically when the server starts (or: npm run migrate)
//  - SAFE: only adds tables/columns, converts old roles, backfills data.
//    It never drops your tables and can be run any number of times.
// ============================================================
require('dotenv').config();
const crypto = require('crypto');
const db = require('../config/database');
const { slugify } = require('../services/slug');

async function columnInfo(table, col) {
  const [r] = await db.query(
    'SELECT column_type, is_nullable FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?',
    [table, col]
  );
  return r[0] || null;
}
async function addColumn(table, col, ddl) {
  if (await columnInfo(table, col)) return false;
  await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${col}\` ${ddl}`);
  return true;
}
async function addIndex(table, name, ddl) {
  const [r] = await db.query(
    'SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1',
    [table, name]
  );
  if (r.length === 0) await db.query(`ALTER TABLE \`${table}\` ADD ${ddl}`);
}
async function addFk(table, name, ddl) {
  const [r] = await db.query(
    "SELECT 1 FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND table_name = ? AND constraint_name = ? AND constraint_type = 'FOREIGN KEY' LIMIT 1",
    [table, name]
  );
  if (r.length === 0) await db.query(`ALTER TABLE \`${table}\` ADD CONSTRAINT \`${name}\` ${ddl}`);
}

const TABLES = [
`CREATE TABLE IF NOT EXISTS schema_migrations (
  version INT PRIMARY KEY,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS settings (
  setting_key VARCHAR(60) PRIMARY KEY,
  setting_value VARCHAR(500) NOT NULL DEFAULT ''
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS categories (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL UNIQUE,
  slug VARCHAR(80) NOT NULL UNIQUE,
  icon VARCHAR(10) NOT NULL DEFAULT ''
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS venues (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  organizer_id INT UNSIGNED NULL,
  name VARCHAR(200) NOT NULL,
  address VARCHAR(255) NULL,
  city VARCHAR(100) NULL,
  country VARCHAR(100) NOT NULL DEFAULT 'Kenya',
  latitude DECIMAL(10,7) NULL,
  longitude DECIMAL(10,7) NULL,
  capacity INT UNSIGNED NULL,
  parking_info TEXT NULL,
  facilities TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS promo_codes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NULL,
  organizer_id INT UNSIGNED NULL,
  code VARCHAR(40) NOT NULL UNIQUE,
  kind ENUM('promo','discount','referral','group','flash') NOT NULL DEFAULT 'promo',
  discount_type ENUM('percent','fixed') NOT NULL DEFAULT 'percent',
  discount_value DECIMAL(10,2) NOT NULL DEFAULT 0,
  min_quantity INT UNSIGNED NULL,
  max_uses INT UNSIGNED NULL,
  used_count INT UNSIGNED NOT NULL DEFAULT 0,
  starts_at DATETIME NULL,
  ends_at DATETIME NULL,
  status ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_promo_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS ticket_types (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(500) NULL,
  price DECIMAL(10,2) NOT NULL DEFAULT 0,
  quantity_total INT UNSIGNED NOT NULL DEFAULT 0,
  quantity_available INT UNSIGNED NOT NULL DEFAULT 0,
  sales_start DATETIME NULL,
  sales_end DATETIME NULL,
  max_per_attendee INT UNSIGNED NOT NULL DEFAULT 10,
  access_level VARCHAR(40) NOT NULL DEFAULT 'general',
  status ENUM('active','paused') NOT NULL DEFAULT 'active',
  group_min_qty INT UNSIGNED NULL,
  group_discount_pct DECIMAL(5,2) NULL,
  dynamic_threshold_pct DECIMAL(5,2) NULL,
  dynamic_increase_pct DECIMAL(5,2) NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_tt_event (event_id),
  CONSTRAINT fk_tt_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS seating_zones (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  ticket_type_id INT UNSIGNED NOT NULL,
  name VARCHAR(80) NOT NULL,
  zone_type ENUM('regular','vip','table') NOT NULL DEFAULT 'regular',
  rows_count INT UNSIGNED NOT NULL,
  seats_per_row INT UNSIGNED NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  CONSTRAINT fk_zone_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_zone_type FOREIGN KEY (ticket_type_id) REFERENCES ticket_types(id) ON DELETE RESTRICT
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS seats (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  zone_id INT UNSIGNED NOT NULL,
  label VARCHAR(40) NOT NULL,
  row_label VARCHAR(20) NOT NULL,
  seat_number INT UNSIGNED NOT NULL,
  status ENUM('available','blocked','sold') NOT NULL DEFAULT 'available',
  UNIQUE KEY uq_seat_label (event_id, label),
  INDEX idx_seat_zone (zone_id),
  CONSTRAINT fk_seat_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_seat_zone FOREIGN KEY (zone_id) REFERENCES seating_zones(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS orders (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_number VARCHAR(30) NOT NULL UNIQUE,
  user_id INT UNSIGNED NOT NULL,
  event_id INT UNSIGNED NOT NULL,
  subtotal DECIMAL(10,2) NOT NULL DEFAULT 0,
  discount_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  total DECIMAL(10,2) NOT NULL DEFAULT 0,
  promo_code_id INT UNSIGNED NULL,
  status ENUM('pending','paid','failed','cancelled','refunded','partially_refunded') NOT NULL DEFAULT 'pending',
  expires_at DATETIME NULL,
  paid_at DATETIME NULL,
  buyer_name VARCHAR(120) NULL,
  buyer_email VARCHAR(150) NULL,
  buyer_phone VARCHAR(30) NULL,
  attendees_json TEXT NULL,
  from_waitlist_id INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_orders_user (user_id),
  INDEX idx_orders_event (event_id, status),
  CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE RESTRICT
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS order_items (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL,
  ticket_type_id INT UNSIGNED NOT NULL,
  seat_id INT UNSIGNED NULL,
  quantity INT UNSIGNED NOT NULL DEFAULT 1,
  unit_price DECIMAL(10,2) NOT NULL DEFAULT 0,
  line_total DECIMAL(10,2) NOT NULL DEFAULT 0,
  INDEX idx_oi_order (order_id),
  CONSTRAINT fk_oi_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_oi_type FOREIGN KEY (ticket_type_id) REFERENCES ticket_types(id) ON DELETE RESTRICT,
  CONSTRAINT fk_oi_seat FOREIGN KEY (seat_id) REFERENCES seats(id) ON DELETE SET NULL
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS seat_locks (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  seat_id INT UNSIGNED NOT NULL UNIQUE,
  order_id INT UNSIGNED NULL,
  user_id INT UNSIGNED NOT NULL,
  expires_at DATETIME NOT NULL,
  INDEX idx_lock_order (order_id),
  CONSTRAINT fk_lock_seat FOREIGN KEY (seat_id) REFERENCES seats(id) ON DELETE CASCADE,
  CONSTRAINT fk_lock_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS payments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL,
  method ENUM('mpesa','card','bank','free','legacy') NOT NULL,
  amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  currency VARCHAR(5) NOT NULL DEFAULT 'KES',
  status ENUM('pending','successful','failed','cancelled','refunded') NOT NULL DEFAULT 'pending',
  provider_ref VARCHAR(100) NULL,
  checkout_request_id VARCHAR(100) NULL,
  phone VARCHAR(30) NULL,
  raw_response TEXT NULL,
  last_checked_at DATETIME NULL,
  verified_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_pay_order (order_id),
  INDEX idx_pay_checkout (checkout_request_id),
  CONSTRAINT fk_pay_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS gates (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  name VARCHAR(60) NOT NULL,
  UNIQUE KEY uq_gate (event_id, name),
  CONSTRAINT fk_gate_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS event_staff (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  staff_id INT UNSIGNED NOT NULL,
  gate_id INT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_event_staff (event_id, staff_id),
  CONSTRAINT fk_es_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_es_staff FOREIGN KEY (staff_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_es_gate FOREIGN KEY (gate_id) REFERENCES gates(id) ON DELETE SET NULL
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS event_sessions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  session_date DATE NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT NULL,
  speaker VARCHAR(150) NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  room VARCHAR(100) NULL,
  INDEX idx_sess_event (event_id),
  CONSTRAINT fk_sess_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS event_staff_sessions (
  event_staff_id INT UNSIGNED NOT NULL,
  session_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (event_staff_id, session_id),
  CONSTRAINT fk_ess_staff FOREIGN KEY (event_staff_id) REFERENCES event_staff(id) ON DELETE CASCADE,
  CONSTRAINT fk_ess_session FOREIGN KEY (session_id) REFERENCES event_sessions(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS event_images (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  path_lg VARCHAR(255) NOT NULL,
  path_md VARCHAR(255) NOT NULL,
  path_sm VARCHAR(255) NOT NULL,
  alt_text VARCHAR(255) NULL,
  is_cover TINYINT(1) NOT NULL DEFAULT 0,
  width INT UNSIGNED NULL,
  height INT UNSIGNED NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_img_event (event_id),
  CONSTRAINT fk_img_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB`
];

const TABLES_AFTER_TICKETS = [
`CREATE TABLE IF NOT EXISTS check_ins (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ticket_id INT UNSIGNED NULL,
  event_id INT UNSIGNED NOT NULL,
  staff_id INT UNSIGNED NULL,
  gate_id INT UNSIGNED NULL,
  result ENUM('valid','duplicate','invalid') NOT NULL,
  method ENUM('qr','manual') NOT NULL DEFAULT 'qr',
  code_scanned VARCHAR(120) NULL,
  note VARCHAR(255) NULL,
  scanned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ci_event (event_id, scanned_at),
  CONSTRAINT fk_ci_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  CONSTRAINT fk_ci_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_ci_staff FOREIGN KEY (staff_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_ci_gate FOREIGN KEY (gate_id) REFERENCES gates(id) ON DELETE SET NULL
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS ticket_transfers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ticket_id INT UNSIGNED NOT NULL,
  from_user_id INT UNSIGNED NOT NULL,
  to_user_id INT UNSIGNED NOT NULL,
  to_email VARCHAR(150) NOT NULL,
  status ENUM('pending','accepted','declined','cancelled') NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  INDEX idx_tr_ticket (ticket_id),
  CONSTRAINT fk_tr_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  CONSTRAINT fk_tr_from FOREIGN KEY (from_user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_tr_to FOREIGN KEY (to_user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS waitlists (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  ticket_type_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  quantity INT UNSIGNED NOT NULL DEFAULT 1,
  status ENUM('waiting','notified','purchased','expired','cancelled') NOT NULL DEFAULT 'waiting',
  notified_at DATETIME NULL,
  expires_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_wl_type (ticket_type_id, status),
  CONSTRAINT fk_wl_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_wl_type FOREIGN KEY (ticket_type_id) REFERENCES ticket_types(id) ON DELETE CASCADE,
  CONSTRAINT fk_wl_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS reviews (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  overall TINYINT UNSIGNED NOT NULL,
  event_rating TINYINT UNSIGNED NOT NULL,
  venue_rating TINYINT UNSIGNED NOT NULL,
  organization_rating TINYINT UNSIGNED NOT NULL,
  comment TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_review (event_id, user_id),
  CONSTRAINT fk_rev_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT fk_rev_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS favorites (
  user_id INT UNSIGNED NOT NULL,
  event_id INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, event_id),
  CONSTRAINT fk_fav_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_fav_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS notifications (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  type VARCHAR(40) NOT NULL,
  title VARCHAR(200) NOT NULL,
  message TEXT NOT NULL,
  link VARCHAR(255) NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_notif_user (user_id, is_read),
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS message_outbox (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  channel ENUM('email','sms','whatsapp') NOT NULL,
  recipient VARCHAR(150) NOT NULL,
  subject VARCHAR(200) NULL,
  body TEXT NOT NULL,
  status ENUM('sent','simulated','failed') NOT NULL,
  error VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS refunds (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ticket_id INT UNSIGNED NOT NULL,
  order_id INT UNSIGNED NOT NULL,
  event_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  amount DECIMAL(10,2) NOT NULL DEFAULT 0,
  reason VARCHAR(500) NULL,
  status ENUM('requested','approved','rejected','processed') NOT NULL DEFAULT 'requested',
  reviewed_by INT UNSIGNED NULL,
  reviewed_at DATETIME NULL,
  review_note VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ref_event (event_id, status),
  CONSTRAINT fk_ref_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  CONSTRAINT fk_ref_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_ref_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS payouts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  organizer_id INT UNSIGNED NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  status ENUM('requested','paid','rejected') NOT NULL DEFAULT 'requested',
  reference VARCHAR(100) NULL,
  note VARCHAR(255) NULL,
  requested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at DATETIME NULL,
  CONSTRAINT fk_payout_org FOREIGN KEY (organizer_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`,

`CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(40) NULL,
  entity_id INT UNSIGNED NULL,
  details TEXT NULL,
  ip VARCHAR(60) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_entity (entity_type, entity_id),
  INDEX idx_audit_time (created_at)
) ENGINE=InnoDB`
];


const PASSWORD_RESETS_TABLE = `CREATE TABLE IF NOT EXISTS password_resets (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  channel ENUM('email','sms') NOT NULL,
  destination VARCHAR(150) NOT NULL,
  otp_hash CHAR(64) NOT NULL,
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  expires_at DATETIME NOT NULL,
  verified_at DATETIME NULL,
  used_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_pr_user (user_id, created_at),
  CONSTRAINT fk_pr_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB`;

async function migrateUsers() {
  // --- roles: customer/admin -> attendee/super_admin (only these 4 roles remain) ---
  const roleCol = await columnInfo('users', 'role');
  if (roleCol && /customer|admin'/.test(roleCol.column_type) && !/super_admin/.test(roleCol.column_type)) {
    await db.query("ALTER TABLE users MODIFY role ENUM('customer','admin','super_admin','organizer','staff','attendee') NOT NULL DEFAULT 'attendee'");
    await db.query("UPDATE users SET role = 'super_admin' WHERE role = 'admin'");
    await db.query("UPDATE users SET role = 'attendee' WHERE role = 'customer'");
    await db.query("ALTER TABLE users MODIFY role ENUM('super_admin','organizer','staff','attendee') NOT NULL DEFAULT 'attendee'");
  }
  await addColumn('users', 'phone', 'VARCHAR(30) NULL');
  await addColumn('users', 'status', "ENUM('active','inactive','suspended') NOT NULL DEFAULT 'active'");
  await addColumn('users', 'is_primary', 'TINYINT(1) NOT NULL DEFAULT 0');
  await addColumn('users', 'profile_photo', 'VARCHAR(255) NULL');
  await addColumn('users', 'organization', 'VARCHAR(150) NULL');
  await addColumn('users', 'organization_info', 'TEXT NULL');
  await addColumn('users', 'interests', 'VARCHAR(500) NULL');
  await addColumn('users', 'totp_secret', 'VARCHAR(64) NULL');
  await addColumn('users', 'totp_enabled', 'TINYINT(1) NOT NULL DEFAULT 0');
  await addColumn('users', 'must_change_password', 'TINYINT(1) NOT NULL DEFAULT 0');
  await addColumn('users', 'last_login', 'DATETIME NULL');

  // The primary Super Administrator can never be deleted/demoted/suspended
  const [primary] = await db.query('SELECT id FROM users WHERE is_primary = 1 LIMIT 1');
  if (primary.length === 0) {
    const [first] = await db.query("SELECT id FROM users WHERE role = 'super_admin' ORDER BY (email = 'admin@speedtix.com') DESC, id ASC LIMIT 1");
    if (first[0]) await db.query('UPDATE users SET is_primary = 1 WHERE id = ?', [first[0].id]);
  }

  // Demo accounts (passwords are set on first server start - see server.js)
  const demo = [
    ['Demo Organizer', 'organizer@speedtix.com', 'organizer', 'SpeedTix Demo Events', '+254700000001'],
    ['Demo Staff', 'staff@speedtix.com', 'staff', null, '+254700000002']
  ];
  for (const [name, email, role, org, phone] of demo) {
    const [exists] = await db.query('SELECT id FROM users WHERE email = ?', [email]);
    if (exists.length === 0) {
      await db.query(
        "INSERT INTO users (full_name, email, password, role, organization, phone) VALUES (?, ?, 'SET_ON_FIRST_RUN', ?, ?, ?)",
        [name, email, role, org, phone]
      );
    }
  }
}

async function migrateEvents() {
  await db.query('ALTER TABLE events MODIFY event_date DATE NULL, MODIFY event_time TIME NULL, MODIFY description TEXT NULL, MODIFY location VARCHAR(200) NULL');
  const statusAdded = await addColumn('events', 'status', "ENUM('draft','pending','published','rejected','suspended','cancelled','completed') NOT NULL DEFAULT 'draft'");
  if (statusAdded) await db.query("UPDATE events SET status = 'published'"); // all existing events stay public

  const cols = {
    organizer_id: 'INT UNSIGNED NULL',
    slug: 'VARCHAR(200) NULL',
    short_description: 'VARCHAR(300) NULL',
    event_kind: 'VARCHAR(40) NULL',
    event_type: "ENUM('physical','virtual','hybrid') NOT NULL DEFAULT 'physical'",
    end_date: 'DATE NULL',
    end_time: 'TIME NULL',
    timezone: "VARCHAR(60) NOT NULL DEFAULT 'Africa/Nairobi'",
    is_recurring: 'TINYINT(1) NOT NULL DEFAULT 0',
    recurrence_rule: 'VARCHAR(120) NULL',
    venue_id: 'INT UNSIGNED NULL',
    virtual_url: 'VARCHAR(500) NULL',
    has_seating: 'TINYINT(1) NOT NULL DEFAULT 0',
    terms: 'TEXT NULL',
    refund_policy: 'TEXT NULL',
    refundable: 'TINYINT(1) NOT NULL DEFAULT 1',
    refund_days_before: 'INT NOT NULL DEFAULT 7',
    age_restriction: 'VARCHAR(100) NULL',
    event_rules: 'TEXT NULL',
    contact_email: 'VARCHAR(150) NULL',
    contact_phone: 'VARCHAR(30) NULL',
    image_sm: 'VARCHAR(255) NULL',
    image_lg: 'VARCHAR(255) NULL',
    image_alt: 'VARCHAR(255) NULL',
    views: 'INT UNSIGNED NOT NULL DEFAULT 0',
    published_at: 'DATETIME NULL',
    rejected_reason: 'VARCHAR(500) NULL',
    approved_by: 'INT UNSIGNED NULL',
    approved_at: 'DATETIME NULL',
    reminder_sent: 'TINYINT(1) NOT NULL DEFAULT 0',
    updated_at: 'TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP'
  };
  for (const [name, ddl] of Object.entries(cols)) await addColumn('events', name, ddl);

  await addFk('events', 'fk_events_organizer', 'FOREIGN KEY (organizer_id) REFERENCES users(id) ON DELETE SET NULL');
  await addFk('events', 'fk_events_venue', 'FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE SET NULL');
  await addIndex('events', 'idx_events_status_date', 'INDEX idx_events_status_date (status, event_date)');
  await addIndex('events', 'idx_events_category', 'INDEX idx_events_category (category)');
  await addIndex('events', 'idx_events_organizer', 'INDEX idx_events_organizer (organizer_id)');
}

async function backfillLegacyEvents() {
  // Events created with v1 have no organizer: give them an owner, a venue, a slug and gates.
  const [[org]] = await db.query("SELECT id FROM users WHERE email = 'organizer@speedtix.com'").then((r) => [[r[0][0]]]);
  const [[adm]] = await db.query("SELECT id FROM users WHERE is_primary = 1 LIMIT 1").then((r) => [[r[0][0]]]);
  const ownerId = (org && org.id) || (adm && adm.id) || null;
  const [events] = await db.query('SELECT id, title, location, total_tickets, event_date FROM events WHERE organizer_id IS NULL');
  const [[staff]] = await db.query("SELECT id FROM users WHERE email = 'staff@speedtix.com'").then((r) => [[r[0][0]]]);

  for (const ev of events) {
    const location = ev.location || 'To be announced';
    const city = location.split(',').pop().trim();
    const [v] = await db.query(
      'INSERT INTO venues (organizer_id, name, address, city, country, capacity) VALUES (?, ?, ?, ?, ?, ?)',
      [ownerId, location, location, city, 'Kenya', ev.total_tickets || null]
    );
    let slug = slugify(ev.title);
    const [dup] = await db.query('SELECT id FROM events WHERE slug = ?', [slug]);
    if (dup.length) slug = `${slug}-${ev.id}`;
    await db.query(
      `UPDATE events SET organizer_id = ?, venue_id = ?, slug = ?, end_date = COALESCE(end_date, event_date),
         end_time = COALESCE(end_time, '23:59:00'), published_at = COALESCE(published_at, NOW()),
         refund_policy = COALESCE(refund_policy, 'Refunds are available up to 7 days before the event.'),
         terms = COALESCE(terms, 'Tickets are non-transferable except through SpeedTix. Entry requires a valid QR ticket.'),
         contact_email = COALESCE(contact_email, 'support@speedtix.co.ke')
       WHERE id = ?`,
      [ownerId, v.insertId, slug, ev.id]
    );
    await db.query("INSERT IGNORE INTO gates (event_id, name) VALUES (?, 'Gate A'), (?, 'Gate B')", [ev.id, ev.id]);
    if (staff) {
      const [[gate]] = await db.query("SELECT id FROM gates WHERE event_id = ? AND name = 'Gate A'", [ev.id]).then((r) => [[r[0][0]]]);
      await db.query('INSERT IGNORE INTO event_staff (event_id, staff_id, gate_id) VALUES (?, ?, ?)', [ev.id, staff.id, gate ? gate.id : null]);
    }
  }

  // Events with no slug at all (safety net)
  const [noSlug] = await db.query('SELECT id, title FROM events WHERE slug IS NULL');
  for (const ev of noSlug) await db.query('UPDATE events SET slug = ? WHERE id = ?', [`${slugify(ev.title)}-${ev.id}`, ev.id]);
  await addIndex('events', 'uq_events_slug', 'UNIQUE INDEX uq_events_slug (slug)');

  // One default ticket type per legacy event (v1 had a single price + stock)
  await db.query(
    `INSERT INTO ticket_types (event_id, name, description, price, quantity_total, quantity_available, max_per_attendee, access_level, status)
     SELECT e.id, 'General Admission', 'Standard entry', e.ticket_price, e.total_tickets, e.available_tickets, 10, 'general', 'active'
     FROM events e
     WHERE e.status = 'published' AND e.total_tickets > 0
       AND NOT EXISTS (SELECT 1 FROM ticket_types t WHERE t.event_id = e.id)`
  );
}

async function migrateTickets() {
  await addColumn('tickets', 'order_id', 'INT UNSIGNED NULL');
  await addColumn('tickets', 'order_item_id', 'INT UNSIGNED NULL');
  await addColumn('tickets', 'ticket_type_id', 'INT UNSIGNED NULL');
  await addColumn('tickets', 'seat_id', 'INT UNSIGNED NULL');
  await addColumn('tickets', 'attendee_name', 'VARCHAR(120) NULL');
  await addColumn('tickets', 'attendee_email', 'VARCHAR(150) NULL');
  await addColumn('tickets', 'qr_token', 'VARCHAR(64) NULL');
  await addColumn('tickets', 'checked_in_at', 'DATETIME NULL');
  await addColumn('tickets', 'checked_in_by', 'INT UNSIGNED NULL');
  await addColumn('tickets', 'gate_id', 'INT UNSIGNED NULL');
  await db.query("ALTER TABLE tickets MODIFY status ENUM('valid','used','cancelled','refunded') NOT NULL DEFAULT 'valid'");
  await db.query("UPDATE tickets SET qr_token = SUBSTRING(SHA2(CONCAT(id, ticket_code, RAND()), 256), 1, 32) WHERE qr_token IS NULL");
  await addIndex('tickets', 'uq_tickets_qr', 'UNIQUE INDEX uq_tickets_qr (qr_token)');
  await addIndex('tickets', 'idx_tickets_event', 'INDEX idx_tickets_event (event_id, status)');
  await addFk('tickets', 'fk_tickets_order', 'FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL');
  await addFk('tickets', 'fk_tickets_type', 'FOREIGN KEY (ticket_type_id) REFERENCES ticket_types(id) ON DELETE SET NULL');
  await addFk('tickets', 'fk_tickets_seat', 'FOREIGN KEY (seat_id) REFERENCES seats(id) ON DELETE SET NULL');
  await addFk('tickets', 'fk_tickets_gate', 'FOREIGN KEY (gate_id) REFERENCES gates(id) ON DELETE SET NULL');
  await addFk('tickets', 'fk_tickets_checkedin_by', 'FOREIGN KEY (checked_in_by) REFERENCES users(id) ON DELETE SET NULL');
}

async function backfillLegacyTickets() {
  // v1 tickets (one row per purchase) get an order + payment so reports and refunds work for them too.
  const [legacy] = await db.query(
    `SELECT t.*, u.full_name, u.email FROM tickets t JOIN users u ON u.id = t.user_id WHERE t.order_id IS NULL`
  );
  for (const t of legacy) {
    const [[type]] = await db.query('SELECT id FROM ticket_types WHERE event_id = ? ORDER BY id LIMIT 1', [t.event_id]).then((r) => [[r[0][0]]]);
    if (!type) continue;
    const orderNo = `LEG-${t.id}`;
    const [o] = await db.query(
      `INSERT INTO orders (order_number, user_id, event_id, subtotal, discount_amount, total, status, paid_at, buyer_name, buyer_email, created_at)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
      [orderNo, t.user_id, t.event_id, t.total_price, t.total_price,
       t.status === 'cancelled' ? 'cancelled' : 'paid', t.purchase_date, t.full_name, t.email, t.purchase_date]
    );
    const [item] = await db.query(
      'INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price, line_total) VALUES (?, ?, ?, ?, ?)',
      [o.insertId, type.id, t.quantity, Number(t.total_price) / Math.max(1, t.quantity), t.total_price]
    );
    await db.query(
      "INSERT INTO payments (order_id, method, amount, status, provider_ref, verified_at, created_at) VALUES (?, 'legacy', ?, 'successful', ?, ?, ?)",
      [o.insertId, t.total_price, t.ticket_code, t.purchase_date, t.purchase_date]
    );
    await db.query(
      'UPDATE tickets SET order_id = ?, order_item_id = ?, ticket_type_id = ?, attendee_name = ?, attendee_email = ? WHERE id = ?',
      [o.insertId, item.insertId, type.id, t.full_name, t.email, t.id]
    );
  }
}

async function seedData() {
  const cats = [['Music', '🎵'], ['Sports', '⚽'], ['Conferences', '🎤'], ['Business', '💼'], ['Entertainment', '🎭'], ['Festivals', '🎉'],
                ['Technology', '💻'], ['Education', '🎓'], ['Arts & Culture', '🎨'], ['Food & Drink', '🍽️']];
  for (const [name, icon] of cats) {
    await db.query('INSERT IGNORE INTO categories (name, slug, icon) VALUES (?, ?, ?)', [name, slugify(name), icon]);
  }
  const defaults = {
    site_name: 'SpeedTix', platform_fee_percent: '5', require_event_approval: '1',
    order_hold_minutes: '10', waitlist_window_minutes: '30', support_email: 'support@speedtix.co.ke',
    company_address: 'Kenyatta Avenue, Nairobi, Kenya', company_phone: '+254 700 000 000', whatsapp_number: '',
    business_hours: 'Mon - Fri, 8:00 AM - 5:00 PM', facebook_url: '', x_url: '', instagram_url: ''
  };
  for (const [k, v] of Object.entries(defaults)) {
    await db.query('INSERT IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)', [k, v]);
  }
}

// v3: the project was renamed to SpeedTix. Existing databases get their default accounts / texts renamed too (data is kept).
async function migrateToSpeedTix() {
  const OLD = 'event' + 'hub'; // previous brand name (kept apart so a global rename never touches it)
  const pairs = ['admin', 'organizer', 'staff', 'customer'].map((n) => [`${n}@${OLD}.com`, `${n}@speedtix.com`]);
  for (const [from, to] of pairs) {
    const [taken] = await db.query('SELECT id FROM users WHERE email = ?', [to]);
    if (!taken.length) await db.query('UPDATE users SET email = ? WHERE email = ?', [to, from]);
  }
  await db.query('UPDATE users SET full_name = ? WHERE full_name = ?', ['SpeedTix Admin', 'EventHub Admin']);
  await db.query('UPDATE users SET organization = ? WHERE organization = ?', ['SpeedTix Demo Events', 'EventHub Demo Events']);
  await db.query('UPDATE events SET contact_email = ? WHERE contact_email = ?', ['support@speedtix.co.ke', `support@${OLD}.co.ke`]);
  await db.query("UPDATE events SET terms = REPLACE(terms, 'EventHub', 'SpeedTix') WHERE terms LIKE '%EventHub%'");
  await db.query("UPDATE events SET image = REPLACE(image, '/seed/eventhub-', '/seed/speedtix-') WHERE image LIKE '%/seed/eventhub-%'");
  await db.query("UPDATE settings SET setting_value = 'SpeedTix' WHERE setting_key = 'site_name' AND setting_value = 'EventHub'");
  await db.query('UPDATE settings SET setting_value = ? WHERE setting_key = ? AND setting_value = ?', ['support@speedtix.co.ke', 'support_email', `support@${OLD}.co.ke`]);
}

async function migrate() {
  await db.query(TABLES[0]); // schema_migrations
  const [done2] = await db.query('SELECT version FROM schema_migrations WHERE version = 2');
  if (!done2.length) {
    console.log('Upgrading database to SpeedTix v2 (safe migration - existing data is kept)...');
    await migrateUsers();
    await db.query(TABLES[1]);
    await db.query(TABLES[2]);
    await db.query(TABLES[3]);
    await migrateEvents();
    for (const sql of TABLES.slice(4)) await db.query(sql);
    await seedData();
    await backfillLegacyEvents();
    await migrateTickets();
    for (const sql of TABLES_AFTER_TICKETS) await db.query(sql);
    await backfillLegacyTickets();
    await db.query('INSERT IGNORE INTO schema_migrations (version) VALUES (2)');
    console.log('Database upgrade complete.');
  }
  const [done3] = await db.query('SELECT version FROM schema_migrations WHERE version = 3');
  if (!done3.length) {
    await migrateToSpeedTix();
    await db.query('INSERT IGNORE INTO schema_migrations (version) VALUES (3)');
  }
  // v4: "forgot password" one-time codes
  const [done4] = await db.query('SELECT version FROM schema_migrations WHERE version = 4');
  if (!done4.length) {
    await db.query(PASSWORD_RESETS_TABLE);
    await db.query('INSERT IGNORE INTO schema_migrations (version) VALUES (4)');
  }
  await seedData(); // cheap + idempotent
  return !done2.length;
}

module.exports = { migrate, TABLES, TABLES_AFTER_TICKETS, PASSWORD_RESETS_TABLE };

if (require.main === module) {
  migrate()
    .then(() => { console.log('Migration finished.'); process.exit(0); })
    .catch((err) => { console.error('Migration failed:', err); process.exit(1); });
}
