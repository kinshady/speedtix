// Payment providers: Daraja STK Push and Paystack.
// Payment status is only changed after server-side provider verification.
const { HttpError } = require('../utils/http');

const MODE = () => String(process.env.PAYMENTS_MODE || 'simulation').trim().toLowerCase();
const isLive = () => MODE() === 'live';
const log = (...args) => console.info('[SpeedTix Payments]', ...args);
const logError = (message, error) => console.error('[SpeedTix Payments]', message, error?.message || error);

function normalizePhone(input) {
  let d = String(input || '').replace(/\D/g, '');
  if (d.startsWith('0')) d = '254' + d.slice(1);
  else if (d.startsWith('7') || d.startsWith('1')) d = '254' + d;
  if (!/^254[17]\d{8}$/.test(d)) throw new HttpError(400, 'Enter a valid Kenyan Safaricom number, e.g. 0712 345 678.');
  return d;
}

const darajaBase = () => String(process.env.MPESA_ENV || 'sandbox').toLowerCase() === 'production'
  ? 'https://api.safaricom.co.ke'
  : 'https://sandbox.safaricom.co.ke';
let tokenCache = { token: null, exp: 0 };

function requireMpesaConfig() {
  const need = ['MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET', 'MPESA_SHORTCODE', 'MPESA_PASSKEY', 'MPESA_CALLBACK_URL', 'MPESA_CALLBACK_TOKEN'];
  const missing = need.filter((k) => !String(process.env[k] || '').trim());
  if (missing.length) throw new HttpError(503, `M-Pesa configuration is incomplete. Missing: ${missing.join(', ')}.`);
  let callback;
  try { callback = new URL(process.env.MPESA_CALLBACK_URL); } catch { throw new HttpError(503, 'MPESA_CALLBACK_URL must be a valid public HTTPS URL.'); }
  if (callback.protocol !== 'https:') throw new HttpError(503, 'MPESA_CALLBACK_URL must use HTTPS and be publicly reachable.');
  if (!['sandbox', 'production'].includes(String(process.env.MPESA_ENV || 'sandbox').toLowerCase())) {
    throw new HttpError(503, 'MPESA_ENV must be sandbox or production.');
  }
}

async function providerFetch(url, options = {}) {
  const controller = new AbortController();
  const timeoutMs = Math.max(5000, Number(process.env.PAYMENT_HTTP_TIMEOUT_MS) || 25000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error.name === 'AbortError') throw new HttpError(504, 'The payment provider did not respond in time. Please check payment status before retrying.');
    throw new HttpError(502, 'Could not connect to the payment provider. Please try again.');
  } finally { clearTimeout(timer); }
}

async function readJson(res, provider) {
  const raw = await res.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { throw new HttpError(502, `${provider} returned an unreadable response (HTTP ${res.status}).`); }
  return data;
}

