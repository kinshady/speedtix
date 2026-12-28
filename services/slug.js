const slugify = (s) =>
  String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'event';

async function uniqueSlug(conn, title, excludeId) {
  const base = slugify(title);
  for (let i = 0; i < 100; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    const [rows] = await conn.query('SELECT id FROM events WHERE slug = ? AND id <> ?', [candidate, excludeId || 0]);
    if (rows.length === 0) return candidate;
  }
  return `${base}-${Date.now()}`;
}

module.exports = { slugify, uniqueSlug };
