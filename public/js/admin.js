// ============================================================
// admin.js - Super Administrator dashboard
// ============================================================
layoutReady.then(() => {
  const root = $('#dashRoot');
  if (!root) return;
  if (!currentUser || currentUser.role !== 'super_admin') { location.href = '/login.html?next=admin.html'; return; }
  mountDashboard(root, {
    title: 'Administration', user: currentUser,
    tabs: [
      { id: 'overview', label: 'Overview', icon: '📊', render: overview },
      { id: 'users', label: 'Users', icon: '👥', render: users },
      { id: 'events', label: 'Events', icon: '🎪', render: events },
      { id: 'sales', label: 'Ticket sales', icon: '🎟️', render: sales },
      { id: 'payments', label: 'Payments', icon: '💳', render: payments },
      { id: 'refunds', label: 'Refunds', icon: '↩', render: refunds },
      { id: 'payouts', label: 'Payouts', icon: '💰', render: payouts },
      { id: 'reports', label: 'Reports', icon: '📄', render: (c) => { c.innerHTML = '<div class="dash-title"><h1>Reports &amp; exports</h1></div><div id="repBox"></div>'; return reportPanel($('#repBox', c)); } },
      { id: 'audit', label: 'Audit logs', icon: '🕘', render: audit },
      { id: 'settings', label: 'Settings', icon: '⚙️', render: settings },
      { id: 'profile', label: 'Profile', icon: '👤', href: '/profile.html' }
    ]
  });
});

// ---------------- overview ----------------
async function overview(c) {
  c.innerHTML = `<div class="dash-title"><h1>Platform overview</h1></div><div id="rb"></div><div id="ovBody">${skeletonCards(2)}</div>`;
  const load = async (r) => {
    const body = $('#ovBody', c);
    body.innerHTML = skeletonCards(2);
    try {
      const d = await api('/api/admin/dashboard?' + qs(r));
      const k = d.kpis;
      body.innerHTML = `<div class="kpis">
        ${kpi('Total users', k.total_users)}${kpi('Attendees', k.total_attendees_users)}${kpi('Event organizers', k.total_organizers)}${kpi('Event staff', k.total_staff)}
        ${kpi('Total events', k.total_events)}${kpi('Active events', k.active_events)}${kpi('Upcoming events', k.upcoming_events)}${kpi('Completed events', k.completed_events)}${kpi('Cancelled events', k.cancelled_events)}
        ${kpi('Tickets sold', k.tickets_sold, 'this period')}${kpi('Total revenue', formatKSh(k.total_revenue), 'this period, after refunds')}${kpi('Pending payments', k.pending_payments, formatKSh(k.pending_amount))}
        ${kpi('Refunds', formatKSh(k.refunds_amount), k.refund_requests + ' request(s) waiting')}${kpi('Total check-ins', k.total_checkins, k.checkins_period + ' this period')}${kpi('New users', k.new_users, 'this period')}${kpi('New events', k.new_events, 'this period')}</div>
        <div class="charts-grid">${chartCard('cUsers', 'User growth')}${chartCard('cEvents', 'Event growth')}${chartCard('cSales', 'Ticket sales')}${chartCard('cRev', 'Revenue (KSh)')}${chartCard('cAtt', 'Attendance (sold vs checked in)')}${chartCard('cChk', 'Check-ins')}${chartCard('cCat', 'Popular event categories')}${chartCard('cLoc', 'Popular locations')}</div>`;
      const ch = d.charts;
      Charts.line($('#cUsers', c), { labels: ch.user_growth.labels, series: [{ name: 'New users', data: ch.user_growth.data }], label: 'User growth' });
      Charts.bars($('#cEvents', c), { labels: ch.event_growth.labels, series: [{ name: 'New events', data: ch.event_growth.data, color: '#D2AC67' }], label: 'Event growth' });
      Charts.line($('#cSales', c), { labels: ch.ticket_sales.labels, series: [{ name: 'Tickets', data: ch.ticket_sales.data }], label: 'Ticket sales' });
      Charts.line($('#cRev', c), { labels: ch.revenue.labels, series: [{ name: 'Revenue', data: ch.revenue.data, color: '#D2AC67' }], money: true, label: 'Revenue' });
      Charts.bars($('#cAtt', c), { labels: ch.attendance.map((a) => a.label), series: [{ name: 'Sold', data: ch.attendance.map((a) => a.sold) }, { name: 'Checked in', data: ch.attendance.map((a) => a.checked_in), color: '#D2AC67' }], label: 'Attendance' });
      Charts.line($('#cChk', c), { labels: ch.checkins.labels, series: [{ name: 'Check-ins', data: ch.checkins.data, color: '#1f5fa8' }], label: 'Check-ins' });
      Charts.donut($('#cCat', c), ch.categories, { label: 'Popular categories' });
      Charts.hbar($('#cLoc', c), ch.locations, { label: 'Popular locations' });
    } catch (err) { body.innerHTML = errorBox(err.message); }
  };
  rangeBar($('#rb', c), load);
  load({ range: 'month' });
}

