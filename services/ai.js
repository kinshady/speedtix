// "AI" features.
//   - With ANTHROPIC_API_KEY in .env the writing + assistant use Claude.
//   - Without a key, built-in template / rule logic is used, so every feature still works offline.
// AI only SUGGESTS. It never changes prices or any other financial setting automatically.
const db = require('../config/database');
const { shapeEvent, EVENT_CARD_COLS } = require('./eventShape');

async function llm(system, user, maxTokens = 900) {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: process.env.AI_MODEL || 'claude-sonnet-4-6', max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] })
    });
    if (!res.ok) return null;
    const j = await res.json();
    return (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || null;
  } catch (e) { return null; }
}

// ---------------- 1. Event copywriter ----------------
const OPENERS = {
  Music: ['Get ready for a night of unforgettable live music', 'Feel the beat at one of the most anticipated music events of the season'],
  Sports: ['The action you have been waiting for is here', 'Bring your energy and your team spirit'],
  Conferences: ['Learn, connect and grow with leaders in the field', 'A day of insight, ideas and meaningful networking'],
  Business: ['Meet the people and ideas shaping tomorrow\'s business', 'Network, pitch and discover your next opportunity'],
  Entertainment: ['Laughter, fun and a great atmosphere await you', 'An evening of entertainment you will be talking about for weeks'],
  Festivals: ['Celebrate culture, food and community together', 'A vibrant festival experience for the whole family'],
  default: ['Join us for an experience you will not want to miss', 'Mark your calendar for something special']
};
const TONES = { exciting: 'Don\'t miss out - tickets are going fast!', professional: 'Secure your place early to guarantee entry.', friendly: 'Bring your friends and make some memories!' };

