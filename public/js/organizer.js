// ============================================================
// organizer.js - Event Organizer dashboard (own events only)
// ============================================================
layoutReady.then(() => {
  const root = $('#dashRoot');
  if (!root) return;
  if (!currentUser || !['organizer', 'super_admin'].includes(currentUser.role)) { location.href = '/login.html?next=organizer.html'; return; }
  if (currentUser.role === 'super_admin') { location.href = '/admin.html'; return; }
  mountDashboard(root, {
    title: 'Organizer', user: currentUser,
    tabs: [
      { id: 'overview', label: 'Overview', icon: '📊', render: overview },
      { id: 'events', label: 'My Events', icon: '🎪', render: eventsTab },
      { id: 'attendees', label: 'Attendees', icon: '👥', render: attendees },
      { id: 'orders', label: 'Orders & Payments', icon: '🧾', render: ordersTab },
      { id: 'staff', label: 'Staff & Gates', icon: '🛂', render: staffTab },
      { id: 'refunds', label: 'Refunds', icon: '↩', render: refundsTab },
      { id: 'marketing', label: 'Marketing & Insights', icon: '📣', render: marketing },
      { id: 'payouts', label: 'Payouts', icon: '💰', render: payouts },
      { id: 'reports', label: 'Reports', icon: '📄', render: (c) => { c.innerHTML = '<div class="dash-title"><h1>Reports &amp; exports</h1></div><div id="repBox"></div>'; return reportPanel($('#repBox', c)); } },
      { id: 'activity', label: 'Activity log', icon: '🕘', render: activity },
      { id: 'profile', label: 'Profile', icon: '👤', href: '/profile.html' }
    ]
  });
});

// ---------------- overview ----------------
async function overview(c) {
  c.innerHTML = `<div class="dash-title"><h1>Welcome, ${escapeHtml(currentUser.full_name)}</h1><a class="btn btn-primary" href="/organizer-event.html">+ Create event</a></div><div id="rb"></div><div id="ovBody">${skeletonCards(2)}</div>`;
  const load = async (r) => {
    const body = $('#ovBody', c);
    body.innerHTML = skeletonCards(2);
    try {
      const d = await api('/api/organizer/dashboard?' + qs(r));
      const k = d.kpis;
      body.innerHTML = `<div class="kpis">
        ${kpi('Total events', k.total_events)}${kpi('Upcoming events', k.upcoming_events)}${kpi('Completed events', k.completed_events)}${kpi('Draft events', k.draft_events)}
        ${kpi('Tickets sold', k.tickets_sold, 'this period')}${kpi('Tickets remaining', k.tickets_remaining)}${kpi('Total revenue', formatKSh(k.total_revenue), 'this period, after refunds')}${kpi('Total attendees', k.total_attendees)}
        ${kpi('Checked-in attendees', k.checked_in_attendees)}${kpi('Pending payments', k.pending_payments, formatKSh(k.pending_amount))}${kpi('Refund requests', k.refund_requests)}</div>
        <div class="charts-grid">${chartCard('cSales', 'Ticket sales')}${chartCard('cRev', 'Revenue (KSh)')}${chartCard('cAtt', 'Attendance (sold vs checked in)')}${chartCard('cChk', 'Check-ins')}${chartCard('cTypes', 'Ticket types')}${chartCard('cPay', 'Payment methods')}</div>`;
      const ch = d.charts;
      Charts.line($('#cSales', c), { labels: ch.ticket_sales.labels, series: [{ name: 'Tickets', data: ch.ticket_sales.data }], label: 'Ticket sales' });
      Charts.line($('#cRev', c), { labels: ch.revenue.labels, series: [{ name: 'Revenue', data: ch.revenue.data, color: '#D2AC67' }], money: true, label: 'Revenue' });
      Charts.bars($('#cAtt', c), { labels: ch.attendance.map((a) => a.label), series: [{ name: 'Sold', data: ch.attendance.map((a) => a.sold) }, { name: 'Checked in', data: ch.attendance.map((a) => a.checked_in), color: '#D2AC67' }], label: 'Attendance' });
      Charts.line($('#cChk', c), { labels: ch.checkins.labels, series: [{ name: 'Check-ins', data: ch.checkins.data, color: '#1f5fa8' }], label: 'Check-ins' });
      Charts.donut($('#cTypes', c), ch.ticket_types, { label: 'Ticket types' });
      Charts.donut($('#cPay', c), ch.payment_methods.map((p) => ({ label: p.label, value: p.value })), { label: 'Payment methods' });
    } catch (err) { body.innerHTML = errorBox(err.message); }
  };
  rangeBar($('#rb', c), load);
  load({ range: 'month' });
}

