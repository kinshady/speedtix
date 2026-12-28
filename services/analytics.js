// Dashboard analytics for the Super Admin (whole platform) and Organizers (own events only).
const db = require('../config/database');
const { pad, validDate, HttpError } = require('../utils/http');

const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

// range = today | week | month | year | custom (&from=YYYY-MM-DD&to=YYYY-MM-DD). "end" is exclusive.
function parseRange(q = {}) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let start, end;
  const range = q.range || 'month';
  if (range === 'today') { start = today; end = addDays(today, 1); }
  else if (range === 'week') { start = addDays(today, -((today.getDay() + 6) % 7)); end = addDays(start, 7); }
  else if (range === 'year') { start = new Date(today.getFullYear(), 0, 1); end = new Date(today.getFullYear() + 1, 0, 1); }
  else if (range === 'custom') {
    if (!validDate(q.from) || !validDate(q.to)) throw new HttpError(400, 'Please choose a valid start and end date.');
    start = new Date(`${q.from}T00:00:00`); end = addDays(new Date(`${q.to}T00:00:00`), 1);
    if (end <= start) throw new HttpError(400, 'The end date cannot be before the start date.');
    if ((end - start) / 86400000 > 731) throw new HttpError(400, 'Please choose a range of two years or less.');
  } else { start = new Date(today.getFullYear(), today.getMonth(), 1); end = new Date(today.getFullYear(), today.getMonth() + 1, 1); }
  const days = Math.round((end - start) / 86400000);
  return { range, start: fmt(start), end: fmt(end), gran: days > 62 ? 'month' : 'day' };
}

function bucketKeys(r) {
  const keys = [];
  let d = new Date(`${r.start}T00:00:00`);
  const end = new Date(`${r.end}T00:00:00`);
  if (r.gran === 'month') d = new Date(d.getFullYear(), d.getMonth(), 1);
  while (d < end) {
    keys.push(fmt(d));
    d = r.gran === 'month' ? new Date(d.getFullYear(), d.getMonth() + 1, 1) : addDays(d, 1);
  }
  return keys;
}

function fill(rows, keys) {
  const m = new Map(rows.map((x) => [String(x.k).slice(0, 10), Number(x.v)]));
  return { labels: keys, data: keys.map((k) => m.get(k) || 0) };
}

