// Ticket pricing rules: dynamic pricing, group discounts, promo / discount / referral / flash-sale codes.
const { HttpError, money } = require('../utils/http');

// Dynamic pricing: once X% of a ticket type is sold, the price rises by Y% (organizer-configured).
function effectivePrice(type) {
  let price = Number(type.price);
  const total = Number(type.quantity_total);
  if (type.dynamic_threshold_pct && type.dynamic_increase_pct && total > 0) {
    const soldPct = ((total - Number(type.quantity_available)) / total) * 100;
    if (soldPct >= Number(type.dynamic_threshold_pct)) price *= 1 + Number(type.dynamic_increase_pct) / 100;
  }
  return money(price);
}

// Group discount: buy at least N of this ticket type and the unit price drops by P%.
function unitPriceForQuantity(type, qty) {
  let price = effectivePrice(type);
  if (type.group_min_qty && type.group_discount_pct && qty >= Number(type.group_min_qty)) {
    price *= 1 - Number(type.group_discount_pct) / 100;
  }
  return money(price);
}

// Returns { promo, discount } or throws a friendly error.
async function validatePromo(conn, code, eventId, units, subtotal) {
  const clean = String(code || '').trim().toUpperCase();
  const [rows] = await conn.query(
    `SELECT * FROM promo_codes
     WHERE code = ? AND (event_id IS NULL OR event_id = ?) AND status = 'active'
       AND (starts_at IS NULL OR starts_at <= NOW()) AND (ends_at IS NULL OR ends_at >= NOW())
       AND (max_uses IS NULL OR used_count < max_uses)`,
    [clean, eventId]
  );
  const promo = rows[0];
  if (!promo) throw new HttpError(400, 'Invalid or expired promo code.');
  if (promo.min_quantity && units < promo.min_quantity) {
    throw new HttpError(400, `This code needs at least ${promo.min_quantity} tickets.`);
  }
  let discount = promo.discount_type === 'percent'
    ? subtotal * Number(promo.discount_value) / 100
    : Number(promo.discount_value);
  discount = money(Math.min(discount, subtotal));
  return { promo, discount };
}

module.exports = { effectivePrice, unitPriceForQuantity, validatePromo };
