// Notifications: in-app (always) + email / SMS / WhatsApp (when configured in .env).
// If a provider is not configured, the message is stored in message_outbox as "simulated" so nothing is lost.
const db = require('../config/database');

async function outbox(channel, recipient, subject, body, status, error) {
  try {
    await db.query(
      'INSERT INTO message_outbox (channel, recipient, subject, body, status, error) VALUES (?, ?, ?, ?, ?, ?)',
      [channel, recipient, subject || null, String(body).slice(0, 5000), status, error ? String(error).slice(0, 500) : null]
    );
  } catch (e) { /* never break the main action because of logging */ }
}

let transporter = null;
async function sendEmail(to, subject, text, attachments) {
  if (!to) return;
  if (!process.env.SMTP_HOST) return outbox('email', to, subject, text, 'simulated');
  try {
    if (!transporter) {
      const nodemailer = require('nodemailer');
      transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT) || 587,
        secure: Number(process.env.SMTP_PORT) === 465,
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined
      });
    }
    await transporter.sendMail({
      from: process.env.MAIL_FROM || 'SpeedTix <no-reply@speedtix.local>',
      to, subject, text, attachments
    });
    await outbox('email', to, subject, text, 'sent');
  } catch (err) {
    await outbox('email', to, subject, text, 'failed', err.message);
  }
}

function intlPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('254')) return '+' + d;
  if (d.startsWith('0')) return '+254' + d.slice(1);
  return d ? '+' + d : '';
}

async function sendSms(to, text) {
  const phone = intlPhone(to);
  if (!phone) return;
  if (!process.env.AT_API_KEY || !process.env.AT_USERNAME) return outbox('sms', phone, null, text, 'simulated');
  try {
    const host = process.env.AT_USERNAME === 'sandbox' ? 'api.sandbox.africastalking.com' : 'api.africastalking.com';
    const res = await fetch(`https://${host}/version1/messaging`, {
      method: 'POST',
      headers: { apiKey: process.env.AT_API_KEY, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: process.env.AT_USERNAME, to: phone, message: text })
    });
    await outbox('sms', phone, null, text, res.ok ? 'sent' : 'failed', res.ok ? null : `HTTP ${res.status}`);
  } catch (err) {
    await outbox('sms', phone, null, text, 'failed', err.message);
  }
}

async function sendWhatsApp(to, text) {
  const phone = intlPhone(to).replace('+', '');
  if (!phone) return;
  if (!process.env.WHATSAPP_TOKEN || !process.env.WHATSAPP_PHONE_ID) return outbox('whatsapp', phone, null, text, 'simulated');
  try {
    const res = await fetch(`https://graph.facebook.com/v19.0/${process.env.WHATSAPP_PHONE_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: text } })
    });
    await outbox('whatsapp', phone, null, text, res.ok ? 'sent' : 'failed', res.ok ? null : `HTTP ${res.status}`);
  } catch (err) {
    await outbox('whatsapp', phone, null, text, 'failed', err.message);
  }
}

// notify(userId, { type, title, message, link }, { email: true, sms: false, whatsapp: false })
async function notify(userId, n, channels = {}) {
  try {
    const ch = { email: true, sms: false, whatsapp: false, ...channels };
    await db.query(
      'INSERT INTO notifications (user_id, type, title, message, link) VALUES (?, ?, ?, ?, ?)',
      [userId, n.type, n.title, n.message, n.link || null]
    );
    const [rows] = await db.query('SELECT email, phone FROM users WHERE id = ?', [userId]);
    if (!rows[0]) return;
    const base = process.env.BASE_URL || 'http://localhost:3000';
    const full = `${n.message}${n.link ? `\n\n${base}/${String(n.link).replace(/^\//, '')}` : ''}`;
    if (ch.email) await sendEmail(rows[0].email, n.title, full, n.attachments);
    if (ch.sms && rows[0].phone) await sendSms(rows[0].phone, `${n.title}: ${n.message}`.slice(0, 300));
    if (ch.whatsapp && rows[0].phone) await sendWhatsApp(rows[0].phone, `${n.title}\n${n.message}`);
  } catch (err) {
    console.error('Notify failed:', err.message);
  }
}

async function notifyMany(userIds, n, channels) {
  for (const id of [...new Set(userIds)]) await notify(id, n, channels);
}

async function notifyAdmins(n, channels = { email: false }) {
  const [admins] = await db.query("SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'");
  await notifyMany(admins.map((a) => a.id), n, channels);
}

module.exports = { notify, notifyMany, notifyAdmins, sendEmail, sendSms, sendWhatsApp };