async function analytics(scope, r) {
  const org = scope.orgId ? ' AND e.organizer_id = ?' : '';
  const op = scope.orgId ? [scope.orgId] : [];
  const P = [r.start, r.end];
  const bucket = (col) => (r.gran === 'month' ? `DATE_FORMAT(${col}, '%Y-%m-01')` : `DATE(${col})`);
  const keys = bucketKeys(r);
  const one = async (sql, params) => (await db.query(sql, params))[0][0];
  const all = async (sql, params) => (await db.query(sql, params))[0];

  const [
    ticketsSold, gross, refundsDone, refundsOpen, pending, checkinsPeriod, checkinsAll, attendance,
    ev, remaining, salesSeries, revenueSeries, checkinSeries, typeDist, methodDist, catDist, locDist, perEvent
  ] = await Promise.all([
    one(`SELECT COALESCE(SUM(t.quantity),0) AS n FROM tickets t JOIN events e ON e.id=t.event_id WHERE t.purchase_date>=? AND t.purchase_date<? AND t.status IN ('valid','used')${org}`, [...P, ...op]),
    one(`SELECT COALESCE(SUM(o.total),0) AS n FROM orders o JOIN events e ON e.id=o.event_id WHERE o.status IN ('paid','partially_refunded','refunded') AND o.paid_at>=? AND o.paid_at<?${org}`, [...P, ...op]),
    one(`SELECT COALESCE(SUM(r.amount),0) AS n FROM refunds r JOIN events e ON e.id=r.event_id WHERE r.status='processed' AND r.reviewed_at>=? AND r.reviewed_at<?${org}`, [...P, ...op]),
    one(`SELECT COUNT(*) AS n FROM refunds r JOIN events e ON e.id=r.event_id WHERE r.status='requested'${org}`, op),
    one(`SELECT COUNT(*) AS n, COALESCE(SUM(p.amount),0) AS amount FROM payments p JOIN orders o ON o.id=p.order_id JOIN events e ON e.id=o.event_id WHERE p.status='pending'${org}`, op),
    one(`SELECT COUNT(*) AS n FROM check_ins c JOIN events e ON e.id=c.event_id WHERE c.result='valid' AND c.scanned_at>=? AND c.scanned_at<?${org}`, [...P, ...op]),
    one(`SELECT COUNT(*) AS n FROM check_ins c JOIN events e ON e.id=c.event_id WHERE c.result='valid'${org}`, op),
    one(`SELECT COALESCE(SUM(t.quantity),0) AS total, COALESCE(SUM(CASE WHEN t.status='used' THEN t.quantity ELSE 0 END),0) AS checked FROM tickets t JOIN events e ON e.id=t.event_id WHERE t.status IN ('valid','used')${org}`, op),
    one(`SELECT COUNT(*) AS total,
           SUM(e.status='published' AND e.event_date>=CURDATE()) AS upcoming,
           SUM(e.status='published') AS active,
           SUM(e.status='completed') AS completed,
           SUM(e.status='cancelled') AS cancelled,
           SUM(e.status='draft') AS draft,
           SUM(e.status='pending') AS pending
         FROM events e WHERE 1=1${org}`, op),
    one(`SELECT COALESCE(SUM(e.available_tickets),0) AS n FROM events e WHERE e.status='published' AND COALESCE(e.end_date,e.event_date)>=CURDATE()${org}`, op),
    all(`SELECT ${bucket('t.purchase_date')} AS k, SUM(t.quantity) AS v FROM tickets t JOIN events e ON e.id=t.event_id WHERE t.purchase_date>=? AND t.purchase_date<? AND t.status IN ('valid','used')${org} GROUP BY k`, [...P, ...op]),
    all(`SELECT ${bucket('o.paid_at')} AS k, SUM(o.total) AS v FROM orders o JOIN events e ON e.id=o.event_id WHERE o.status IN ('paid','partially_refunded','refunded') AND o.paid_at>=? AND o.paid_at<?${org} GROUP BY k`, [...P, ...op]),
    all(`SELECT ${bucket('c.scanned_at')} AS k, COUNT(*) AS v FROM check_ins c JOIN events e ON e.id=c.event_id WHERE c.result='valid' AND c.scanned_at>=? AND c.scanned_at<?${org} GROUP BY k`, [...P, ...op]),
    all(`SELECT COALESCE(tt.name,'General') AS label, SUM(t.quantity) AS value FROM tickets t JOIN events e ON e.id=t.event_id LEFT JOIN ticket_types tt ON tt.id=t.ticket_type_id WHERE t.purchase_date>=? AND t.purchase_date<? AND t.status IN ('valid','used')${org} GROUP BY label ORDER BY value DESC LIMIT 8`, [...P, ...op]),
    all(`SELECT p.method AS label, COUNT(*) AS value, SUM(p.amount) AS amount FROM payments p JOIN orders o ON o.id=p.order_id JOIN events e ON e.id=o.event_id WHERE p.status IN ('successful','refunded') AND p.verified_at>=? AND p.verified_at<?${org} GROUP BY p.method`, [...P, ...op]),
    all(`SELECT e.category AS label, SUM(t.quantity) AS value FROM tickets t JOIN events e ON e.id=t.event_id WHERE t.purchase_date>=? AND t.purchase_date<? AND t.status IN ('valid','used')${org} GROUP BY e.category ORDER BY value DESC LIMIT 8`, [...P, ...op]),
    all(`SELECT COALESCE(v.city, e.location, 'Unknown') AS label, SUM(t.quantity) AS value FROM tickets t JOIN events e ON e.id=t.event_id LEFT JOIN venues v ON v.id=e.venue_id WHERE t.purchase_date>=? AND t.purchase_date<? AND t.status IN ('valid','used')${org} GROUP BY label ORDER BY value DESC LIMIT 8`, [...P, ...op]),
    all(`SELECT e.id, e.title, COALESCE(SUM(CASE WHEN t.status IN ('valid','used') THEN t.quantity END),0) AS sold,
                COALESCE(SUM(CASE WHEN t.status='used' THEN t.quantity END),0) AS checked_in
         FROM events e LEFT JOIN tickets t ON t.event_id=e.id WHERE e.status IN ('published','completed')${org}
         GROUP BY e.id, e.title ORDER BY e.event_date DESC LIMIT 8`, op)
  ]);

  const out = {
    range: r,
    kpis: {
      total_events: Number(ev.total || 0), active_events: Number(ev.active || 0), upcoming_events: Number(ev.upcoming || 0),
      completed_events: Number(ev.completed || 0), cancelled_events: Number(ev.cancelled || 0),
      draft_events: Number(ev.draft || 0), pending_events: Number(ev.pending || 0),
      tickets_sold: Number(ticketsSold.n), tickets_remaining: Number(remaining.n),
      gross_revenue: Number(gross.n), refunds_amount: Number(refundsDone.n), total_revenue: Number(gross.n) - Number(refundsDone.n),
      pending_payments: Number(pending.n), pending_amount: Number(pending.amount),
      refund_requests: Number(refundsOpen.n),
      checkins_period: Number(checkinsPeriod.n), total_checkins: Number(checkinsAll.n),
      total_attendees: Number(attendance.total), checked_in_attendees: Number(attendance.checked)
    },
    charts: {
      ticket_sales: fill(salesSeries, keys),
      revenue: fill(revenueSeries, keys),
      checkins: fill(checkinSeries, keys),
      ticket_types: typeDist.map((x) => ({ label: x.label, value: Number(x.value) })),
      payment_methods: methodDist.map((x) => ({ label: x.label, value: Number(x.value), amount: Number(x.amount) })),
      categories: catDist.map((x) => ({ label: x.label, value: Number(x.value) })),
      locations: locDist.map((x) => ({ label: x.label, value: Number(x.value) })),
      attendance: perEvent.map((x) => ({ label: x.title, sold: Number(x.sold), checked_in: Number(x.checked_in) }))
    }
  };

  if (!scope.orgId) {
    const [users, newUsers, newEvents, userSeries, eventSeries] = await Promise.all([
      one(`SELECT COUNT(*) AS total, SUM(role='attendee') AS attendees, SUM(role='organizer') AS organizers, SUM(role='staff') AS staff, SUM(role='super_admin') AS admins FROM users`, []),
      one('SELECT COUNT(*) AS n FROM users WHERE created_at>=? AND created_at<?', P),
      one('SELECT COUNT(*) AS n FROM events WHERE created_at>=? AND created_at<?', P),
      all(`SELECT ${bucket('created_at')} AS k, COUNT(*) AS v FROM users WHERE created_at>=? AND created_at<? GROUP BY k`, P),
      all(`SELECT ${bucket('created_at')} AS k, COUNT(*) AS v FROM events WHERE created_at>=? AND created_at<? GROUP BY k`, P)
    ]);
    Object.assign(out.kpis, {
      total_users: Number(users.total), total_attendees_users: Number(users.attendees), total_organizers: Number(users.organizers),
      total_staff: Number(users.staff), total_admins: Number(users.admins), new_users: Number(newUsers.n), new_events: Number(newEvents.n)
    });
    out.charts.user_growth = fill(userSeries, keys);
    out.charts.event_growth = fill(eventSeries, keys);
  }
  return out;
}

module.exports = { analytics, parseRange };
