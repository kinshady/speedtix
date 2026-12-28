// ============================================================
// dashboard.js - attendee dashboard: overview, tickets, favorites, orders, payments, transfers, notifications, reports
// ============================================================
layoutReady.then(() => {
  const root = $('#dashRoot');
  if (!root) return;
  if (!currentUser) { location.href = '/login.html?next=dashboard.html'; return; }
  if (currentUser.role !== 'attendee') { location.href = ROLE_HOME[currentUser.role]; return; }

  mountDashboard(root, {
    title: 'My Dashboard', user: currentUser,
    tabs: [
      { id: 'overview', label: 'Overview', icon: '🏠', render: overview },
      { id: 'tickets', label: 'My Tickets', icon: '🎟️', render: ticketsTab },
      { id: 'favorites', label: 'Favorites', icon: '♥', render: favorites },
      { id: 'orders', label: 'Orders & Payments', icon: '🧾', render: orders },
      { id: 'transfers', label: 'Transfers', icon: '↔', render: transfers },
      { id: 'notifications', label: 'Notifications', icon: '🔔', render: notifications },
      { id: 'reports', label: 'Reports', icon: '📄', render: (c) => { c.innerHTML = '<div class="dash-title"><h1>My reports</h1></div><div id="repBox"></div>'; return reportPanel($('#repBox', c)); } },
      { id: 'profile', label: 'Profile', icon: '👤', href: '/profile.html' }
    ]
  });
});

async function overview(c) {
  const d = await api('/api/attendee/dashboard');
  c.innerHTML = `
    <div class="dash-title"><h1>Welcome, ${escapeHtml(currentUser.full_name)}</h1><a class="btn btn-primary" href="/events.html">Browse Events</a></div>
    <div class="kpis">${kpi('Tickets Purchased', d.stats.tickets_purchased)}${kpi('Upcoming Events', d.stats.upcoming_events)}${kpi('Total Spent', formatKSh(d.stats.total_spent))}</div>
    <div class="quick-links"><a class="btn btn-primary" href="/events.html">Browse Events</a><a class="btn btn-primary" href="/tickets.html">My Tickets</a><a class="btn btn-outline-dark" href="/profile.html">Profile</a><button class="btn btn-outline-dark" id="dashLogout" type="button">Logout</button></div>
    ${d.waitlist.length ? `<div class="help"><strong>Waitlist:</strong> ${d.waitlist.map((w) => `${escapeHtml(w.event_title)} (${escapeHtml(w.ticket_type_name)}) - ${w.status === 'notified' ? `<a href="/event/${escapeHtml(w.event_slug)}">tickets reserved for you until ${formatDateTime(w.expires_at)}</a>` : 'waiting'}`).join('; ')}</div>` : ''}
    <h2 style="color:var(--dark);margin-bottom:10px">Upcoming events</h2>
    <div class="grid grid-3" id="upGrid">${d.upcoming.length ? d.upcoming.slice(0, 6).map(miniTicket).join('') : emptyBox('No upcoming tickets. Find something fun!', '<a class="btn btn-primary" href="/events.html">Explore events</a>')}</div>
    <h2 style="color:var(--dark);margin:24px 0 10px" id="recTitle">Recommended for you</h2><div class="grid grid-3" id="recGrid">${skeletonCards(3)}</div>`;
  $('#dashLogout', c).addEventListener('click', logoutUser);
  api('/api/events/recommended?limit=3').then((r) => { $('#recGrid', c).innerHTML = r.events.map(eventCardHTML).join('') || emptyBox('No suggestions yet.'); }).catch(() => { $('#recGrid', c).innerHTML = ''; });
}

const miniTicket = (t) => `<article class="ticket-card"><div class="cell-event"><img src="${escapeHtml(t.image_sm || t.image || PLACEHOLDER_IMG)}" alt="${escapeHtml(t.image_alt || t.event_title)}"><div><strong>${escapeHtml(t.event_title)}</strong><small>${formatDate(t.event_date)} &middot; ${formatTime(t.event_time)}</small></div></div><p class="meta" style="margin-top:8px">${escapeHtml(t.ticket_type_name || 'General')}${t.seat_label ? ' - ' + escapeHtml(t.seat_label) : ''} &middot; <span class="ticket-code">${escapeHtml(t.ticket_code)}</span></p><a class="btn btn-primary btn-sm btn-block" href="/ticket.html?id=${t.id}">View ticket</a></article>`;

