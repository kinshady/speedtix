# SpeedTix 2.0 - Event Management & Ticketing Platform

SpeedTix started as a simple Computer Science project (HTML, CSS, vanilla JavaScript, Node.js, Express, MySQL).
This version **upgrades the same website** - it keeps the same stack, the same database, the same look (Egerton University colours) and the existing events, users and tickets - and adds a full four-role platform.

**Four roles only:** Super Administrator, Event Organizer, Event Staff, Attendee.

> **How this was verified.** `npm test` runs 55+ automated end-to-end checks that execute the **real** controllers and services (event creation, image upload, checkout, M-Pesa demo payment, seat locking, QR check-in, transfer, refund, waitlist, reports, admin rules, forgot-password) on SQLite, which is built into Node 22, standing in for MySQL. Every page was also opened in a real browser against a mock API (no JavaScript errors), and the pure logic (TOTP, pricing, exports, image pipeline) has unit tests. What could **not** be tested here: the SQL against a real MySQL server, and real M-Pesa / Paystack / SMTP / SMS / WhatsApp accounts. Run the checklist in section 9 on your machine and report any error you see. Everything that needs an outside account works in a clearly marked **demo/simulation mode** until you add your keys (section 6).

---

## 1. What is new

| Area | What you get |
|---|---|
| **Forgot password** | "Forgot password?" on the login page: enter your email **or phone number** -> a 6-digit one-time code (OTP) is sent by email or SMS -> verify it -> choose a new password. Codes expire in 10 minutes, allow 5 attempts, work once, are stored only as a hash, and the reply never reveals whether an account exists. |
| **Roles & permissions** | Exactly 4 roles, enforced on the server (API + page guards). Role/status changes apply on the very next request. |
| **Super Admin** | Analytics dashboard (today / week / month / year / custom) with charts; manage users (add, edit, activate, deactivate, suspend, delete, reset password, assign roles; the primary admin is protected); approve / reject / publish / unpublish / suspend / cancel / edit / delete events; payments, refunds, payouts, audit logs, system settings, reports. **Settings -> Company contact details**: the admin edits the address, email, phone, WhatsApp, opening hours and Facebook / X / Instagram links; a live preview is shown, and on **Save** the home page **Contact Us** section and the footer of every page update immediately (empty fields are hidden). |
| **Organizer** | Own dashboard + charts; **7-step event editor** (info + image, date/time, venue, tickets + promo codes + seating, schedule, policies, preview & publish); attendees, orders, refunds review, staff + gates, payouts, marketing, AI sales insights. |
| **Event image** | Choose / drag & drop, instant preview, validation, **crop / zoom / reposition / rotate**, replace, remove, gallery; stored on disk in 3 optimised WEBP sizes; only the path is stored in MySQL; old files are cleaned up; used on cards, search, details, dashboards, favorites, tickets, PDF and social-share previews. |
| **Tickets** | Many ticket types, early-bird (sales window), group discount, dynamic pricing, promo / discount / referral / flash-sale codes, limits per attendee, waitlist, **no overselling** (row locks + transactions). |
| **Seating** | Zones (regular / VIP / tables) -> seats generated automatically; states available / selected / reserved / sold / blocked; seats are **locked during checkout and auto-released**. |
| **Checkout** | Tickets/seats -> details -> summary -> payment -> verification -> confirmed. M-Pesa STK Push, Visa/Mastercard (Paystack), bank transfer. Payment status is **only set by the server**. |
| **Digital ticket** | Event image, attendee, type, ID, date, time, venue, seat, **QR code**, status; view, print, PDF download, email. |
| **Check-in** | Staff dashboard lists **all published events** (assigned ones can be scanned, others are view-only), **camera QR scanner** (VALID / ALREADY USED / INVALID), manual search check-in, gates (A, B, C, VIP, Staff) with duplicate protection across gates, live stats. |
| **After sales** | Ticket transfer (old QR is invalidated, new QR issued), refunds (request -> organizer review -> admin oversight), reviews & ratings (checked-in attendees only), favorites, notifications (in-app, email, SMS, WhatsApp). |
| **Marketing / SEO** | Share to WhatsApp / Facebook / X / email, referral links (`?ref=CODE`), countdown, SEO URLs (`/event/<slug>`), meta tags, Open Graph image, JSON-LD, `sitemap.xml`, `robots.txt`. |
| **AI** | Event copywriter, recommendations, event assistant, sales insights (suggestions only - nothing is changed automatically). |
| **UI** | Responsive sidebar dashboards, toasts, modals, skeleton loaders, empty/error states, light/dark mode, keyboard + screen-reader support, mobile-friendly. |

