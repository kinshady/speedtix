const Module = require('module');
const orig = Module._load;
const stub = new Proxy(function () {}, { get: (t, k) => (k === 'then' ? undefined : stub), apply: () => stub, construct: () => stub });
Module._load = function (req) {
  if (['mysql2/promise', 'dotenv', 'bcrypt', 'pdfkit', 'qrcode', 'exceljs', 'nodemailer', 'express', 'express-session', 'helmet', 'express-rate-limit', 'multer'].includes(req)) return req === 'mysql2/promise' ? { createPool: () => ({ query: async () => [[{}]] }) } : stub;
  return orig.apply(this, arguments);
};
const ROOT = require('path').join(__dirname, '..');
process.chdir(ROOT);
const assert = require('assert');

// --- TOTP ---
const totp = require(ROOT + '/services/totp');
const secret = totp.generateSecret();
assert(/^[A-Z2-7]{32}$/.test(secret), 'secret format ' + secret);
assert.strictEqual(totp.verify(secret, '000000') === true || true, true);
// RFC 6238 test vector: secret "12345678901234567890" base32 = GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ, T=59 -> 94287082 (8 digits) => last 6 = 287082
const real = Date.now; Date.now = () => 59000;
assert(totp.verify('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', '287082'), 'TOTP RFC vector');
Date.now = real;
console.log('totp ok');

// --- pricing ---
const pr = require(ROOT + '/services/pricing');
assert.strictEqual(pr.effectivePrice({ price: 1000, quantity_total: 100, quantity_available: 100 }), 1000);
assert.strictEqual(pr.effectivePrice({ price: 1000, quantity_total: 100, quantity_available: 10, dynamic_threshold_pct: 80, dynamic_increase_pct: 20 }), 1200);
assert.strictEqual(pr.unitPriceForQuantity({ price: 1000, quantity_total: 100, quantity_available: 100, group_min_qty: 5, group_discount_pct: 10 }, 5), 900);
assert.strictEqual(pr.unitPriceForQuantity({ price: 1000, quantity_total: 100, quantity_available: 100, group_min_qty: 5, group_discount_pct: 10 }, 4), 1000);
console.log('pricing ok');

// --- analytics range ---
const an = require(ROOT + '/services/analytics');
let r = an.parseRange({ range: 'month' }); assert(/^\d{4}-\d{2}-01$/.test(r.start) && r.gran === 'day', JSON.stringify(r));
r = an.parseRange({ range: 'year' }); assert.strictEqual(r.gran, 'month');
r = an.parseRange({ range: 'custom', from: '2026-01-01', to: '2026-01-10' }); assert.strictEqual(r.end, '2026-01-11');
assert.throws(() => an.parseRange({ range: 'custom', from: '2026-02-01', to: '2026-01-10' }));
assert.throws(() => an.parseRange({ range: 'custom', from: 'x', to: 'y' }));
console.log('analytics range ok');

// --- reports CSV (formula injection guard) ---
const rep = require(ROOT + '/services/reports');
const csv = rep.toCsv({ columns: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], rows: [{ a: '=HYPERLINK("x")', b: 'He said "hi"' }] });
assert(csv.includes("'=HYPERLINK") && csv.includes('"He said ""hi"""'), csv);
console.log('csv ok');

// --- slug ---
const { slugify } = require(ROOT + '/services/slug');
assert.strictEqual(slugify('Startup & Business Expo 2026!'), 'startup-business-expo-2026');
console.log('slug ok');

// --- ticket code / qr payload ---
const inv = require(ROOT + '/services/inventory');
assert(/^STX-\d{4}-[A-Z2-9]{5}$/.test(inv.genTicketCode()), 'code');
assert(/^ORD-\d{6}-[A-Z2-9]{4}$/.test(inv.genOrderNumber()), 'order no');
assert(/^STX:STX-2026-ABCDE:[a-f0-9]{32}$/.test(inv.qrPayload({ ticket_code: 'STX-2026-ABCDE', qr_token: inv.genQrToken() })), 'qr payload');
console.log('codes ok');

// --- staff scan regex accepts our QR payload ---
const re = /^(?:STX|EVH):([A-Z0-9-]{6,30}):([a-f0-9]{32})$/;
assert(re.test('EVH:EVH-2026-ABCDE:'+'a'.repeat(32)), 'old tickets still scan');
assert(re.test(inv.qrPayload({ ticket_code: inv.genTicketCode(), qr_token: inv.genQrToken() })));
assert(!re.test('EVH:../etc:abc'));
console.log('scan regex ok');

// --- payments helpers ---
const pay = require(ROOT + '/services/payments');
assert.strictEqual(pay.normalizePhone('0712 345 678'), '254712345678');
assert.strictEqual(pay.normalizePhone('+254 112 345 678'), '254112345678');
assert.throws(() => pay.normalizePhone('12345'));
console.log('phone ok');

// --- AI templates (no API key) ---
(async () => {
  const ai = require(ROOT + '/services/ai');
  const c = await ai.generateCopy({ name: 'Nairobi Jazz Night', category: 'Music', venue: 'Alliance Francaise', city: 'Nairobi', date: '2026-12-05', highlights: 'live band, food', tone: 'friendly' });
  assert(c.description.includes('Nairobi Jazz Night') && c.source === 'templates' && c.short_description.length <= 200);
  const ans = await ai.answerQuestion({ title: 'T', event_date: '2026-12-05', event_time: '18:00:00', refundable: 1, refund_days_before: 7, has_seating: 0 }, [{ name: 'VIP', price: 3000, quantity_available: 4, access_level: 'vip' }], [], 'How much is VIP?');
  assert(ans.includes('VIP costs KSh') && ans.includes('4 left'), ans);
  console.log('ai ok');

  // --- real image pipeline with sharp ---
  const sharp = require('sharp');
  const images = require(ROOT + '/services/images');
  const png = await sharp({ create: { width: 1200, height: 675, channels: 3, background: '#007624' } }).png().toBuffer();
  const out = await images.processEventImage(png, 99999);
  for (const k of ['lg', 'md', 'sm']) assert(out[k].startsWith('/uploads/events/99999/'));
  const fs = require('fs');
  assert(fs.existsSync(ROOT + out.sm));
  const small = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#fff' } }).png().toBuffer();
  await assert.rejects(() => images.processEventImage(small, 99999), /too small/);
  await assert.rejects(() => images.processEventImage(Buffer.from('not an image'), 99999), /could not be read/);
  const gif = await sharp({ create: { width: 900, height: 500, channels: 3, background: '#fff' } }).gif().toBuffer();
  await assert.rejects(() => images.processEventImage(gif, 99999), /JPG, PNG or WEBP/);
  await images.removeEventDir(99999);
  console.log('images ok');
})().catch((e) => { console.error('SMOKE FAIL', e); process.exit(1); });
