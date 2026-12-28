// ============================================================
// tickets.js - "My Tickets" list and the digital ticket page (QR, PDF, print, email, transfer, refund)
// ============================================================
layoutReady.then(() => {
  if (!$('#myTickets') && !$('#digitalTicket')) return;
  if (!currentUser) { location.href = '/login.html?next=' + encodeURIComponent(location.pathname.split('/').pop() + location.search); return; }
  if ($('#myTickets')) loadMyTickets();
  if ($('#digitalTicket')) loadDigitalTicket();
});

const isPast = (t) => String(t.end_date || t.event_date).slice(0, 10) < todayISO();

function ticketCard(t) {
  return `<article class="ticket-card">
    <div class="cell-event" style="margin-bottom:8px"><img src="${escapeHtml(t.image_sm || t.image || PLACEHOLDER_IMG)}" alt="${escapeHtml(t.image_alt || t.event_title)}"><div><strong>${escapeHtml(t.event_title)}</strong><small>${formatDate(t.event_date)} &middot; ${formatTime(t.event_time)}</small></div></div>
    <span class="ticket-code">${escapeHtml(t.ticket_code)}</span>
    <div class="ticket-row"><span>Type</span><strong>${escapeHtml(t.ticket_type_name || 'General')}</strong></div>
    ${t.seat_label ? `<div class="ticket-row"><span>Seat</span><strong>${escapeHtml(t.seat_label)}</strong></div>` : ''}
    ${Number(t.quantity) > 1 ? `<div class="ticket-row"><span>Quantity</span><strong>${t.quantity}</strong></div>` : ''}
    <div class="ticket-row"><span>Venue</span><strong>${escapeHtml(t.venue_name || t.location || '-')}</strong></div>
    <div class="ticket-row"><span>Amount paid</span><strong>${formatKSh(t.total_price)}</strong></div>
    <div class="ticket-row"><span>Purchased</span><strong>${formatDateTime(t.purchase_date)}</strong></div>
    <div class="ticket-row"><span>Status</span>${statusBadge(t.status)}${t.transfer_pending ? ' <span class="pill warn">transfer pending</span>' : ''}${t.event_status === 'cancelled' ? ' <span class="pill bad">event cancelled</span>' : ''}</div>
    <a href="/ticket.html?id=${t.id}" class="btn btn-primary btn-sm btn-block">View Ticket</a>
  </article>`;
}

async function loadMyTickets() {
  const box = $('#myTickets');
  box.innerHTML = skeletonCards(3);
  try {
    const { tickets } = await api('/api/tickets/my');
    if (!tickets.length) { box.innerHTML = emptyBox("You haven't purchased any tickets yet.", '<a href="/events.html" class="btn btn-primary">Browse Events</a>'); return; }
    const upcoming = tickets.filter((t) => t.status === 'valid' && !isPast(t) && t.event_status !== 'cancelled');
    const rest = tickets.filter((t) => !upcoming.includes(t));
    box.innerHTML = (upcoming.length ? `<h2 style="grid-column:1/-1;color:var(--dark)">Upcoming</h2>${upcoming.map(ticketCard).join('')}` : '') +
      (rest.length ? `<h2 style="grid-column:1/-1;color:var(--dark);margin-top:10px">Past &amp; other tickets</h2>${rest.map(ticketCard).join('')}` : '');
  } catch (err) { box.innerHTML = errorBox(err.message); }
}

async function loadDigitalTicket() {
  const box = $('#digitalTicket');
  const id = new URLSearchParams(location.search).get('id');
  if (!id) { box.innerHTML = errorBox('Ticket not found.'); return; }
  box.innerHTML = skeletonCards(1);
  try {
    const d = await api('/api/tickets/' + encodeURIComponent(id));
    renderTicket(box, d);
  } catch (err) { box.innerHTML = errorBox(err.message) + '<p style="text-align:center"><a class="btn btn-primary" href="/tickets.html">My Tickets</a></p>'; }
}

