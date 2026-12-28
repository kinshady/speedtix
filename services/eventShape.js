// Shared event shaping for API responses (image URLs, public URL, sold count).
const EVENT_CARD_COLS = `e.id, e.slug, e.title, e.short_description, e.category, e.event_kind, e.event_type, e.location,
  e.event_date, e.event_time, e.end_date, e.end_time, e.ticket_price, e.total_tickets, e.available_tickets,
  e.image, e.image_sm, e.image_lg, e.image_alt, e.has_seating, e.status, e.organizer_id, e.published_at,
  v.name AS venue_name, v.city AS venue_city, u.full_name AS organizer_name, u.organization AS organizer_org`;

function shapeEvent(r) {
  if (!r) return r;
  return {
    ...r,
    sold: Number(r.total_tickets || 0) - Number(r.available_tickets || 0),
    card_image: r.image_sm || r.image || null,
    large_image: r.image_lg || r.image || null,
    url: `/event/${r.slug || r.id}`
  };
}

module.exports = { EVENT_CARD_COLS, shapeEvent };