// ---------------- users ----------------
const ROLES = [['super_admin', 'Super Administrator'], ['organizer', 'Event Organizer'], ['staff', 'Event Staff'], ['attendee', 'Attendee']];

async function users(c, page = 1) {
  const f = { q: c.dataset.q || '', role: c.dataset.role || '', status: c.dataset.st || '' };
  const d = await api('/api/admin/users?' + qs({ ...f, page }));
  c.innerHTML = `<div class="dash-title"><h1>Users</h1><button class="btn btn-primary" id="addUser" type="button">+ Add user</button></div>
    <div class="toolbar"><input class="grow" id="uQ" placeholder="Search name, email or phone" value="${escapeHtml(f.q)}" aria-label="Search users">
      <select id="uR" aria-label="Role"><option value="">All roles</option>${ROLES.map(([k, l]) => `<option value="${k}" ${k === f.role ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select id="uS" aria-label="Status"><option value="">Any status</option>${['active', 'inactive', 'suspended'].map((s) => `<option ${s === f.status ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    ${tableHTML([
      { label: 'ID', key: 'id' },
      { label: 'User', html: (u) => `<strong>${escapeHtml(u.full_name)}</strong>${Number(u.is_primary) ? ' <span title="Primary Super Administrator - protected">🔒</span>' : ''}<br><small>${escapeHtml(u.email)}${u.phone ? ' &middot; ' + escapeHtml(u.phone) : ''}</small>` },
      { label: 'Role', html: (u) => `<span class="pill info">${escapeHtml((ROLES.find((r) => r[0] === u.role) || [0, u.role])[1])}</span>` },
      { label: 'Status', html: (u) => statusBadge(u.status) + (Number(u.totp_enabled) ? ' <small>2FA</small>' : '') },
      { label: 'Activity', html: (u) => `${u.events_count} events, ${u.tickets_count} tickets` },
      { label: 'Registered', html: (u) => formatDate(u.created_at) },
      { label: 'Actions', html: (u) => `<div class="row-actions"><button class="btn btn-outline-dark btn-sm" data-edit="${u.id}">Edit</button>
        ${Number(u.is_primary) ? '' : (u.status === 'active' ? `<button class="btn btn-outline-dark btn-sm" data-st="inactive" data-id="${u.id}">Deactivate</button><button class="btn btn-outline-dark btn-sm" data-st="suspended" data-id="${u.id}">Suspend</button>` : `<button class="btn btn-primary btn-sm" data-st="active" data-id="${u.id}">Activate</button>`)}
        <button class="btn btn-outline-dark btn-sm" data-pw="${u.id}">Reset password</button>
        ${Number(u.is_primary) || u.id === currentUser.id ? '' : `<button class="btn btn-danger btn-sm" data-del="${u.id}">Delete</button>`}</div>` }
    ], d.users, 'No users match.')}${pagerHTML(d.page, d.pages)}`;
  $('#uQ', c).addEventListener('input', debounce((e) => { c.dataset.q = e.target.value; users(c, 1); }, 400));
  $('#uR', c).addEventListener('change', (e) => { c.dataset.role = e.target.value; users(c, 1); });
  $('#uS', c).addEventListener('change', (e) => { c.dataset.st = e.target.value; users(c, 1); });
  bindPager(c, (p) => users(c, p));
  $('#addUser', c).addEventListener('click', () => userModal(null, () => users(c, page)));
  $$('[data-edit]', c).forEach((b) => b.addEventListener('click', () => userModal(d.users.find((u) => u.id === Number(b.dataset.edit)), () => users(c, page))));
  $$('[data-st]', c).forEach((b) => b.addEventListener('click', async () => {
    const st = b.dataset.st;
    if (st !== 'active' && !(await confirmDialog({ title: `${st === 'suspended' ? 'Suspend' : 'Deactivate'} this user?`, message: 'They will be logged out and cannot sign in until reactivated.', confirmLabel: st === 'suspended' ? 'Suspend' : 'Deactivate', danger: true }))) return;
    try { const r = await api(`/api/admin/users/${b.dataset.id}/status`, { method: 'PUT', body: { status: st } }); toast(r.message); users(c, page); } catch (e) { toast(e.message, 'error'); }
  }));
  $$('[data-pw]', c).forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: 'Reset password?', message: 'A temporary password will be generated. The user must change it at next login.', confirmLabel: 'Reset' }))) return;
    try { const r = await api(`/api/admin/users/${b.dataset.pw}/reset-password`, { method: 'POST', body: {} }); openModal({ title: 'Temporary password', body: `<p>${escapeHtml(r.message)}</p><p class="secret">${escapeHtml(r.temp_password)}</p>`, actions: [{ label: 'Done', cls: 'btn-primary', onClick: (m) => m.close() }] }); } catch (e) { toast(e.message, 'error'); }
  }));
  $$('[data-del]', c).forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: 'Delete this user?', message: 'This cannot be undone. Users with orders, tickets or events cannot be deleted - deactivate them instead.', confirmLabel: 'Delete', danger: true }))) return;
    try { const r = await api(`/api/admin/users/${b.dataset.del}`, { method: 'DELETE' }); toast(r.message); users(c, page); } catch (e) { toast(e.message, 'error'); }
  }));
}

