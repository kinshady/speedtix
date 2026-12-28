// Platform settings stored in the "settings" table (editable by the Super Administrator).
const db = require('../config/database');

const DEFAULTS = {
  site_name: 'SpeedTix',
  platform_fee_percent: '5',
  require_event_approval: '1',
  order_hold_minutes: '10',
  waitlist_window_minutes: '30',
  support_email: 'support@speedtix.co.ke',
  // Contact details shown in the "Contact Us" section and the footer (editable by the Super Admin)
  company_address: 'Kenyatta Avenue, Nairobi, Kenya',
  company_phone: '+254 700 000 000',
  whatsapp_number: '',
  business_hours: 'Mon - Fri, 8:00 AM - 5:00 PM',
  facebook_url: '',
  x_url: '',
  instagram_url: ''
};

// The only settings that are safe to show to everyone (never fees, approval rules, etc.)
const PUBLIC_KEYS = ['site_name', 'company_address', 'support_email', 'company_phone', 'whatsapp_number', 'business_hours', 'facebook_url', 'x_url', 'instagram_url'];

async function getAll(conn = db) {
  const [rows] = await conn.query('SELECT setting_key, setting_value FROM settings');
  const out = { ...DEFAULTS };
  rows.forEach((r) => { out[r.setting_key] = r.setting_value; });
  return out;
}

async function get(key, conn = db) {
  const all = await getAll(conn);
  return all[key];
}

async function getNumber(key, conn = db) {
  return Number(await get(key, conn));
}

module.exports = { DEFAULTS, PUBLIC_KEYS, getAll, get, getNumber };