async function generateCopy(input) {
  const name = input.name || 'Your event';
  const category = input.category || 'Event';
  const where = [input.venue, input.city].filter(Boolean).join(', ');
  const when = input.date || '';
  const highlights = String(input.highlights || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  const tone = TONES[input.tone] ? input.tone : 'exciting';

  const prompt = `Event name: ${name}\nCategory: ${category}\nVenue: ${where || 'TBA'}\nDate: ${when || 'TBA'}\nHighlights: ${highlights.join('; ') || 'none given'}\nTone: ${tone}\nAudience: Kenya.`;
  const ai = await llm(
    'You write marketing copy for event ticketing in Kenya. Reply ONLY with JSON: {"description":"2 short paragraphs","short_description":"max 200 chars","headline":"max 70 chars","social_caption":"max 220 chars with 2-3 hashtags","email":"promotional email with subject line first"}. Never invent prices, times or guests that were not provided.',
    prompt
  );
  if (ai) {
    try {
      const j = JSON.parse(ai.replace(/^```json|```$/g, '').trim());
      if (j.description) return { ...j, source: 'claude' };
    } catch (e) { /* fall back to templates */ }
  }

  const list = OPENERS[category] || OPENERS.default;
  const opener = list[name.length % list.length];
  const hl = highlights.length ? ` Highlights include ${highlights.slice(0, 5).join(', ')}.` : '';
  const loc = where ? ` at ${where}` : '';
  const dt = when ? ` on ${when}` : '';
  return {
    description: `${opener}. ${name} takes place${loc}${dt}.${hl}\n\nWhether you are coming alone or with friends and family, this ${category.toLowerCase()} event is designed to give you a smooth, memorable experience from the moment you arrive. ${TONES[tone]}`,
    short_description: `${name}${loc}${dt}. ${TONES[tone]}`.slice(0, 200),
    headline: `${name} - ${opener.split(' ').slice(0, 6).join(' ')}...`.slice(0, 70),
    social_caption: `${name} is coming${loc}${dt}! ${TONES[tone]} #${category.replace(/\W/g, '')} #SpeedTixKE #Kenya`.slice(0, 220),
    email: `Subject: You're invited - ${name}\n\nHello,\n\n${opener}. ${name} is happening${loc}${dt}.${hl}\n\n${TONES[tone]}\n\nGet your tickets on SpeedTix today.\n\nSee you there!`,
    source: 'templates'
  };
}

// ---------------- 2. Event assistant ----------------
async function answerQuestion(event, types, sessions, question) {
  const q = String(question || '').toLowerCase();
  const kes = (n) => (Number(n) === 0 ? 'Free' : `KSh ${Number(n).toLocaleString('en-KE')}`);
  const date = String(event.event_date || '').slice(0, 10);
  const time = String(event.event_time || '').slice(0, 5);
  const typeMatch = types.find((t) => q.includes(String(t.name).toLowerCase()) || (t.access_level && q.includes(String(t.access_level).toLowerCase())));
  const left = (t) => (t.quantity_available > 0 ? `${t.quantity_available} left` : 'sold out');

  if (/refund|cancel/.test(q)) return event.refundable ? `Refunds are allowed up to ${event.refund_days_before} day(s) before the event. ${event.refund_policy || ''}`.trim() : 'This event does not allow refunds.';
  if (typeMatch && /price|cost|how much|ksh|pay|available|left|ticket/.test(q)) return `${typeMatch.name} costs ${kes(typeMatch.price)} (${left(typeMatch)}). ${typeMatch.description || ''}`.trim();
  if (/price|cost|how much|cheap|ticket type|vip|vvip|early/.test(q)) return types.length ? 'Ticket prices: ' + types.map((t) => `${t.name} ${kes(t.price)} (${left(t)})`).join('; ') + '.' : 'Ticket prices have not been published yet.';
  if (/available|sold out|left|remaining|tickets?|capacity/.test(q)) return types.length ? 'Availability: ' + types.map((t) => `${t.name} - ${left(t)}`).join('; ') + '.' : 'No tickets are on sale yet.';
  if (/what time|start|begin|when|date|day|end|finish/.test(q)) return `${event.title} starts on ${date} at ${time}${event.end_time ? ` and ends at ${String(event.end_time).slice(0, 5)}` : ''}.`;
  if (/where|venue|location|address|parking|map|directions/.test(q)) return `${event.title} is at ${event.venue_name || event.location}${event.venue_city ? `, ${event.venue_city}` : ''}.${event.parking_info ? ` Parking: ${event.parking_info}` : ''}`;
  if (/schedule|agenda|programme|program|session|speaker/.test(q)) return sessions.length ? 'Schedule: ' + sessions.map((s) => `${String(s.start_time).slice(0, 5)} ${s.title}`).join('; ') + '.' : 'The organizer has not published a schedule yet.';
  if (/age|kids|children|minor/.test(q)) return event.age_restriction ? `Age policy: ${event.age_restriction}.` : 'No age restriction has been published for this event.';
  if (/seat/.test(q)) return event.has_seating ? 'This event has assigned seating - you pick your seats at checkout.' : 'This event uses general admission (no assigned seats).';
  if (/contact|organi[sz]er|phone|email/.test(q)) return `Contact the organizer: ${[event.contact_email, event.contact_phone].filter(Boolean).join(' / ') || 'no contact published yet'}.`;

  const ai = await llm(
    'You are the SpeedTix assistant. Answer using ONLY the event facts provided. If the answer is not in the facts, say you do not know and suggest contacting the organizer. Keep it under 60 words.',
    `FACTS: ${JSON.stringify({ title: event.title, date, time, venue: event.venue_name || event.location, description: event.description, ticket_types: types.map((t) => ({ name: t.name, price: t.price, left: t.quantity_available })), refund_policy: event.refund_policy })}\nQUESTION: ${question}`, 300
  );
  return ai || 'I can help with the date, time, venue, ticket prices, availability, schedule and refunds. Try asking, for example: "How much is VIP?"';
}

// ---------------- 3. Recommendations ----------------
async function recommend(user, limit = 8) {
  const [events] = await db.query(
    `SELECT ${EVENT_CARD_COLS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id LEFT JOIN users u ON u.id=e.organizer_id
     WHERE e.status='published' AND COALESCE(e.end_date,e.event_date)>=CURDATE() ORDER BY e.event_date LIMIT 150`
  );
  let interests = [], favCats = {}, buyCats = {}, cities = new Set(), owned = new Set();
  if (user) {
    const [[u]] = await db.query('SELECT interests FROM users WHERE id = ?', [user.id]).then((r) => [[r[0][0] || {}]]);
    interests = String((u && u.interests) || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
    const [fav] = await db.query('SELECT e.category FROM favorites f JOIN events e ON e.id=f.event_id WHERE f.user_id=?', [user.id]);
    fav.forEach((f) => { favCats[f.category] = (favCats[f.category] || 0) + 1; });
    const [buy] = await db.query("SELECT e.category, v.city, e.id FROM tickets t JOIN events e ON e.id=t.event_id LEFT JOIN venues v ON v.id=e.venue_id WHERE t.user_id=? AND t.status IN ('valid','used')", [user.id]);
    buy.forEach((b) => { buyCats[b.category] = (buyCats[b.category] || 0) + 1; if (b.city) cities.add(b.city); owned.add(b.id); });
  }
  const scored = events.filter((e) => !owned.has(e.id)).map((e) => {
    let score = Math.log(1 + (e.total_tickets - e.available_tickets));
    const why = [];
    if (interests.some((i) => String(e.category).toLowerCase().includes(i) || String(e.title).toLowerCase().includes(i))) { score += 3; why.push('matches your interests'); }
    if (favCats[e.category]) { score += Math.min(4, 2 * favCats[e.category]); why.push(`you saved other ${e.category} events`); }
    if (buyCats[e.category]) { score += 2; why.push(`you have attended ${e.category} events`); }
    if (e.venue_city && cities.has(e.venue_city)) { score += 2; why.push(`near ${e.venue_city}`); }
    const days = (new Date(`${String(e.event_date).slice(0, 10)}T00:00:00`) - new Date()) / 86400000;
    if (days >= 0 && days <= 30) score += 0.5;
    return { ...shapeEvent(e), score, reason: why[0] ? `Recommended: ${why[0]}` : 'Popular right now' };
  });
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

// ---------------- 4. Sales insights (suggestions only) ----------------
async function salesInsights(eventId) {
  const [evs] = await db.query('SELECT * FROM events WHERE id = ?', [eventId]);
  const event = evs[0];
  const [types] = await db.query('SELECT * FROM ticket_types WHERE event_id = ? ORDER BY sort_order, id', [eventId]);
  const [[last7]] = await db.query("SELECT COALESCE(SUM(quantity),0) AS n FROM tickets WHERE event_id=? AND status IN ('valid','used') AND purchase_date >= DATE_SUB(NOW(), INTERVAL 7 DAY)", [eventId]).then((r) => [[r[0][0]]]);
  const [[prev7]] = await db.query("SELECT COALESCE(SUM(quantity),0) AS n FROM tickets WHERE event_id=? AND status IN ('valid','used') AND purchase_date >= DATE_SUB(NOW(), INTERVAL 14 DAY) AND purchase_date < DATE_SUB(NOW(), INTERVAL 7 DAY)", [eventId]).then((r) => [[r[0][0]]]);
  const [bySold] = await db.query("SELECT ticket_type_id, SUM(quantity) AS n FROM tickets WHERE event_id=? AND status IN ('valid','used') GROUP BY ticket_type_id", [eventId]);
  const [[rate]] = await db.query(
    `SELECT SUM(t.status='used') AS used, COUNT(*) AS total FROM tickets t JOIN events e ON e.id=t.event_id
     WHERE e.organizer_id=? AND e.status='completed' AND t.status IN ('valid','used')`, [event.organizer_id]
  ).then((r) => [[r[0][0]]]);

  const total = types.reduce((s, t) => s + t.quantity_total, 0);
  const available = types.reduce((s, t) => s + t.quantity_available, 0);
  const sold = total - available;
  const soldPct = total ? Math.round((sold / total) * 100) : 0;
  const velocity = Number(last7.n) / 7;
  const daysLeft = event.event_date ? Math.ceil((new Date(`${String(event.event_date).slice(0, 10)}T00:00:00`) - new Date()) / 86400000) : null;
  const showUp = rate && rate.total >= 20 ? Number(rate.used) / Number(rate.total) : 0.85;
  const trend = Number(last7.n) > Number(prev7.n) * 1.15 ? 'rising' : Number(last7.n) < Number(prev7.n) * 0.85 ? 'falling' : 'steady';
  const projected = velocity > 0 && daysLeft > 0 ? Math.min(total, Math.round(sold + velocity * daysLeft)) : sold;

  const tips = [];
  if (soldPct >= 80 && daysLeft > 7) tips.push('Demand is very strong with a week or more to go. Consider raising prices a little or enabling dynamic pricing on your top ticket type.');
  if (soldPct < 30 && daysLeft !== null && daysLeft <= 14 && daysLeft >= 0) tips.push('Sales are slow and the event is close. Consider a flash-sale promo code (10-15%) and sharing the event on WhatsApp.');
  if (trend === 'falling') tips.push('Weekly sales are falling. A reminder email to people who saved this event may help.');
  types.forEach((t) => { if (t.quantity_total > 0 && t.quantity_available === 0) tips.push(`${t.name} is sold out. Consider releasing more tickets or enabling the waitlist message.`); });
  if (!tips.length) tips.push('Sales are on track. Keep promoting and check again in a few days.');

  const out = {
    summary: { total, sold, available, sold_pct: soldPct, days_left: daysLeft },
    velocity_per_day: Number(velocity.toFixed(1)), trend,
    projected_final_sales: projected,
    days_to_sell_out: velocity > 0 && available > 0 ? Math.ceil(available / velocity) : null,
    predicted_attendance: Math.round(sold * showUp), show_up_rate_pct: Math.round(showUp * 100),
    ticket_types: types.map((t) => ({ name: t.name, price: Number(t.price), sold: Number((bySold.find((b) => b.ticket_type_id === t.id) || {}).n || 0), total: t.quantity_total })).sort((a, b) => b.sold - a.sold),
    suggestions: tips,
    note: 'These are suggestions only. SpeedTix never changes your prices or financial settings automatically.'
  };
  const narrative = await llm('You are a concise event-sales analyst. Write 2-3 sentences. Do not invent numbers.', JSON.stringify(out), 250);
  if (narrative) out.narrative = narrative;
  return out;
}

module.exports = { generateCopy, answerQuestion, recommend, salesInsights, llm };