function userModal(u, done) {
  const m = openModal({
    title: u ? `Edit ${u.full_name}` : 'Add user',
    body: `<div id="umMsg" class="alert" hidden></div>
      <div class="form-group"><label for="umName">Full name</label><input id="umName" value="${escapeHtml(u ? u.full_name : '')}"></div>
      <div class="form-group"><label for="umEmail">Email</label><input id="umEmail" type="email" value="${escapeHtml(u ? u.email : '')}"></div>
      <div class="form-row"><div class="form-group"><label for="umPhone">Phone</label><input id="umPhone" value="${escapeHtml(u && u.phone ? u.phone : '')}"></div>
      <div class="form-group"><label for="umRole">Role</label><select id="umRole" ${u && Number(u.is_primary) ? 'disabled' : ''}>${ROLES.map(([k, l]) => `<option value="${k}" ${u && u.role === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
      <div class="form-group"><label for="umOrg">Organization (organizers)</label><input id="umOrg" value="${escapeHtml(u && u.organization ? u.organization : '')}"></div>
      ${u ? '' : '<p class="hint">A temporary password is generated and shown once.</p>'}`,
    actions: [{ label: 'Cancel', onClick: (mm) => mm.close() }, { label: u ? 'Save' : 'Create user', cls: 'btn-primary', onClick: async (mm, btn) => {
      const body = { full_name: $('#umName', mm.el).value.trim(), email: $('#umEmail', mm.el).value.trim(), phone: $('#umPhone', mm.el).value.trim(), role: $('#umRole', mm.el).value, organization: $('#umOrg', mm.el).value.trim() };
      if (!NAME_PATTERN.test(body.full_name)) return showAlert($('#umMsg', mm.el), 'error', NAME_ERROR);
      setBusy(btn, true, 'Saving...');
      try {
        const r = u ? await api(`/api/admin/users/${u.id}`, { method: 'PUT', body }) : await api('/api/admin/users', { method: 'POST', body });
        mm.close(); toast(r.message);
        if (r.temp_password) openModal({ title: 'Temporary password', body: `<p>${escapeHtml(body.email)}</p><p class="secret">${escapeHtml(r.temp_password)}</p><p class="hint">Shown only once. The user must change it at first login.</p>`, actions: [{ label: 'Done', cls: 'btn-primary', onClick: (x) => x.close() }] });
        done();
      } catch (e) { showAlert($('#umMsg', mm.el), 'error', e.message); setBusy(btn, false); }
    } }]
  });
  restrictNameInput($('#umName', m.el));
}

// ---------------- events ----------------
async function events(c, page = 1) {
  const f = { q: c.dataset.q || '', status: c.dataset.st || '' };
  const d = await api('/api/admin/events?' + qs({ ...f, page }));
  c.innerHTML = `<div class="dash-title"><h1>All events</h1></div>
    <div class="toolbar"><input class="grow" id="eQ" placeholder="Search event or organizer" value="${escapeHtml(f.q)}" aria-label="Search events">
      <select id="eS" aria-label="Status"><option value="">All statuses</option>${['pending', 'draft', 'published', 'rejected', 'suspended', 'cancelled', 'completed'].map((s) => `<option ${s === f.status ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    ${tableHTML([
      { label: 'Event', html: (e) => `<div class="cell-event"><img src="${escapeHtml(e.card_image || PLACEHOLDER_IMG)}" alt="${escapeHtml(e.image_alt || '')}"><div><strong>${escapeHtml(e.title)}</strong><small>${escapeHtml(e.category || '')}</small></div></div>` },
      { label: 'Organizer', html: (e) => escapeHtml(e.organizer_name || '-') },
      { label: 'Date', html: (e) => (e.event_date ? formatDate(e.event_date) : '-') },
      { label: 'Venue', html: (e) => escapeHtml(e.location || '-') },
      { label: 'Sales', html: (e) => `${e.sold} / ${e.total_tickets}` },
      { label: 'Revenue', html: (e) => formatKSh(e.revenue) },
      { label: 'Attendance', html: (e) => `${e.checked_in} / ${e.sold}` },
      { label: 'Status', html: (e) => statusBadge(e.status) },
      { label: 'Actions', html: (e) => `<div class="row-actions">
        <a class="btn btn-outline-dark btn-sm" href="/organizer-event.html?id=${e.id}">Edit</a><a class="btn btn-outline-dark btn-sm" href="/event/${escapeHtml(e.slug)}" target="_blank" rel="noopener">View</a>
        ${e.status === 'pending' ? `<button class="btn btn-primary btn-sm" data-m="approve" data-id="${e.id}">Approve</button><button class="btn btn-danger btn-sm" data-m="reject" data-id="${e.id}">Reject</button>` : ''}
        ${['draft', 'rejected', 'suspended'].includes(e.status) ? `<button class="btn btn-primary btn-sm" data-m="publish" data-id="${e.id}">${e.status === 'suspended' ? 'Reinstate' : 'Publish'}</button>` : ''}
        ${e.status === 'published' ? `<button class="btn btn-outline-dark btn-sm" data-m="unpublish" data-id="${e.id}">Unpublish</button><button class="btn btn-outline-dark btn-sm" data-m="suspend" data-id="${e.id}">Suspend</button>` : ''}
        ${!['cancelled', 'completed'].includes(e.status) && e.status !== 'draft' ? `<button class="btn btn-danger btn-sm" data-m="cancel" data-id="${e.id}">Cancel</button>` : ''}
        <button class="btn btn-danger btn-sm" data-m="delete" data-id="${e.id}">Delete</button></div>` }
    ], d.events, 'No events match.')}${pagerHTML(d.page, d.pages)}`;
  $('#eQ', c).addEventListener('input', debounce((e) => { c.dataset.q = e.target.value; events(c, 1); }, 400));
  $('#eS', c).addEventListener('change', (e) => { c.dataset.st = e.target.value; events(c, 1); });
  bindPager(c, (p) => events(c, p));
  $$('[data-m]', c).forEach((b) => b.addEventListener('click', async () => {
    const act = b.dataset.m, id = b.dataset.id;
    try {
      let r;
      if (['reject', 'suspend', 'cancel'].includes(act)) {
        const reason = await promptDialog({ title: `${act[0].toUpperCase() + act.slice(1)} event`, label: act === 'cancel' ? 'Reason (sent to ticket holders; all tickets are refunded)' : 'Reason (the organizer will see this)', confirmLabel: act[0].toUpperCase() + act.slice(1), danger: true });
        if (!reason) return;
        r = await api(`/api/admin/events/${id}/${act}`, { method: 'POST', body: { reason } });
      } else if (act === 'delete') {
        if (!(await confirmDialog({ title: 'Delete this event?', message: 'Events with orders cannot be deleted - cancel them instead. Images are removed too.', confirmLabel: 'Delete', danger: true }))) return;
        r = await api(`/api/admin/events/${id}`, { method: 'DELETE' });
      } else r = await api(`/api/admin/events/${id}/${act}`, { method: 'POST', body: {} });
      toast(r.message); events(c, page);
    } catch (e) { toast(e.message, 'error'); }
  }));
}

// ---------------- ticket sales ----------------
async function sales(c, page = 1) {
  const q = c.dataset.q || '';
  const d = await api('/api/admin/tickets?' + qs({ q, page }));
  c.innerHTML = `<div class="dash-title"><h1>Ticket sales</h1></div><div class="toolbar"><input class="grow" id="sQ" placeholder="Search attendee, email or ticket ID" value="${escapeHtml(q)}" aria-label="Search tickets"><a class="btn btn-outline-dark btn-sm" href="/api/reports/sales?format=xlsx">⬇ Excel</a></div>
    ${tableHTML([{ label: 'Ticket ID', html: (t) => `<span class="ticket-code">${escapeHtml(t.ticket_code)}</span>` }, { label: 'Customer', html: (t) => escapeHtml(t.attendee_name || '') }, { label: 'Event', key: 'event_title' }, { label: 'Type', html: (t) => escapeHtml(t.ticket_type_name || 'General') }, { label: 'Qty', key: 'quantity' }, { label: 'Amount', html: (t) => formatKSh(t.total_price) }, { label: 'Purchased', html: (t) => formatDateTime(t.purchase_date) }, { label: 'Status', html: (t) => statusBadge(t.status) }], d.tickets, 'No tickets yet.')}${pagerHTML(d.page, d.pages)}`;
  $('#sQ', c).addEventListener('input', debounce((e) => { c.dataset.q = e.target.value; sales(c, 1); }, 400));
  bindPager(c, (p) => sales(c, p));
}

async function payments(c, page = 1) {
  const f = { status: c.dataset.st || '', method: c.dataset.me || '' };
  const d = await api('/api/admin/payments?' + qs({ ...f, page }));
  c.innerHTML = `<div class="dash-title"><h1>Payments</h1></div><div class="toolbar"><select id="pS" aria-label="Status"><option value="">Any status</option>${['pending', 'successful', 'failed', 'cancelled', 'refunded'].map((s) => `<option ${s === f.status ? 'selected' : ''}>${s}</option>`).join('')}</select><select id="pM" aria-label="Method"><option value="">Any method</option>${['mpesa', 'card', 'bank', 'free', 'legacy'].map((s) => `<option ${s === f.method ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    ${tableHTML([{ label: '#', key: 'id' }, { label: 'Order', key: 'order_number' }, { label: 'Event', key: 'event_title' }, { label: 'Customer', key: 'buyer_name' }, { label: 'Method', key: 'method' }, { label: 'Amount', html: (p) => formatKSh(p.amount) }, { label: 'Status', html: (p) => statusBadge(p.status) + (p.status === 'successful' && p.order_status === 'cancelled' ? ' <span class="pill bad">needs refund</span>' : '') }, { label: 'Reference', html: (p) => escapeHtml(p.provider_ref || '-') }, { label: 'Date', html: (p) => formatDateTime(p.created_at) }], d.payments, 'No payments yet.')}${pagerHTML(d.page, d.pages)}`;
  $('#pS', c).addEventListener('change', (e) => { c.dataset.st = e.target.value; payments(c, 1); });
  $('#pM', c).addEventListener('change', (e) => { c.dataset.me = e.target.value; payments(c, 1); });
  bindPager(c, (p) => payments(c, p));
}

async function refunds(c) {
  const d = await api('/api/admin/refunds');
  c.innerHTML = `<div class="dash-title"><h1>Refunds</h1></div><p class="hint" style="margin-bottom:10px">Organizers review refunds for their own events. You can oversee and process any request.</p>${tableHTML([
    { label: 'Event', key: 'event_title' }, { label: 'Customer', key: 'customer_name' }, { label: 'Ticket', html: (r) => `<span class="ticket-code">${escapeHtml(r.ticket_code)}</span>` }, { label: 'Amount', html: (r) => formatKSh(r.amount) },
    { label: 'Reason', html: (r) => escapeHtml(r.reason || '') }, { label: 'Status', html: (r) => statusBadge(r.status) },
    { label: '', html: (r) => r.status === 'requested' ? `<div class="row-actions"><button class="btn btn-primary btn-sm" data-ok="${r.id}">Approve</button><button class="btn btn-danger btn-sm" data-no="${r.id}">Reject</button></div>` : '' }], d.refunds, 'No refunds.')}`;
  $$('[data-ok]', c).forEach((b) => b.addEventListener('click', async () => { if (!(await confirmDialog({ title: 'Approve refund?', message: 'The ticket becomes invalid and returns to inventory. Remember to send the money back through the original payment method.', confirmLabel: 'Approve' }))) return; try { const r = await api(`/api/admin/refunds/${b.dataset.ok}/review`, { method: 'POST', body: { action: 'approve' } }); toast(r.message); refunds(c); } catch (e) { toast(e.message, 'error'); } }));
  $$('[data-no]', c).forEach((b) => b.addEventListener('click', async () => { const note = await promptDialog({ title: 'Reject refund', label: 'Reason', confirmLabel: 'Reject', danger: true }); if (!note) return; try { const r = await api(`/api/admin/refunds/${b.dataset.no}/review`, { method: 'POST', body: { action: 'reject', note } }); toast(r.message); refunds(c); } catch (e) { toast(e.message, 'error'); } }));
}

async function payouts(c) {
  const d = await api('/api/admin/payouts');
  c.innerHTML = `<div class="dash-title"><h1>Organizer payouts</h1></div>${tableHTML([
    { label: 'Organizer', html: (p) => `<strong>${escapeHtml(p.organizer_name)}</strong><br><small>${escapeHtml(p.organizer_email)}</small>` }, { label: 'Amount', html: (p) => formatKSh(p.amount) }, { label: 'Note', html: (p) => escapeHtml(p.note || '') },
    { label: 'Requested', html: (p) => formatDateTime(p.requested_at) }, { label: 'Status', html: (p) => statusBadge(p.status) }, { label: 'Reference', html: (p) => escapeHtml(p.reference || '-') },
    { label: '', html: (p) => p.status === 'requested' ? `<div class="row-actions"><button class="btn btn-primary btn-sm" data-paid="${p.id}">Mark paid</button><button class="btn btn-danger btn-sm" data-rej="${p.id}">Reject</button></div>` : '' }], d.payouts, 'No payout requests.')}`;
  $$('[data-paid]', c).forEach((b) => b.addEventListener('click', async () => { const ref = await promptDialog({ title: 'Mark payout as paid', label: 'Payment reference (e.g. M-Pesa code)', confirmLabel: 'Mark paid', multiline: false }); if (!ref) return; try { const r = await api(`/api/admin/payouts/${b.dataset.paid}`, { method: 'PUT', body: { status: 'paid', reference: ref } }); toast(r.message); payouts(c); } catch (e) { toast(e.message, 'error'); } }));
  $$('[data-rej]', c).forEach((b) => b.addEventListener('click', async () => { if (!(await confirmDialog({ title: 'Reject payout?', message: 'The organizer will be notified.', confirmLabel: 'Reject', danger: true }))) return; try { const r = await api(`/api/admin/payouts/${b.dataset.rej}`, { method: 'PUT', body: { status: 'rejected' } }); toast(r.message); payouts(c); } catch (e) { toast(e.message, 'error'); } }));
}

async function audit(c, page = 1) {
  const q = c.dataset.q || '';
  const d = await api('/api/admin/audit?' + qs({ q, page }));
  c.innerHTML = `<div class="dash-title"><h1>Audit logs</h1></div><div class="toolbar"><input class="grow" id="lQ" placeholder="Search action or person" value="${escapeHtml(q)}" aria-label="Search audit logs"></div>
    ${tableHTML([{ label: 'When', html: (l) => formatDateTime(l.created_at) }, { label: 'Who', html: (l) => escapeHtml(l.actor || 'system') }, { label: 'Action', html: (l) => `<code>${escapeHtml(l.action)}</code>` }, { label: 'Target', html: (l) => escapeHtml(l.entity_type ? `${l.entity_type} #${l.entity_id ?? ''}` : '-') }, { label: 'Details', html: (l) => `<small>${escapeHtml(String(l.details || '').slice(0, 120))}</small>` }, { label: 'IP', html: (l) => escapeHtml(l.ip || '') }], d.logs, 'Nothing logged yet.')}${pagerHTML(d.page, d.pages)}`;
  $('#lQ', c).addEventListener('input', debounce((e) => { c.dataset.q = e.target.value; audit(c, 1); }, 400));
  bindPager(c, (p) => audit(c, p));
}

async function settings(c) {
  const { settings: s } = await api('/api/admin/settings');
  const v = (k) => escapeHtml(s[k] || '');
  c.innerHTML = `<div class="dash-title"><h1>System settings</h1><a class="btn btn-outline-dark btn-sm" href="/index.html#contact" target="_blank" rel="noopener">View Contact Us section ↗</a></div>
    <form id="seForm" novalidate>
      <div id="seMsg" class="alert" hidden></div>
      <div class="card" style="margin-bottom:18px"><h2>📞 Company contact details</h2>
        <p class="hint" style="margin-bottom:12px">These details are shown to everyone in the <strong>Contact Us</strong> section of the home page and in the website footer. Leave a field empty to hide it.</p>
        <div class="form-group"><label for="seAddr">Address</label><input id="seAddr" maxlength="200" value="${v('company_address')}" placeholder="Kenyatta Avenue, Nairobi, Kenya"></div>
        <div class="form-row"><div class="form-group"><label for="seMail">Contact email *</label><input id="seMail" type="email" value="${v('support_email')}" placeholder="support@speedtix.co.ke"></div>
          <div class="form-group"><label for="sePhone">Phone number</label><input id="sePhone" value="${v('company_phone')}" placeholder="+254 700 000 000"></div></div>
        <div class="form-row"><div class="form-group"><label for="seWa">WhatsApp number</label><input id="seWa" value="${v('whatsapp_number')}" placeholder="+254 700 000 000"></div>
          <div class="form-group"><label for="seHours">Opening hours</label><input id="seHours" maxlength="100" value="${v('business_hours')}" placeholder="Mon - Fri, 8:00 AM - 5:00 PM"></div></div>
        <div class="form-row-3"><div class="form-group"><label for="seFb">Facebook link</label><input id="seFb" type="url" value="${v('facebook_url')}" placeholder="https://facebook.com/..."></div>
          <div class="form-group"><label for="seX">X (Twitter) link</label><input id="seX" type="url" value="${v('x_url')}" placeholder="https://x.com/..."></div>
          <div class="form-group"><label for="seIg">Instagram link</label><input id="seIg" type="url" value="${v('instagram_url')}" placeholder="https://instagram.com/..."></div></div>
        <h3 style="color:var(--dark);margin:6px 0 10px">Preview (what visitors will see)</h3>
        <div class="contact-cards" id="sePreview" style="background:var(--gray);padding:14px;border-radius:var(--radius)"></div>
      </div>
      <div class="card" style="margin-bottom:18px;max-width:760px"><h2>⚙️ Platform settings</h2>
        <div class="form-group"><label for="seName">Site name (shown in the footer)</label><input id="seName" value="${v('site_name')}"></div>
        <div class="form-row"><div class="form-group"><label for="seFee">Platform fee (%)</label><input id="seFee" type="number" min="0" max="50" step="0.1" value="${v('platform_fee_percent')}"></div>
          <div class="form-group"><label for="seHold">Checkout hold (minutes)</label><input id="seHold" type="number" min="5" max="60" value="${v('order_hold_minutes')}"></div></div>
        <div class="form-group"><label for="seWait">Waitlist purchase window (minutes)</label><input id="seWait" type="number" min="5" max="240" value="${v('waitlist_window_minutes')}"></div>
        <label class="check"><input type="checkbox" id="seAppr" ${s.require_event_approval === '1' ? 'checked' : ''}> New organizer events need Super Admin approval before going live</label></div>
      <button class="btn btn-primary" type="submit" id="seSave">Save settings</button>
    </form>`;

  const current = () => ({
    company_address: $('#seAddr', c).value.trim(), support_email: $('#seMail', c).value.trim(), company_phone: $('#sePhone', c).value.trim(),
    whatsapp_number: $('#seWa', c).value.trim(), business_hours: $('#seHours', c).value.trim(),
    facebook_url: $('#seFb', c).value.trim(), x_url: $('#seX', c).value.trim(), instagram_url: $('#seIg', c).value.trim()
  });
  const preview = () => { $('#sePreview', c).innerHTML = contactCardsHTML({ ...siteInfo, ...current() }); };
  ['seAddr', 'seMail', 'sePhone', 'seWa', 'seHours', 'seFb', 'seX', 'seIg'].forEach((id) => $('#' + id, c).addEventListener('input', preview));
  preview();

  $('#seForm', c).addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#seMsg', c); hideAlert(msg);
    const body = { ...current(), site_name: $('#seName', c).value.trim(), platform_fee_percent: $('#seFee', c).value, order_hold_minutes: $('#seHold', c).value, waitlist_window_minutes: $('#seWait', c).value, require_event_approval: $('#seAppr', c).checked };
    if (!EMAIL_PATTERN.test(body.support_email)) return showAlert(msg, 'error', 'Enter a valid contact email address.');
    if (body.company_phone && !/^\+?[0-9 ()-]{9,16}$/.test(body.company_phone)) return showAlert(msg, 'error', 'Phone number is not valid.');
    if (body.whatsapp_number && !/^\+?[0-9 ()-]{9,16}$/.test(body.whatsapp_number)) return showAlert(msg, 'error', 'WhatsApp number is not valid.');
    for (const [k, label] of [['facebook_url', 'Facebook'], ['x_url', 'X (Twitter)'], ['instagram_url', 'Instagram']]) {
      if (body[k] && !/^https?:\/\/\S+\.\S+$/i.test(body[k])) return showAlert(msg, 'error', `${label} link must start with https://`);
    }
    setBusy($('#seSave', c), true, 'Saving...');
    try {
      const r = await api('/api/admin/settings', { method: 'PUT', body });
      showAlert(msg, 'success', r.message);
      toast('Settings saved. Contact Us now shows your new details.');
      // update this page's footer straight away
      siteInfo = { ...siteInfo, ...r.settings };
      renderFooter();
      preview();
    } catch (err) { showAlert(msg, 'error', err.message); msg.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    setBusy($('#seSave', c), false);
  });
}