## 2. Install

Requires **Node.js 18+** and MySQL (XAMPP is fine).

```bash
npm install
npm start          # http://localhost:3000
```

`bcrypt` and `sharp` are native packages; `npm install` downloads ready-made binaries for Windows, macOS and Linux.

### Database - safe upgrade (no data loss)

* **Already have the v1 database?** Do nothing. Start the server: `database/migrate.js` runs automatically, only **adds** tables/columns, converts `admin` -> `super_admin` and `customer` -> `attendee`, gives every old event a default ticket type, organizer, venue and slug, and turns every old ticket into an order + payment record. It can run any number of times.
* **New install?** Import `database/eventhub.sql` once (phpMyAdmin -> Import, or `mysql -u root -p < database/eventhub.sql`), then `npm start`. **Never re-import that file on a database with data** - it drops the old tables.
* Manual run: `npm run migrate`.

### Configure `.env`

Set `DB_PASSWORD` (XAMPP default is empty), `SESSION_SECRET`, and later the payment/notification keys (section 6).

> **Name change.** The project is now called **SpeedTix**. The MySQL database keeps its name `eventhub` (set by `DB_NAME` in `.env`) so existing databases keep working. When you start the new version on an existing database, the default accounts are renamed automatically from `...@eventhub.com` to `...@speedtix.com` (passwords stay the same) and new tickets use the prefix `STX-` (old `EVH-` tickets still scan).

## 3. Default logins (created on first start)

| Role | Email | Password |
|---|---|---|
| Super Administrator (protected, primary) | admin@speedtix.com | Admin@123 |
| Event Organizer | organizer@speedtix.com | Organizer@123 |
| Event Staff | staff@speedtix.com | Staff@123 |
| Attendee | customer@speedtix.com | Customer@123 |

Change them (`.env` before the first start, or from the Profile page after). Passwords are bcrypt hashes. New staff / users created by organizers or the admin get a one-time temporary password and must change it at first login.

## 4. Pages

`index`, `events` (discovery), `/event/<slug>` (details), `checkout`, `tickets`, `ticket`, `dashboard` (attendee), `organizer`, `organizer-event` (editor), `staff` (scanner), `admin`, `profile`, `login`, `register`.

## 5. Folder structure

```
server.js                 Express app: security headers, sessions, CSRF, rate limits, page guards, background job
database/ speedtix.sql (v1 schema, first install) + migrate.js (safe v2 upgrade)
config/database.js        MySQL pool
middleware/               authMiddleware (roles), csrf, upload (images)
routes/                   auth, events, tickets, users, checkout (orders/payments/favorites/notifications/reports), organizer, staff, admin
controllers/              auth, user, event (public), organizerEvent (editor), organizer, staff, checkout, ticket, admin, report, notification, seo
services/                 orders (hold/finalize/waitlist/cleanup), refunds, payments (M-Pesa, Paystack), pricing, images (sharp),
                          analytics, reports (CSV/Excel/PDF), ai, notify (email/SMS/WhatsApp), ticketData (QR + PDF), totp, audit, settings, slug, inventory
public/                   HTML pages, css/style.css, js/ (main, ui, charts, uploader, one script per page)
tests/                    automated tests (npm test): logic, password reset, full event->checkout->check-in lifecycle
uploads/                  event images and avatars (created at runtime; the database stores only the paths)
```

## 6. Payments and notifications

`PAYMENTS_MODE=simulation` (default): no real money. At checkout a **demo simulator** lets you press "payment successful / failed / cancelled" - perfect for demos and your viva. The server still does everything a real payment does (order -> tickets -> QR -> notifications). The simulate endpoint is disabled when `PAYMENTS_MODE=live`.