async function ticketsTab(c) {
  const d = await api('/api/attendee/dashboard');
  c.innerHTML = `<div class="dash-title"><h1>My tickets</h1></div><h2 style="color:var(--dark);margin-bottom:10px">Upcoming</h2><div class="grid grid-3">${d.upcoming.length ? d.upcoming.map(miniTicket).join('') : emptyBox('No upcoming tickets.')}</div><h2 style="color:var(--dark);margin:24px 0 10px">Past events</h2><div class="grid grid-3">${d.past.length ? d.past.map(miniTicket).join('') : emptyBox('No past events yet.')}</div>`;
}

async function favorites(c) {
  const d = await api('/api/favorites');
  c.innerHTML = `<div class="dash-title"><h1>Saved events</h1></div><div class="grid grid-3">${d.events.length ? d.events.map(eventCardHTML).join('') : emptyBox('You have not saved any events yet. Tap the ♡ on an event to save it.', '<a class="btn btn-primary" href="/events.html">Browse events</a>')}</div>`;
}

async function orders(c) {
  const d = await api('/api/orders');
  c.innerHTML = `<div class="dash-title"><h1>Order history</h1></div>${tableHTML([
    { label: 'Order', key: 'order_number' }, { label: 'Event', key: 'event_title' }, { label: 'Tickets', key: 'ticket_count' },
    { label: 'Total', html: (o) => formatKSh(o.total) }, { label: 'Status', html: (o) => statusBadge(o.status) }, { label: 'Date', html: (o) => formatDate(o.created_at) },
    { label: '', html: (o) => `<a class="btn btn-outline-dark btn-sm" href="/checkout.html?order=${o.id}">${o.status === 'pending' ? 'Complete' : 'View'}</a>` }
  ], d.orders, 'No orders yet.')}
  <div class="dash-title" style="margin-top:26px"><h1>Payment history</h1></div>${tableHTML([
    { label: 'Payment #', key: 'id' }, { label: 'Order', key: 'order_number' }, { label: 'Event', key: 'event_title' }, { label: 'Method', html: (p) => escapeHtml(p.method) },
    { label: 'Amount', html: (p) => formatKSh(p.amount) }, { label: 'Status', html: (p) => statusBadge(p.status) }, { label: 'Date', html: (p) => formatDateTime(p.created_at) }
  ], d.payments, 'No payments yet.')}`;
}

async function transfers(c) {
  const d = await api('/api/transfers/incoming');
  c.innerHTML = `<div class="dash-title"><h1>Incoming ticket transfers</h1></div>${d.transfers.length ? d.transfers.map((t) => `<div class="card" style="margin-bottom:12px"><div class="cell-event"><img src="${escapeHtml(t.image_sm || t.image || PLACEHOLDER_IMG)}" alt=""><div><strong>${escapeHtml(t.event_title)}</strong><small>${escapeHtml(t.ticket_type_name || 'Ticket')} from ${escapeHtml(t.from_name)} &middot; ${formatDate(t.event_date)}</small></div></div><div class="row-actions" style="margin-top:10px"><button class="btn btn-primary btn-sm" data-a="accept" data-id="${t.id}">Accept</button><button class="btn btn-outline-dark btn-sm" data-a="decline" data-id="${t.id}">Decline</button></div></div>`).join('') : emptyBox('No pending transfers.')}`;
  $$('[data-a]', c).forEach((b) => b.addEventListener('click', async () => {
    try { const r = await api(`/api/transfers/${b.dataset.id}/${b.dataset.a}`, { method: 'POST' }); toast(r.message); transfers(c); } catch (e) { toast(e.message, 'error'); }
  }));
}

async function notifications(c) {
  const d = await api('/api/notifications?limit=60');
  c.innerHTML = `<div class="dash-title"><h1>Notifications</h1><button class="btn btn-outline-dark btn-sm" id="markAll" type="button">Mark all as read</button></div>${d.notifications.length ? d.notifications.map((n) => `<a class="notif-item ${n.is_read ? '' : 'unread'}" style="background:var(--surface);border-radius:10px;margin-bottom:8px" href="${n.link ? '/' + escapeHtml(String(n.link).replace(/^\//, '')) : '#'}"><strong>${escapeHtml(n.title)}</strong>${escapeHtml(n.message)}<br><small>${formatDateTime(n.created_at)}</small></a>`).join('') : emptyBox('You have no notifications yet.')}`;
  $('#markAll', c).addEventListener('click', async () => { await api('/api/notifications/read-all', { method: 'PUT' }); updateBell(0); notifications(c); });
}
