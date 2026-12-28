// SEO: sitemap, robots, and the public event page with meta tags / Open Graph / structured data.
const fs = require('fs');
const path = require('path');
const db = require('../config/database');

const base = (req) => (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const abs = (req, p) => (!p ? null : /^https?:\/\//i.test(p) ? p : `${base(req)}${p}`);

exports.robots = (req, res) => {
  res.type('text/plain').send(`User-agent: *\nDisallow: /api/\nDisallow: /admin.html\nDisallow: /organizer.html\nDisallow: /staff.html\nSitemap: ${base(req)}/sitemap.xml\n`);
};

exports.sitemap = async (req, res, next) => {
  try {
    const [rows] = await db.query("SELECT slug, COALESCE(updated_at, published_at, created_at) AS m FROM events WHERE status = 'published' ORDER BY id DESC LIMIT 5000");
    const urls = [`<url><loc>${base(req)}/</loc></url>`, `<url><loc>${base(req)}/events.html</loc></url>`]
      .concat(rows.map((r) => `<url><loc>${base(req)}/event/${esc(r.slug)}</loc><lastmod>${String(r.m).slice(0, 10)}</lastmod></url>`));
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`);
  } catch (e) { next(e); }
};

let template = null;
exports.eventPage = async (req, res, next) => {
  try {
    if (!template) template = fs.readFileSync(path.join(__dirname, '..', 'public', 'event-details.html'), 'utf8');
    const key = String(req.params.slug);
    const [rows] = await db.query(
      `SELECT e.*, v.name AS venue_name, v.address AS venue_address, v.city AS venue_city, v.country AS venue_country, u.full_name AS organizer_name
       FROM events e LEFT JOIN venues v ON v.id = e.venue_id LEFT JOIN users u ON u.id = e.organizer_id
       WHERE (e.slug = ? OR e.id = ?) AND e.status IN ('published','completed','cancelled')`, [key, /^\d+$/.test(key) ? Number(key) : 0]
    );
    const ev = rows[0];
    let html = template.replace('<head>', '<head>\n  <base href="/">');
    if (ev) {
      const url = `${base(req)}/event/${ev.slug}`;
      const desc = (ev.short_description || String(ev.description || '').replace(/\s+/g, ' ')).slice(0, 200);
      const img = abs(req, ev.image_lg || ev.image);
      const title = `${ev.title} | SpeedTix`;
      const date = String(ev.event_date || '').slice(0, 10);
      const ld = {
        '@context': 'https://schema.org', '@type': 'Event', name: ev.title, description: desc,
        startDate: `${date}T${String(ev.event_time || '00:00').slice(0, 5)}:00+03:00`,
        endDate: `${String(ev.end_date || ev.event_date).slice(0, 10)}T${String(ev.end_time || '23:59').slice(0, 5)}:00+03:00`,
        eventStatus: ev.status === 'cancelled' ? 'https://schema.org/EventCancelled' : 'https://schema.org/EventScheduled',
        eventAttendanceMode: ev.event_type === 'virtual' ? 'https://schema.org/OnlineEventAttendanceMode' : ev.event_type === 'hybrid' ? 'https://schema.org/MixedEventAttendanceMode' : 'https://schema.org/OfflineEventAttendanceMode',
        location: ev.event_type === 'virtual' ? { '@type': 'VirtualLocation', url: ev.virtual_url || url }
          : { '@type': 'Place', name: ev.venue_name || ev.location, address: { '@type': 'PostalAddress', streetAddress: ev.venue_address || '', addressLocality: ev.venue_city || '', addressCountry: ev.venue_country || 'KE' } },
        image: img ? [img] : undefined,
        organizer: ev.organizer_name ? { '@type': 'Person', name: ev.organizer_name } : undefined,
        offers: { '@type': 'Offer', url, price: Number(ev.ticket_price), priceCurrency: 'KES', availability: ev.available_tickets > 0 ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut' }
      };
      const meta = `
  <meta name="description" content="${esc(desc)}">
  <link rel="canonical" href="${esc(url)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="SpeedTix">
  <meta property="og:title" content="${esc(ev.title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:url" content="${esc(url)}">
  ${img ? `<meta property="og:image" content="${esc(img)}">\n  <meta property="og:image:alt" content="${esc(ev.image_alt || ev.title)}">` : ''}
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(ev.title)}">
  <meta name="twitter:description" content="${esc(desc)}">
  ${img ? `<meta name="twitter:image" content="${esc(img)}">` : ''}
  <script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
`;
      html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`).replace('</head>', `${meta}</head>`);
    }
    res.type('html').send(html);
  } catch (e) { next(e); }
};