`PAYMENTS_MODE=live`:
* **M-Pesa (Daraja STK Push)** - fill all required `MPESA_*` variables in `.env`. Use `MPESA_ENV=sandbox` with sandbox app credentials and shortcode for testing; use `MPESA_ENV=production` only with Safaricom-approved production credentials, production shortcode and production passkey. These environments are not interchangeable. `MPESA_CALLBACK_URL` must be a publicly reachable HTTPS URL ending in `/api/payments/mpesa/callback`; set a long random `MPESA_CALLBACK_TOKEN`. The application appends that token to the callback URL and rejects callbacks without it. The callback body is **never trusted**: the server asks Daraja STK Query for the transaction result before issuing tickets. `MPESA_TRANSACTION_TYPE` defaults to `CustomerPayBillOnline`; for a Till, configure the transaction type and `MPESA_PARTY_B` exactly as supplied for that Daraja shortcode.
* **Visa / Mastercard** - set `PAYSTACK_SECRET_KEY`. Customers are redirected to Paystack's page (card numbers never touch your server); the server verifies amount + currency with Paystack and via a signed webhook (`/api/payments/paystack/webhook`).
* **Bank transfer** - payment stays pending until the organizer/admin confirms it.

**Production checklist:** set `BASE_URL` to your real HTTPS site URL (not localhost or a temporary ngrok URL), set `PAYMENTS_MODE=live`, `MPESA_ENV=production`, and add the production Daraja key, secret, shortcode, passkey, callback URL and random callback token. Restart Node after changing `.env`. Do not test production with sandbox credentials or the sandbox shortcode `174379`. A successful STK initiation means Safaricom accepted the prompt request; it does not mean the customer has paid. Tickets are issued only after the server verifies a successful transaction.

For local sandbox tests, use a public HTTPS tunnel and keep the tunnel URL running. If the tunnel URL changes, update both `MPESA_CALLBACK_URL` and `BASE_URL`, then restart the server. The app logs when the checkout payment endpoint is reached, when it requests a Daraja token, the STK response code, and provider failures; it never logs consumer secrets or passkeys.

**Password-reset codes** use the same services: email needs `SMTP_*`, SMS needs `AT_*`. While no provider is configured (demo mode) the code is **printed in the server terminal** (`[SpeedTix DEV] ... password reset code ...: 123456`) and saved in the `message_outbox` table, so you can still demonstrate the whole flow.

Notifications are always stored in-app. Email needs `SMTP_*`, SMS needs Africa's Talking (`AT_*`), WhatsApp needs the Meta Cloud API (`WHATSAPP_*`; Meta only allows free-form messages inside 24 h of a customer message, otherwise approved templates are required). Without keys, messages are saved in the `message_outbox` table as "simulated". AI uses Claude if `ANTHROPIC_API_KEY` is set, otherwise built-in templates/rules.

## 7. Security