// ---------------- events ----------------
async function eventsTab(c, page = 1) {
  const status = c.dataset.status || '', q = c.dataset.q || '';
  const d = await api('/api/organizer/events?' + qs({ status, q, page }));
  c.innerHTML = `<div class="dash-title"><h1>My events</h1><a class="btn btn-primary" href="/organizer-event.html">+ Create event</a></div>
    <div class="toolbar"><input class="grow" id="evQ" placeholder="Search events" value="${escapeHtml(q)}" aria-label="Search events"><select id="evS" aria-label="Filter by status"><option value="">All statuses</option>${['draft', 'pending', 'published', 'rejected', 'suspended', 'cancelled', 'completed'].map((s) => `<option ${s === status ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    <div id="evTable">${tableHTML([
      { label: 'Event', html: (e) => `<div class="cell-event"><img src="${escapeHtml(e.card_image || PLACEHOLDER_IMG)}" alt="${escapeHtml(e.image_alt || '')}"><div><strong>${escapeHtml(e.title)}</strong><small>${escapeHtml(e.category || '')}</small></div></div>` },
      { label: 'Date', html: (e) => e.event_date ? formatDate(e.event_date) : '<small>not set</small>' },
      { label: 'Status', html: (e) => statusBadge(e.status) + (e.status === 'rejected' && e.rejected_reason ? `<br><small>${escapeHtml(e.rejected_reason)}</small>` : '') },
      { label: 'Sold', html: (e) => `${e.sold} / ${e.total_tickets}` },
      { label: 'Checked in', key: 'checked_in' },
      { label: 'Revenue', html: (e) => formatKSh(e.revenue) },
      { label: 'Actions', html: (e) => `<div class="row-actions">
        <a class="btn btn-outline-dark btn-sm" href="/organizer-event.html?id=${e.id}">Edit</a>
        <a class="btn btn-outline-dark btn-sm" href="/event/${escapeHtml(e.slug)}" target="_blank" rel="noopener">View</a>
        ${['draft', 'rejected'].includes(e.status) ? `<button class="btn btn-primary btn-sm" data-act="submit" data-id="${e.id}">Publish</button>` : ''}
        ${['published', 'pending'].includes(e.status) && e.sold === 0 ? `<button class="btn btn-outline-dark btn-sm" data-act="unpublish" data-id="${e.id}">Unpublish</button>` : ''}
        ${!['cancelled', 'completed'].includes(e.status) && e.status !== 'draft' ? `<button class="btn btn-danger btn-sm" data-act="cancel" data-id="${e.id}">Cancel</button>` : ''}
        ${e.sold === 0 || ['draft', 'rejected'].includes(e.status) ? `<button class="btn btn-danger btn-sm" data-act="delete" data-id="${e.id}">Delete</button>` : ''}</div>` }
    ], d.events, 'You have not created any events yet.')}</div>${pagerHTML(d.page, d.pages)}`;
  const reload = () => eventsTab(c, page);
  $('#evQ', c).addEventListener('input', debounce((e) => { c.dataset.q = e.target.value; eventsTab(c, 1); }, 400));
  $('#evS', c).addEventListener('change', (e) => { c.dataset.status = e.target.value; eventsTab(c, 1); });
  bindPager(c, (p) => eventsTab(c, p));
  $$('[data-act]', c).forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.id, act = b.dataset.act;
    try {
      if (act === 'submit') { const r = await api(`/api/organizer/events/${id}/submit`, { method: 'POST' }); toast(r.message); }
      else if (act === 'unpublish') { if (!(await confirmDialog({ title: 'Unpublish this event?', message: 'It will go back to draft and disappear from the public pages.', confirmLabel: 'Unpublish' }))) return; const r = await api(`/api/organizer/events/${id}/unpublish`, { method: 'POST' }); toast(r.message); }
      else if (act === 'cancel') { const reason = await promptDialog({ title: 'Cancel this event', label: 'Reason (sent to ticket holders). All tickets will be refunded.', confirmLabel: 'Cancel event', danger: true }); if (!reason) return; const r = await api(`/api/organizer/events/${id}/cancel`, { method: 'POST', body: { reason } }); toast(r.message); }
      else if (act === 'delete') { if (!(await confirmDialog({ title: 'Delete this event?', message: 'This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return; const r = await api(`/api/organizer/events/${id}`, { method: 'DELETE' }); toast(r.message); }
      reload();
    } catch (err) { toast(err.message, 'error'); }
  }));
}

// ---------------- attendees ----------------
async function attendees(c, page = 1) {
  const f = { event_id: c.dataset.ev || '', q: c.dataset.q || '', status: c.dataset.st || '' };
  const [d, evs] = await Promise.all([api('/api/organizer/attendees?' + qs({ ...f, page })), api('/api/organizer/events?limit=100')]);
  c.innerHTML = `<div class="dash-title"><h1>Attendees</h1></div>
    <div class="toolbar"><select id="aEv" aria-label="Event"><option value="">All events</option>${evs.events.map((e) => `<option value="${e.id}" ${String(e.id) === f.event_id ? 'selected' : ''}>${escapeHtml(e.title)}</option>`).join('')}</select>
      <input class="grow" id="aQ" placeholder="Search by name, email or ticket ID" value="${escapeHtml(f.q)}" aria-label="Search attendees">
      <select id="aSt" aria-label="Status"><option value="">Any status</option>${['valid', 'used', 'refunded'].map((s) => `<option ${s === f.status ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <a class="btn btn-outline-dark btn-sm" href="/api/reports/attendees?format=xlsx">⬇ Excel</a></div>
    ${tableHTML([{ label: 'Attendee', html: (t) => `<strong>${escapeHtml(t.attendee_name || '')}</strong><br><small>${escapeHtml(t.attendee_email || '')}</small>` }, { label: 'Event', key: 'event_title' }, { label: 'Ticket', html: (t) => `${escapeHtml(t.ticket_type_name || 'General')}${t.seat_label ? '<br><small>' + escapeHtml(t.seat_label) + '</small>' : ''}` }, { label: 'Ticket ID', html: (t) => `<span class="ticket-code">${escapeHtml(t.ticket_code)}</span>` }, { label: 'Status', html: (t) => statusBadge(t.status) }, { label: 'Checked in', html: (t) => t.checked_in_at ? formatDateTime(t.checked_in_at) : '-' }], d.tickets, 'No attendees match.')}${pagerHTML(d.page, d.pages)}`;
  $('#aEv', c).addEventListener('change', (e) => { c.dataset.ev = e.target.value; attendees(c, 1); });
  $('#aSt', c).addEventListener('change', (e) => { c.dataset.st = e.target.value; attendees(c, 1); });
  $('#aQ', c).addEventListener('input', debounce((e) => { c.dataset.q = e.target.value; attendees(c, 1); }, 400));
  bindPager(c, (p) => attendees(c, p));
}

// ---------------- orders & payments ----------------
async function ordersTab(c, page = 1) {
  const d = await api('/api/organizer/orders?page=' + page);
  c.innerHTML = `<div class="dash-title"><h1>Orders &amp; payments</h1></div>${tableHTML([
    { label: 'Order', key: 'order_number' }, { label: 'Event', key: 'event_title' }, { label: 'Buyer', html: (o) => `${escapeHtml(o.buyer_name || '')}<br><small>${escapeHtml(o.buyer_email || '')}</small>` },
    { label: 'Total', html: (o) => formatKSh(o.total) }, { label: 'Method', html: (o) => escapeHtml(o.method || '-') }, { label: 'Payment', html: (o) => o.payment_status ? statusBadge(o.payment_status) : '-' }, { label: 'Order status', html: (o) => statusBadge(o.status) }, { label: 'Date', html: (o) => formatDateTime(o.created_at) },
    { label: '', html: (o) => o.method === 'bank' && o.payment_status === 'pending' ? `<button class="btn btn-primary btn-sm" data-bank="${o.payment_id}">Confirm transfer</button>` : '' }
  ], d.orders, 'No orders yet.')}${pagerHTML(d.page, d.pages)}`;
  bindPager(c, (p) => ordersTab(c, p));
  $$('[data-bank]', c).forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: 'Confirm bank transfer', message: 'Only confirm once the money is in your bank account. Tickets are issued immediately.', confirmLabel: 'Confirm payment' }))) return;
    try { const r = await api(`/api/organizer/payments/${b.dataset.bank}/confirm`, { method: 'POST', body: {} }); toast(r.message); ordersTab(c, page); } catch (e) { toast(e.message, 'error'); }
  }));
}

