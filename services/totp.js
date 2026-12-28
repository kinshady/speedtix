// Two-factor authentication (TOTP, compatible with Google Authenticator / Authy / Microsoft Authenticator)
const crypto = require('crypto');
const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHA[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHA[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  let bits = 0, value = 0; const out = [];
  for (const c of String(str).replace(/=+$/, '').toUpperCase()) {
    const i = ALPHA.indexOf(c);
    if (i < 0) continue;
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function hotp(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[19] & 15;
  const code = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(code % 1000000).padStart(6, '0');
}

function verify(secret, token) {
  const t = String(token || '').replace(/\s/g, '');
  if (!secret || !/^\d{6}$/.test(t)) return false;
  const counter = Math.floor(Date.now() / 30000);
  for (let w = -1; w <= 1; w++) if (hotp(secret, counter + w) === t) return true;
  return false;
}

const generateSecret = () => base32Encode(crypto.randomBytes(20));
const otpauthUrl = (email, secret) => `otpauth://totp/SpeedTix:${encodeURIComponent(email)}?secret=${secret}&issuer=SpeedTix`;

module.exports = { generateSecret, verify, otpauthUrl };