bcrypt passwords; server-side validation everywhere; parameterised SQL only; role checks on every API route **and** on protected pages; ownership checks (a user can never open another user's ticket/order by changing an ID); CSRF tokens on every write; rate limiting; Helmet + strict Content-Security-Policy (no inline scripts); session regeneration on login; optional TOTP two-factor login; password-reset OTPs (hashed, 10-minute expiry, 5 attempts, single use, throttled, no account enumeration); image validation (type, size, dimensions, real decoding by `sharp`); CSV formula-injection guard; signed QR tokens regenerated on transfer/refund; audit log of sensitive actions; no raw database errors shown to users.

## 8. Known limits (so nothing surprises you)

* **Refunds** record the refund, invalidate the QR and return the seat/ticket to stock. Sending the money back through M-Pesa/the card gateway is an operations step (the admin screen reminds you); automatic gateway refunds are not implemented.
* **Recurring events** store the repeat rule and show it; they do not auto-create one event per occurrence.
* **Camera scanning** needs HTTPS or `localhost` (browser rule). On a phone use an HTTPS tunnel such as ngrok. Chrome/Android use the built-in barcode detector; other browsers load the open-source jsQR decoder from cdnjs.
* **Waitlist** is for general-admission ticket types (not seated events).
* Sessions use the in-memory store (fine for one server). For production use Redis/MySQL session storage and HTTPS.

## 9. How to test (about 30 minutes)

1. `npm start`; open http://localhost:3000. Home, events, search/filters/sort, event page, share, favorite (needs login).
2. **Attendee** (customer@speedtix.com): open an event -> pick tickets -> Buy -> details -> summary -> M-Pesa -> press **"Payment successful"** in the demo box -> ticket + QR appear. Open My Tickets, print, download PDF.
3. **Seating**: log in as organizer -> create an event (section 4 of the editor: add a ticket type, save, add a seating zone, save seating) -> publish -> buy seats as attendee; open the same event in a second browser as another attendee: the held seats show as reserved; wait for the hold to expire (default 10 min) and they free up.
4. **Organizer** (organizer@speedtix.com): create an event end-to-end. Step 1: choose a JPG/PNG/WEBP picture (try a wrong file type, a 10 MB file and a tiny image to see the error messages), crop/rotate it, continue... Publish (goes to *pending* because approval is on).
5. **Super Admin**: Events -> **Approve**; check the dashboard charts, Users (the lock icon protects the primary admin), Settings (turn approval off), Audit logs.
6. **Staff** (staff@speedtix.com): the staff page lists **all published events** (events you are not assigned to are view-only); open an assigned event -> Start camera, scan the QR shown on the attendee's phone/screen -> **VALID**; scan again -> **ALREADY USED**; scan a random QR -> **INVALID**. Try manual search check-in.
7. **Transfer**: attendee -> ticket -> Transfer to another attendee email -> they accept in Dashboard -> Transfers; the old QR now scans as INVALID.
8. **Refund**: attendee requests refund -> organizer approves -> ticket becomes *refunded*, QR invalid, stock restored.
9. **Waitlist**: set a ticket type quantity to 1, buy it, then another attendee presses *Join waitlist*; cancel/refund the first ticket -> the waiting attendee is notified and the ticket is reserved for them.
10. **Reviews**: after a check-in, the attendee sees the review form on the event page.
11. **Forgot password**: login page -> *Forgot password?* -> enter an email or phone -> read the 6-digit code from the **server terminal** (demo mode) -> enter it -> choose a new password -> log in. Try a wrong code 5 times (it locks), an expired code, and an unknown email (same reply, no code).
12. **Contact settings**: log in as admin -> Settings -> change the address / email / phone / WhatsApp / hours / social links -> watch the preview -> Save -> open the home page: the **Contact Us** section and the footer show the new details (clear a field and it disappears). Bad emails, phone numbers and links are refused.
13. **Automated tests**: `npm test` (needs Node 22; no database required).
14. **Security**: as attendee open `/admin.html` (redirected), `GET /api/admin/users` (403), another user's `/api/tickets/<id>` (403).

## 10. API overview

Public: `GET /api/public/settings` (company contact details only), `POST /api/auth/forgot`, `/api/auth/forgot/verify`, `/api/auth/forgot/reset`, `GET /api/events`, `/api/events/:idOrSlug`, `/api/events/:id/seats`, `/api/events/recommended`, `/api/categories`.
Attendee: `/api/checkout/hold`, `/api/orders/*`, `/api/payments/*`, `/api/tickets/*`, `/api/transfers/*`, `/api/favorites/*`, `/api/notifications`, `/api/reports/*`.
Organizer: `/api/organizer/*` (dashboard, events, editor sections, images, staff, gates, attendees, orders, refunds, payouts, promote, insights).
Staff: `/api/staff/*` (events, scan, checkin, search). Admin: `/api/admin/*` (dashboard, users, events, payments, refunds, payouts, audit, settings).
The original v1 endpoints (`/api/auth/*`, `/api/events`, `/api/tickets/my`, `/api/users/stats`, `/api/admin/users|tickets|statistics`) still exist.

## 11. Colour scheme

Egerton University official colours (https://www.egerton.ac.ke/scheme), defined once as CSS variables at the top of `public/css/style.css`: dark green `#007624`, main green `#00A651`, light green `#E0EEE1`, gold `#D2AC67`, red `#ED1C24`, gray `#BCBEC1`.