// ---------------- staff + gates ----------------
async function staffTab(c) {
  const evs = (await api('/api/organizer/events?limit=100')).events.filter((e) => !['cancelled'].includes(e.status));
  c.innerHTML = `<div class="dash-title"><h1>Event staff &amp; gates</h1></div>
    <div class="toolbar"><label for="stEv" class="sr-only">Event</label><select id="stEv" class="grow">${evs.length ? evs.map((e) => `<option value="${e.id}">${escapeHtml(e.title)}</option>`).join('') : '<option value="">No events yet</option>'}</select></div><div id="stBody"></div>`;
  const sel = $('#stEv', c);
  const draw = async () => {
    const body = $('#stBody', c);
    if (!sel.value) { body.innerHTML = emptyBox('Create an event first.'); return; }
    body.innerHTML = LOADING_HTML;
    const id = sel.value;
    const d = await api(`/api/organizer/events/${id}/staff`);
    body.innerHTML = `
      <div class="card" style="margin-bottom:16px"><h2>Gates</h2><div class="row-actions" id="gateChips">${d.gates.map((g) => `<span class="pill info">${escapeHtml(g.name)} <button type="button" data-delg="${g.id}" aria-label="Remove ${escapeHtml(g.name)}" style="background:none;border:0;cursor:pointer">&times;</button></span>`).join('') || '<small>No gates yet.</small>'}</div>
        <div class="inline-form" style="margin-top:10px"><div><label for="gName">New gate</label><input id="gName" placeholder="e.g. Gate D" maxlength="60"></div><button class="btn btn-outline-dark" id="gAdd" type="button">Add gate</button><button class="btn btn-outline-dark" id="gDef" type="button">Add Gate A, B, C, VIP &amp; Staff gates</button></div></div>
      <div class="card" style="margin-bottom:16px"><h2>Add staff</h2><form id="stForm" class="inline-form"><div><label for="sEmail">Staff email</label><input id="sEmail" type="email" required></div><div><label for="sName">Full name (new staff)</label><input id="sName"></div><div><label for="sPhone">Phone (optional)</label><input id="sPhone"></div>
        <div><label for="sGate">Gate</label><select id="sGate"><option value="">No gate</option>${d.gates.map((g) => `<option value="${g.id}">${escapeHtml(g.name)}</option>`).join('')}</select></div>
        ${d.sessions.length ? `<div style="flex-basis:100%"><label for="sSess">Sessions (hold Ctrl/Cmd to pick several)</label><select id="sSess" multiple size="3">${d.sessions.map((s) => `<option value="${s.id}">${formatTime(s.start_time)} ${escapeHtml(s.title)}</option>`).join('')}</select></div>` : ''}
        <button class="btn btn-primary" type="submit">Assign staff</button></form><div class="field-error" id="stErr" role="alert"></div></div>
      ${tableHTML([{ label: 'Staff', html: (s) => `<strong>${escapeHtml(s.full_name)}</strong><br><small>${escapeHtml(s.email)}</small>` }, { label: 'Gate', html: (s) => escapeHtml(s.gate_name || '-') }, { label: 'Sessions', html: (s) => s.sessions.map((x) => escapeHtml(x.title)).join(', ') || '-' }, { label: 'Status', html: (s) => statusBadge(s.status) },
        { label: '', html: (s) => `<div class="row-actions"><button class="btn btn-outline-dark btn-sm" data-edit="${s.id}">Edit</button><button class="btn btn-danger btn-sm" data-rm="${s.id}">Remove</button></div>` }], d.staff, 'No staff assigned to this event yet.')}`;
    $('#gAdd', body).addEventListener('click', async () => { try { await api(`/api/organizer/events/${id}/gates`, { method: 'POST', body: { name: $('#gName', body).value.trim() } }); draw(); } catch (e) { toast(e.message, 'error'); } });
    $('#gDef', body).addEventListener('click', async () => { await api(`/api/organizer/events/${id}/gates/defaults`, { method: 'POST', body: {} }); draw(); });
    $$('[data-delg]', body).forEach((b) => b.addEventListener('click', async () => { await api(`/api/organizer/events/${id}/gates/${b.dataset.delg}`, { method: 'DELETE' }); draw(); }));
    restrictNameInput($('#sName', body));
    $('#stForm', body).addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#stErr', body); err.textContent = '';
      const sess = $('#sSess', body) ? [...$('#sSess', body).selectedOptions].map((o) => Number(o.value)) : [];
      try {
        const r = await api(`/api/organizer/events/${id}/staff`, { method: 'POST', body: { email: $('#sEmail', body).value.trim(), full_name: $('#sName', body).value.trim(), phone: $('#sPhone', body).value.trim(), gate_id: $('#sGate', body).value || null, session_ids: sess } });
        toast(r.message);
        if (r.temp_password) openModal({ title: 'Staff account created', body: `<p>Share these login details securely. The temporary password is shown <strong>only once</strong>; the staff member must change it at first login.</p><p class="secret">${escapeHtml($('#sEmail', body).value.trim())}<br>${escapeHtml(r.temp_password)}</p>`, actions: [{ label: 'Done', cls: 'btn-primary', onClick: (m) => m.close() }] });
        draw();
      } catch (er) { err.textContent = er.message; }
    });
    $$('[data-rm]', body).forEach((b) => b.addEventListener('click', async () => { if (!(await confirmDialog({ title: 'Remove staff member?', message: 'They will lose access to this event.', confirmLabel: 'Remove', danger: true }))) return; await api(`/api/organizer/events/${id}/staff/${b.dataset.rm}`, { method: 'DELETE' }); draw(); }));
    $$('[data-edit]', body).forEach((b) => b.addEventListener('click', () => {
      const s = d.staff.find((x) => x.id === Number(b.dataset.edit));
      openModal({ title: `Edit ${s.full_name}`, body: `<div class="form-group"><label for="mGate">Gate</label><select id="mGate"><option value="">No gate</option>${d.gates.map((g) => `<option value="${g.id}" ${g.id === s.gate_id ? 'selected' : ''}>${escapeHtml(g.name)}</option>`).join('')}</select></div>${d.sessions.length ? `<div class="form-group"><label for="mSess">Sessions</label><select id="mSess" multiple size="4">${d.sessions.map((x) => `<option value="${x.id}" ${s.sessions.some((y) => y.id === x.id) ? 'selected' : ''}>${formatTime(x.start_time)} ${escapeHtml(x.title)}</option>`).join('')}</select></div>` : ''}`,
        actions: [{ label: 'Cancel', onClick: (m) => m.close() }, { label: 'Save', cls: 'btn-primary', onClick: async (m) => { try { await api(`/api/organizer/events/${id}/staff/${s.id}`, { method: 'PUT', body: { gate_id: $('#mGate', m.el).value || null, session_ids: $('#mSess', m.el) ? [...$('#mSess', m.el).selectedOptions].map((o) => Number(o.value)) : [] } }); m.close(); toast('Assignment updated.'); draw(); } catch (e) { toast(e.message, 'error'); } } }] });
    }));
  };
  sel.addEventListener('change', draw);
  draw();
}