async function darajaToken() {
  if (tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
  requireMpesaConfig();
  const auth = Buffer.from(`${process.env.MPESA_CONSUMER_KEY}:${process.env.MPESA_CONSUMER_SECRET}`).toString('base64');
  log('Requesting Daraja access token; environment:', process.env.MPESA_ENV || 'sandbox');
  const res = await providerFetch(`${darajaBase()}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' }
  });
  const data = await readJson(res, 'Daraja OAuth');
  if (!res.ok || !data.access_token) {
    logError('Daraja OAuth rejected the credentials.', data.errorMessage || data.error || `HTTP ${res.status}`);
    throw new HttpError(502, data.errorMessage || data.error_description || 'Daraja authentication failed. Check the consumer key and secret for the selected environment.');
  }
  tokenCache = { token: data.access_token, exp: Date.now() + (Number(data.expires_in) || 3500) * 1000 - 60000 };
  log('Daraja access token obtained.');
  return tokenCache.token;
}

function stamp() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date());
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${v.year}${v.month}${v.day}${v.hour}${v.minute}${v.second}`;
}
const mpesaPassword = (ts) => Buffer.from(`${process.env.MPESA_SHORTCODE}${process.env.MPESA_PASSKEY}${ts}`).toString('base64');

function callbackUrl() {
  const u = new URL(process.env.MPESA_CALLBACK_URL);
  u.searchParams.set('token', process.env.MPESA_CALLBACK_TOKEN);
  return u.toString();
}

async function mpesaStkPush({ amount, phone, reference, description }) {
  requireMpesaConfig();
  const numericAmount = Math.ceil(Number(amount));
  if (!Number.isFinite(numericAmount) || numericAmount < 1) throw new HttpError(400, 'M-Pesa amount must be at least KSh 1.');
  const msisdn = normalizePhone(phone);
  const token = await darajaToken();
  const ts = stamp();
  const transactionType = process.env.MPESA_TRANSACTION_TYPE || 'CustomerPayBillOnline';
  const partyB = process.env.MPESA_PARTY_B || process.env.MPESA_SHORTCODE;
  const payload = {
    BusinessShortCode: process.env.MPESA_SHORTCODE,
    Password: mpesaPassword(ts), Timestamp: ts,
    TransactionType: transactionType, Amount: numericAmount,
    PartyA: msisdn, PartyB: partyB, PhoneNumber: msisdn,
    CallBackURL: callbackUrl(),
    AccountReference: String(reference || 'SpeedTix').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'SpeedTix',
    TransactionDesc: String(description || 'SpeedTix Ticket').replace(/[^a-zA-Z0-9 ._-]/g, '').slice(0, 13) || 'SpeedTix'
  };
  log('Sending STK Push:', { environment: process.env.MPESA_ENV || 'sandbox', phone: msisdn, amount: numericAmount, reference: payload.AccountReference, callback: process.env.MPESA_CALLBACK_URL });
  const res = await providerFetch(`${darajaBase()}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await readJson(res, 'Daraja STK Push');
  log('STK Push response:', { httpStatus: res.status, responseCode: data.ResponseCode, customerMessage: data.CustomerMessage, errorMessage: data.errorMessage });
  if (!res.ok || String(data.ResponseCode) !== '0' || !data.CheckoutRequestID) {
    throw new HttpError(502, data.errorMessage || data.ResponseDescription || data.CustomerMessage || `Daraja rejected the STK request (HTTP ${res.status}).`);
  }
  return { checkoutRequestId: data.CheckoutRequestID, merchantRequestId: data.MerchantRequestID, customerMessage: data.CustomerMessage || 'STK Push sent. Check your phone and enter your M-Pesa PIN.', raw: data };
}

async function mpesaQuery(checkoutRequestId) {
  requireMpesaConfig();
  if (!checkoutRequestId) throw new HttpError(400, 'Missing M-Pesa checkout request ID.');
  const token = await darajaToken();
  const ts = stamp();
  const payload = { BusinessShortCode: process.env.MPESA_SHORTCODE, Password: mpesaPassword(ts), Timestamp: ts, CheckoutRequestID: checkoutRequestId };
  const res = await providerFetch(`${darajaBase()}/mpesa/stkpushquery/v1/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload)
  });
  const data = await readJson(res, 'Daraja STK Query');
  if (!res.ok) throw new HttpError(502, data.errorMessage || data.ResponseDescription || `Daraja status query failed (HTTP ${res.status}).`);
  // Daraja's query response uses ResultCode for the transaction outcome. A response without it is still pending.
  if (data.ResultCode === undefined || data.ResultCode === null || data.ResultCode === '') {
    return { done: false, success: false, message: data.ResponseDescription || 'Waiting for the customer to complete payment.', raw: data };
  }
  const ok = String(data.ResultCode) === '0';
  return { done: true, success: ok, message: data.ResultDesc || data.ResponseDescription || (ok ? 'Payment confirmed.' : 'Payment was not completed.'), raw: data };
}

function callbackTokenMatches(received) {
  const expected = String(process.env.MPESA_CALLBACK_TOKEN || '');
  const actual = String(received || '');
  if (!expected || !actual) return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && require('crypto').timingSafeEqual(a, b);
}

// ---------------- Paystack (cards) ----------------
function requirePaystack() {
  if (!process.env.PAYSTACK_SECRET_KEY) throw new HttpError(503, 'Card payments are not configured on the server yet.');
}
async function paystackInit({ email, amount, reference, callbackUrl: returnUrl, metadata }) {
  requirePaystack();
  const res = await providerFetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, amount: Math.round(amount * 100), currency: 'KES', reference, callback_url: returnUrl, metadata })
  });
  const data = await readJson(res, 'Paystack');
  if (!res.ok || !data.status || !data.data?.authorization_url) throw new HttpError(502, data.message || 'Could not start the card payment.');
  return { url: data.data.authorization_url, raw: data };
}
async function paystackVerify(reference, expectedAmount) {
  requirePaystack();
  const res = await providerFetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
  });
  const data = await readJson(res, 'Paystack');
  if (!res.ok || !data.status) return { done: false, success: false, message: data.message || 'Could not verify the card payment.' };
  const d = data.data || {};
  if (d.status === 'success') {
    const amountOk = Number(d.amount) === Math.round(expectedAmount * 100) && d.currency === 'KES';
    return { done: true, success: amountOk, message: amountOk ? 'Paid' : 'Payment amount or currency mismatch.', raw: d };
  }
  if (['failed', 'abandoned', 'reversed'].includes(d.status)) return { done: true, success: false, message: `Payment ${d.status}`, raw: d };
  return { done: false, success: false, message: 'Waiting for card payment confirmation.', raw: d };
}

module.exports = { MODE, isLive, normalizePhone, mpesaStkPush, mpesaQuery, callbackTokenMatches, paystackInit, paystackVerify };
