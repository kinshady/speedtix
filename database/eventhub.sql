-- ============================================================
--  SpeedTix database - FIRST-TIME SETUP ONLY
--  Import with:  mysql -u root -p < database/eventhub.sql
--
--  WARNING: this file DROPS the users, events and tickets tables.
--  Never re-import it on a database that already holds data.
--
--  After importing, just start the server (npm start). It runs a SAFE
--  upgrade automatically (database/migrate.js) that adds the v2 tables
--  (orders, payments, seats, check-ins, ...) and converts the roles.
--  The upgrade keeps all existing data and can be run any number of times.
-- ============================================================

CREATE DATABASE IF NOT EXISTS eventhub
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE eventhub;

-- Start clean (children first because of foreign keys)
DROP TABLE IF EXISTS tickets;
DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS users;

-- ---------------- users ----------------
CREATE TABLE users (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  full_name   VARCHAR(100) NOT NULL,
  email       VARCHAR(150) NOT NULL UNIQUE,
  password    VARCHAR(255) NOT NULL,                 -- bcrypt hash, never plain text
  role        ENUM('customer', 'admin') NOT NULL DEFAULT 'customer',
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ---------------- events ----------------
CREATE TABLE events (
  id                 INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title              VARCHAR(150) NOT NULL,
  description        TEXT NOT NULL,
  category           VARCHAR(50) NOT NULL,
  location           VARCHAR(200) NOT NULL,
  event_date         DATE NOT NULL,
  event_time         TIME NOT NULL,
  ticket_price       DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  total_tickets      INT UNSIGNED NOT NULL,
  available_tickets  INT UNSIGNED NOT NULL,
  image              VARCHAR(500) NOT NULL DEFAULT '',
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_available CHECK (available_tickets <= total_tickets)
) ENGINE=InnoDB;

-- ---------------- tickets ----------------
CREATE TABLE tickets (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id        INT UNSIGNED NOT NULL,
  event_id       INT UNSIGNED NOT NULL,
  ticket_code    VARCHAR(30) NOT NULL UNIQUE,
  quantity       INT UNSIGNED NOT NULL,
  total_price    DECIMAL(10,2) NOT NULL,
  purchase_date  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status         ENUM('valid', 'used', 'cancelled') NOT NULL DEFAULT 'valid',
  CONSTRAINT fk_tickets_user  FOREIGN KEY (user_id)  REFERENCES users(id)  ON DELETE CASCADE,
  CONSTRAINT fk_tickets_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- ---------------- default accounts ----------------
-- The password "SET_ON_FIRST_RUN" is a placeholder. When you start the server
-- (npm start) it is replaced automatically with a bcrypt hash of:
--   admin@speedtix.com     ->  Admin@123      (or ADMIN_PASSWORD in .env)
--   customer@speedtix.com  ->  Customer@123   (or CUSTOMER_PASSWORD in .env)
INSERT INTO users (full_name, email, password, role) VALUES
  ('SpeedTix Admin', 'admin@speedtix.com',    'SET_ON_FIRST_RUN', 'admin'),
  ('Demo Customer',  'customer@speedtix.com', 'SET_ON_FIRST_RUN', 'customer');

-- ---------------- sample events ----------------
-- Dates are relative to today, so the events are always upcoming.
INSERT INTO events
  (title, description, category, location, event_date, event_time, ticket_price, total_tickets, available_tickets, image)
VALUES
('Nairobi Music Festival',
 'A full day of live music featuring top Kenyan and East African artists. Enjoy Afrobeat, Benga, Gengetone and more, with food stalls and a vibrant crowd under the open sky.',
 'Music', 'Uhuru Gardens, Nairobi', DATE_ADD(CURDATE(), INTERVAL 21 DAY), '14:00:00', 1500.00, 500, 500,
 'https://picsum.photos/seed/speedtix-music/800/500'),

('Kenya Tech Conference',
 'Two inspiring tracks on software development, AI, fintech and cloud computing. Meet engineers, founders and recruiters, and attend hands-on workshops from industry experts.',
 'Conferences', 'KICC, Nairobi', DATE_ADD(CURDATE(), INTERVAL 35 DAY), '08:30:00', 2500.00, 300, 300,
 'https://picsum.photos/seed/speedtix-tech/800/500'),

('Kisumu Cultural Festival',
 'Celebrate the rich culture of the lake region with traditional dances, local cuisine, art exhibitions and storytelling by the shores of Lake Victoria.',
 'Festivals', 'Kisumu Impala Park, Kisumu', DATE_ADD(CURDATE(), INTERVAL 49 DAY), '10:00:00', 800.00, 400, 400,
 'https://picsum.photos/seed/speedtix-culture/800/500'),

('Startup & Business Expo',
 'Discover new Kenyan startups, pitch your idea to investors and network with business leaders. Includes panel discussions on funding, growth and entrepreneurship.',
 'Business', 'Sarit Expo Centre, Nairobi', DATE_ADD(CURDATE(), INTERVAL 28 DAY), '09:00:00', 1000.00, 250, 250,
 'https://picsum.photos/seed/speedtix-business/800/500'),

('Football Championship',
 'Watch the final of the national football championship live from the stands. Bring your friends, wear your team colours and cheer loudly for your favourites.',
 'Sports', 'Moi International Sports Centre, Kasarani, Nairobi', DATE_ADD(CURDATE(), INTERVAL 14 DAY), '16:00:00', 500.00, 1000, 1000,
 'https://picsum.photos/seed/speedtix-football/800/500'),

('Annual Comedy Night',
 'An unforgettable evening of laughter with Kenya''s funniest stand-up comedians. Doors open at 6:30 PM; the show starts at 7:30 PM sharp.',
 'Entertainment', 'Carnivore Grounds, Nairobi', DATE_ADD(CURDATE(), INTERVAL 42 DAY), '19:30:00', 1200.00, 200, 200,
 'https://picsum.photos/seed/speedtix-comedy/800/500');