// ---------------- refunds ----------------
async function refundsTab(c) {
  const d = await api('/api/organizer/refunds');
  c.innerHTML = `<div class="dash-title"><h1>Refund requests</h1></div>${tableHTML([
    { label: 'Event', key: 'event_title' }, { label: 'Customer', key: 'customer_name' }, { label: 'Ticket', html: (r) => `<span class="ticket-code">${escapeHtml(r.ticket_code)}</span>` }, { label: 'Amount', html: (r) => formatKSh(r.amount) },
    { label: 'Reason', html: (r) => escapeHtml(r.reason || '') + (r.review_note ? `<br><small>Note: ${escapeHtml(r.review_note)}</small>` : '') }, { label: 'Status', html: (r) => statusBadge(r.status) },
    { label: '', html: (r) => r.status === 'requested' ? `<div class="row-actions"><button class="btn btn-primary btn-sm" data-ok="${r.id}">Approve</button><button class="btn btn-danger btn-sm" data-no="${r.id}">Reject</button></div>` : '' }
  ], d.refunds, 'No refund requests.')}`;
  $$('[data-ok]', c).forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: 'Approve refund?', message: 'The ticket becomes invalid, its QR code stops working and it returns to inventory.', confirmLabel: 'Approve & refund' }))) return;
    try { const r = await api(`/api/organizer/refunds/${b.dataset.ok}/review`, { method: 'POST', body: { action: 'approve' } }); toast(r.message); refundsTab(c); } catch (e) { toast(e.message, 'error'); }
  }));
  $$('[data-no]', c).forEach((b) => b.addEventListener('click', async () => {
    const note = await promptDialog({ title: 'Reject refund', label: 'Reason (the customer will see this)', confirmLabel: 'Reject', danger: true });
    if (!note) return;
    try { const r = await api(`/api/organizer/refunds/${b.dataset.no}/review`, { method: 'POST', body: { action: 'reject', note } }); toast(r.message); refundsTab(c); } catch (e) { toast(e.message, 'error'); }
  }));
}