function renderTicket(box, d) {
  const t = d.ticket;
  const status = escapeHtml(t.status);
  const owner = d.is_owner;
  const pendingTransfer = d.transfers.find((x) => x.status === 'pending');
  box.innerHTML = `
    <div class="digital-ticket">
      <div class="dt-header"><h2>SPEEDTIX</h2><p>DIGITAL EVENT TICKET</p></div>
      <div class="dt-banner"><img src="${escapeHtml(t.image_lg || t.image || PLACEHOLDER_IMG)}" alt="${escapeHtml(t.image_alt || t.event_title)}"></div>
      <div class="dt-body">
        <div class="dt-field full"><small>Event</small><strong>${escapeHtml(t.event_title)}</strong></div>
        <div class="dt-field"><small>Attendee</small><strong>${escapeHtml(t.attendee_name || t.customer_name)}</strong></div>
        <div class="dt-field"><small>Ticket type</small><strong>${escapeHtml(t.ticket_type_name || 'General')}</strong></div>
        <div class="dt-field"><small>Date</small><strong>${formatDate(t.event_date)}</strong></div>
        <div class="dt-field"><small>Time</small><strong>${formatTime(t.event_time)}</strong></div>
        <div class="dt-field full"><small>Venue</small><strong>${escapeHtml(t.venue_name || t.location || '-')}${t.venue_city ? ', ' + escapeHtml(t.venue_city) : ''}</strong></div>
        <div class="dt-field"><small>Seat</small><strong>${escapeHtml(t.seat_label || (Number(t.quantity) > 1 ? `General (x${t.quantity})` : 'General admission'))}</strong></div>
        <div class="dt-field"><small>Amount</small><strong>${formatKSh(t.total_price)}</strong></div>
        <div class="dt-field full"><small>Ticket ID</small><strong class="code">${escapeHtml(t.ticket_code)}</strong></div>
        ${owner && t.status === 'valid' ? `<div class="dt-field full qr-box"><img src="/api/tickets/${t.id}/qr.png" alt="QR code for ticket ${escapeHtml(t.ticket_code)}. Show it to staff at the entrance." width="190" height="190"><small>Scan at the entrance</small></div>` : ''}
        ${t.checked_in_at ? `<div class="dt-field full"><small>Checked in</small><strong>${formatDateTime(t.checked_in_at)}</strong></div>` : ''}
      </div>
      <div class="dt-status ${status}">${status.toUpperCase()}</div>
    </div>
    ${pendingTransfer ? `<div class="alert alert-info no-print" style="max-width:560px;margin:16px auto">Transfer to <strong>${escapeHtml(pendingTransfer.to_name)}</strong> is waiting for them to accept. <button type="button" class="btn btn-outline-dark btn-sm" id="cancelTransfer">Cancel transfer</button></div>` : ''}
    ${d.refund.pending ? '<div class="alert alert-info no-print" style="max-width:560px;margin:16px auto">A refund request for this ticket is waiting for review.</div>' : ''}
    <div class="ticket-actions no-print">
      <button class="btn btn-primary" id="printBtn" type="button">🖨️ Print Ticket</button>
      ${owner ? `<a class="btn btn-primary" href="/api/tickets/${t.id}/pdf">⬇ Download PDF</a><button class="btn btn-outline-dark" id="emailBtn" type="button">✉ Email ticket</button>` : ''}
      ${owner && t.status === 'valid' && !pendingTransfer ? '<button class="btn btn-outline-dark" id="transferBtn" type="button">↔ Transfer</button>' : ''}
      ${owner && t.status === 'valid' ? `<button class="btn btn-outline-dark" id="refundBtn" type="button" ${d.refund.eligible ? '' : 'disabled'}>↩ Request refund</button>` : ''}
      <a href="/tickets.html" class="btn btn-outline-dark">Back to My Tickets</a>
    </div>
    ${owner && t.status === 'valid' && !d.refund.eligible && !d.refund.pending && d.refund.reason ? `<p class="hint no-print" style="text-align:center">${escapeHtml(d.refund.reason)}</p>` : ''}
    ${d.transfers.length ? `<div class="card no-print" style="max-width:560px;margin:20px auto"><h2>Transfer history</h2>${d.transfers.map((x) => `<div class="summary-line"><span>${escapeHtml(x.from_name)} &rarr; ${escapeHtml(x.to_name)}</span><span>${statusBadge(x.status)} <small>${formatDate(x.created_at)}</small></span></div>`).join('')}</div>` : ''}`;

  $('#printBtn').addEventListener('click', () => window.print());
  const emailBtn = $('#emailBtn');
  if (emailBtn) emailBtn.addEventListener('click', async () => { setBusy(emailBtn, true, 'Sending...'); try { const r = await api(`/api/tickets/${t.id}/email`, { method: 'POST' }); toast(r.message); } catch (e) { toast(e.message, 'error'); } setBusy(emailBtn, false); });
  const ct = $('#cancelTransfer');
  if (ct) ct.addEventListener('click', async () => { try { await api(`/api/transfers/${pendingTransfer.id}/cancel`, { method: 'POST' }); toast('Transfer cancelled.'); loadDigitalTicket(); } catch (e) { toast(e.message, 'error'); } });
  const tb = $('#transferBtn');
  if (tb) tb.addEventListener('click', () => {
    const m = openModal({
      title: 'Transfer this ticket',
      body: `<p>Enter the email of the person who should get this ticket. They need an SpeedTix attendee account. Once they accept, <strong>your QR code stops working</strong> and they receive a new one.</p><div class="form-group" style="margin-top:12px"><label for="trEmail">Recipient's email</label><input id="trEmail" type="email" autocomplete="off"></div><div class="field-error" id="trErr" role="alert"></div>`,
      actions: [{ label: 'Cancel', onClick: (mm) => mm.close() }, { label: 'Send transfer', cls: 'btn-primary', onClick: async (mm, btn) => {
        const email = $('#trEmail', mm.el).value.trim();
        if (!EMAIL_PATTERN.test(email)) { $('#trErr', mm.el).textContent = 'Please enter a valid email address.'; return; }
        setBusy(btn, true, 'Sending...');
        try { const r = await api(`/api/tickets/${t.id}/transfer`, { method: 'POST', body: { email } }); mm.close(); toast(r.message); loadDigitalTicket(); }
        catch (e) { $('#trErr', mm.el).textContent = e.message; setBusy(btn, false); }
      } }]
    });
    return m;
  });
  const rb = $('#refundBtn');
  if (rb) rb.addEventListener('click', async () => {
    const reason = await promptDialog({ title: 'Request a refund', label: 'Why are you requesting a refund?', placeholder: 'e.g. I can no longer attend', confirmLabel: 'Send request' });
    if (!reason) return;
    try { const r = await api(`/api/tickets/${t.id}/refund`, { method: 'POST', body: { reason } }); toast(r.message); loadDigitalTicket(); }
    catch (e) { toast(e.message, 'error'); }
  });
}
