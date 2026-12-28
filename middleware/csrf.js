// CSRF protection: every POST/PUT/PATCH/DELETE must send the session's token in the X-CSRF-Token header.
const crypto = require('crypto');

function csrfToken(req) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  return req.session.csrf;
}

function csrfProtect(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const sent = String(req.get('x-csrf-token') || '');
  const real = String(req.session.csrf || '');
  const ok = sent.length > 0 && sent.length === real.length &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(real));
  if (!ok) {
    return res.status(403).json({
      message: 'Security check failed. Please refresh the page and try again.',
      code: 'CSRF'
    });
  }
  next();
}

module.exports = { csrfToken, csrfProtect };