// ---------------- marketing + insights ----------------
async function marketing(c) {
  const evs = (await api('/api/organizer/events?limit=100')).events;
  const pub = evs.filter((e) => e.status === 'published');
  c.innerHTML = `<div class="dash-title"><h1>Marketing &amp; insights</h1></div>
    <div class="toolbar"><label for="mkEv" class="sr-only">Event</label><select id="mkEv" class="grow">${evs.map((e) => `<option value="${e.id}" data-slug="${escapeHtml(e.slug)}" data-status="${e.status}" data-title="${escapeHtml(e.title)}">${escapeHtml(e.title)} (${e.status})</option>`).join('') || '<option value="">No events</option>'}</select></div>
    <div id="mkBody"></div>
    <div class="card" style="margin-top:18px"><h2>✨ AI copywriter</h2><p class="hint" style="margin-bottom:10px">Generate a description, headline, social caption and promotional email.</p>
      <div class="form-row"><div class="form-group"><label for="aiName">Event name</label><input id="aiName"></div><div class="form-group"><label for="aiCat">Category</label><input id="aiCat" placeholder="Music, Business..."></div></div>
      <div class="form-row"><div class="form-group"><label for="aiCity">Venue / city</label><input id="aiCity"></div><div class="form-group"><label for="aiTone">Tone</label><select id="aiTone"><option value="exciting">Exciting</option><option value="professional">Professional</option><option value="friendly">Friendly</option></select></div></div>
      <div class="form-group"><label for="aiHl">Highlights (comma separated)</label><input id="aiHl" placeholder="live DJ, food court, free parking"></div>
      <button class="btn btn-primary" id="aiGo" type="button">Generate</button><div id="aiOut"></div></div>`;
  const sel = $('#mkEv', c);
  const draw = async () => {
    const body = $('#mkBody', c);
    const opt = sel.selectedOptions[0];
    if (!opt || !opt.value) { body.innerHTML = emptyBox('Create an event first.'); return; }
    const slug = opt.dataset.slug, title = opt.dataset.title, id = opt.value, live = opt.dataset.status === 'published';
    const url = `${location.origin}/event/${slug}`;
    const t = encodeURIComponent(`Join me at ${title}!`), u = encodeURIComponent(url);
    body.innerHTML = `
      <div class="card" style="margin-bottom:16px"><h2>Share &amp; referral links</h2>
        ${live ? '' : '<div class="alert alert-info">Publish the event first - only live events can be shared.</div>'}
        <div class="row-actions"><a class="btn btn-primary btn-sm" target="_blank" rel="noopener" href="https://wa.me/?text=${t}%20${u}">WhatsApp</a><a class="btn btn-primary btn-sm" target="_blank" rel="noopener" href="https://www.facebook.com/sharer/sharer.php?u=${u}">Facebook</a><a class="btn btn-primary btn-sm" target="_blank" rel="noopener" href="https://twitter.com/intent/tweet?text=${t}&url=${u}">X</a><a class="btn btn-primary btn-sm" href="mailto:?subject=${t}&body=${u}">Email</a><button class="btn btn-outline-dark btn-sm" id="cpLink" type="button">Copy link</button></div>
        <div class="form-group" style="margin-top:12px"><label for="refCode">Referral link - add your promo / referral code</label><div class="inline-form"><div><input id="refCode" placeholder="e.g. FRIEND10" maxlength="40"></div><button class="btn btn-outline-dark" id="mkRef" type="button">Copy referral link</button></div><p class="hint">Create the code in the event editor (Tickets step). Anyone opening the link gets the discount applied automatically.</p></div></div>
      <div class="card" style="margin-bottom:16px"><h2>Email promotion</h2><form id="promoForm"><div class="form-row"><div class="form-group"><label for="pmSub">Subject</label><input id="pmSub" maxlength="150"></div><div class="form-group"><label for="pmAud">Send to</label><select id="pmAud"><option value="favorites">People who saved this event</option><option value="past_attendees">My past attendees</option><option value="both">Both</option></select></div></div><div class="form-group"><label for="pmMsg">Message</label><textarea id="pmMsg" maxlength="2000"></textarea></div><button class="btn btn-primary" type="submit" ${live ? '' : 'disabled'}>Send promotion</button></form></div>
      <div class="card"><h2>📈 Sales insights</h2><button class="btn btn-outline-dark" id="insGo" type="button">Analyze this event</button><div id="insOut"></div></div>`;
    $('#cpLink', body).addEventListener('click', async () => { try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch (e) { toast(url, 'info'); } });
    $('#mkRef', body).addEventListener('click', async () => { const code = $('#refCode', body).value.trim(); if (!code) return toast('Enter a code first.', 'error'); try { await navigator.clipboard.writeText(`${url}?ref=${encodeURIComponent(code.toUpperCase())}`); toast('Referral link copied.'); } catch (e) { toast(`${url}?ref=${code}`, 'info'); } });
    $('#promoForm', body).addEventListener('submit', async (e) => { e.preventDefault(); try { const r = await api(`/api/organizer/events/${id}/promote`, { method: 'POST', body: { subject: $('#pmSub', body).value.trim(), message: $('#pmMsg', body).value.trim(), audience: $('#pmAud', body).value } }); toast(r.message); $('#pmMsg', body).value = ''; } catch (er) { toast(er.message, 'error'); } });
    $('#insGo', body).addEventListener('click', async (e) => {
      setBusy(e.currentTarget, true, 'Analyzing...');
      try {
        const d = await api(`/api/organizer/events/${id}/insights`);
        $('#insOut', body).innerHTML = `<div class="kpis" style="margin-top:12px">${kpi('Sold', `${d.summary.sold} / ${d.summary.total}`, d.summary.sold_pct + '% sold')}${kpi('Sales per day', d.velocity_per_day, 'trend: ' + d.trend)}${kpi('Projected final sales', d.projected_final_sales)}${kpi('Predicted attendance', d.predicted_attendance, d.show_up_rate_pct + '% show-up rate')}${kpi('Days left', d.summary.days_left ?? '-', d.days_to_sell_out ? `sell-out in ~${d.days_to_sell_out} days at this pace` : '')}</div>
          ${d.narrative ? `<p class="help">${escapeHtml(d.narrative)}</p>` : ''}<h3 style="color:var(--dark)">Suggestions</h3><ul style="margin:6px 0 10px 18px">${d.suggestions.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul><p class="hint">${escapeHtml(d.note)}</p>
          <div id="insTypes"></div>`;
        Charts.hbar($('#insTypes', body), d.ticket_types.map((t) => ({ label: t.name, value: t.sold })), { label: 'Tickets sold by type' });
      } catch (er) { $('#insOut', body).innerHTML = errorBox(er.message); }
      setBusy(e.currentTarget, false);
    });
  };
  sel.addEventListener('change', draw);
  draw();
  $('#aiGo', c).addEventListener('click', async (e) => {
    setBusy(e.currentTarget, true, 'Writing...');
    try {
      const d = await api('/api/organizer/ai/describe', { method: 'POST', body: { name: $('#aiName', c).value.trim(), category: $('#aiCat', c).value.trim(), venue: $('#aiCity', c).value.trim(), tone: $('#aiTone', c).value, highlights: $('#aiHl', c).value.trim() } });
      $('#aiOut', c).innerHTML = [['Description', d.description], ['Short description', d.short_description], ['Headline', d.headline], ['Social caption', d.social_caption], ['Promotional email', d.email]].map(([l, v]) => `<div class="form-group" style="margin-top:12px"><label>${l}</label><textarea readonly rows="3">${escapeHtml(v)}</textarea></div>`).join('') + `<p class="hint">Written by ${d.source === 'claude' ? 'Claude' : 'the built-in templates'}. Always review before publishing.</p>`;
    } catch (er) { toast(er.message, 'error'); }
    setBusy(e.currentTarget, false);
  });
}

