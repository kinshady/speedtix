// Small helpers shared by all controllers.
class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Wraps async route handlers so any thrown error reaches the error middleware.
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const bad = (message) => new HttpError(400, message);
const notFound = (message = 'Not found.') => new HttpError(404, message);
const forbidden = (message = 'Unauthorized access.') => new HttpError(403, message);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_RE = /^\p{L}[\p{L}\s'.-]*$/u;
const PHONE_RE = /^\+?[0-9 ()-]{9,16}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;

const str = (v, max = 5000) => String(v ?? '').trim().slice(0, max);
const intOr = (v, fallback = null) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? fallback : Math.trunc(Number(v)));
const numOr = (v, fallback = null) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? fallback : Number(v));
const validDate = (v) => DATE_RE.test(v) && !Number.isNaN(Date.parse(v));
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const dtStr = (v) => (v ? String(v).replace('T', ' ').slice(0, 19) : null); // for datetime-local inputs
const money = (n) => Number(Number(n || 0).toFixed(2));

module.exports = {
  HttpError, ah, bad, notFound, forbidden,
  EMAIL_RE, NAME_RE, PHONE_RE, DATE_RE, TIME_RE,
  str, intOr, numOr, validDate, todayStr, dtStr, money, pad
};