// ---------------- payouts ----------------
async function payouts(c) {
  const d = await api('/api/organizer/payouts');
  const b = d.balance;
  c.innerHTML = `<div class="dash-title"><h1>Payouts</h1></div>
    <div class="kpis">${kpi('Gross sales', formatKSh(b.gross))}${kpi('Refunded', formatKSh(b.refunded))}${kpi(`Platform fee (${b.platform_fee_percent}%)`, formatKSh(b.platform_fee))}${kpi('Already requested / paid', formatKSh(b.payouts_total))}${kpi('Available to withdraw', formatKSh(b.available))}</div>
    <div class="card" style="margin-bottom:16px"><h2>Request a payout</h2><form class="inline-form" id="poForm"><div><label for="poAmt">Amount (KSh)</label><input id="poAmt" type="number" min="100" max="${b.available}" step="1" required></div><div><label for="poNote">Note (M-Pesa number / bank)</label><input id="poNote" maxlength="255"></div><button class="btn btn-primary" type="submit">Request payout</button></form></div>
    ${tableHTML([{ label: 'Requested', html: (p) => formatDateTime(p.requested_at) }, { label: 'Amount', html: (p) => formatKSh(p.amount) }, { label: 'Status', html: (p) => statusBadge(p.status) }, { label: 'Reference', html: (p) => escapeHtml(p.reference || '-') }, { label: 'Paid', html: (p) => p.paid_at ? formatDateTime(p.paid_at) : '-' }], d.payouts, 'No payout requests yet.')}`;
  $('#poForm', c).addEventListener('submit', async (e) => { e.preventDefault(); try { const r = await api('/api/organizer/payouts', { method: 'POST', body: { amount: Number($('#poAmt', c).value), note: $('#poNote', c).value.trim() } }); toast(r.message); payouts(c); } catch (er) { toast(er.message, 'error'); } });
}

async function activity(c) {
  const d = await api('/api/organizer/audit');
  c.innerHTML = `<div class="dash-title"><h1>Activity on your events</h1></div>${tableHTML([{ label: 'When', html: (l) => formatDateTime(l.created_at) }, { label: 'Event', key: 'event_title' }, { label: 'Action', html: (l) => escapeHtml(String(l.action).replace(/[._]/g, ' ')) }, { label: 'By', html: (l) => escapeHtml(l.actor || 'system') }], d.logs, 'No activity yet.')}`;
}
