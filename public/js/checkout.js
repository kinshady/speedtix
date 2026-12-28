// ============================================================
// checkout.js - SELECT TICKET/SEATS -> DETAILS -> SUMMARY -> PAYMENT -> VERIFICATION -> CONFIRMED
// ============================================================
const STEPS = ['Tickets', 'Details', 'Summary', 'Payment', 'Verify', 'Confirmed'];
let ORDER = null;
let PAYMODE = 'simulation';
let step = 1;
let timerId = null, pollId = null;
let endAt = 0;
const params = new URLSearchParams(location.search);

layoutReady.then(async () => {
  if (!currentUser) { location.href = '/login.html?next=' + encodeURIComponent('tickets.html'); return; }
  const orderId = params.get('order');
  const eventId = params.get('event');
  if (orderId) {
    try {
      // Returning from the card page? Ask the server to verify the payment first.
      const ref = params.get('reference') || params.get('trxref');
      if (ref) {
        const v = await api('/api/payments/paystack/verify?reference=' + encodeURIComponent(ref)).catch(() => null);
        if (v) { await loadOrder(orderId); setStep(5); return pollPayment(v.payment_id); }
      }
      await loadOrder(orderId);
      if (['paid', 'partially_refunded', 'refunded'].includes(ORDER.status)) return setStep(6);
      if (ORDER.status !== 'pending') return fatal(`This order is ${ORDER.status}. Please start again from the event page.`, ORDER.event_slug);
      setStep(2);
    } catch (err) { fatal(err.message); }
  } else if (eventId) {
    seatStep(eventId);
  } else {
    fatal('Nothing to check out. Please choose an event first.');
  }
});

function fatal(message, slug) {
  $('#checkoutRoot').innerHTML = `<div class="card" style="max-width:560px;margin:30px auto;text-align:center"><div class="alert alert-error" role="alert">${escapeHtml(message)}</div><a class="btn btn-primary" href="${slug ? '/event/' + slug : '/events.html'}">${slug ? 'Back to the event' : 'Browse events'}</a></div>`;
}

async function loadOrder(id) {
  const d = await api('/api/orders/' + encodeURIComponent(id));
  ORDER = d.order; PAYMODE = d.payments_mode; ORDER.tickets = d.tickets;
  endAt = Date.now() + Number(ORDER.seconds_left || 0) * 1000;
}

// ---------------- frame (stepper + main + summary card) ----------------
function frame(activeStep, mainHTML) {
  const root = $('#checkoutRoot');
  root.innerHTML = `
    <div class="stepper" role="list" aria-label="Checkout progress">${STEPS.map((s, i) => `<div class="st ${i + 1 < activeStep ? 'done' : ''} ${i + 1 === activeStep ? 'active' : ''}" role="listitem" ${i + 1 === activeStep ? 'aria-current="step"' : ''}><b>${i + 1}</b>${s}</div>`).join('')}</div>
    <div class="checkout-grid"><div id="stepMain">${mainHTML}</div><aside class="card" id="sideSummary" aria-label="Order summary"></aside></div>`;
  renderSide();
  return $('#stepMain');
}

function renderSide() {
  const side = $('#sideSummary');
  if (!ORDER) { side.innerHTML = '<h2>Order summary</h2><p class="hint">Select your seats to see the total.</p>'; return; }
  side.innerHTML = `
    <h2>Order summary</h2>
    <div class="cell-event" style="margin-bottom:10px"><img src="${escapeHtml(ORDER.image_sm || ORDER.image || PLACEHOLDER_IMG)}" alt="${escapeHtml(ORDER.image_alt || ORDER.event_title)}"><div><strong>${escapeHtml(ORDER.event_title)}</strong><small>${formatDate(ORDER.event_date)} &middot; ${formatTime(ORDER.event_time)}</small></div></div>
    ${ORDER.items.map((i) => `<div class="summary-line"><span>${i.quantity} &times; ${escapeHtml(i.ticket_type_name)}${i.seat_label ? ' (' + escapeHtml(i.seat_label) + ')' : ''}</span><span>${formatKSh(i.line_total)}</span></div>`).join('')}
    ${Number(ORDER.discount_amount) > 0 ? `<div class="summary-line"><span>Discount</span><span>- ${formatKSh(ORDER.discount_amount)}</span></div>` : ''}
    <div class="summary-line total"><span>Total</span><span>${formatKSh(ORDER.total)}</span></div>
    <p class="hint">Order ${escapeHtml(ORDER.order_number)}</p>`;
}

function startTimer() {
  clearInterval(timerId);
  const el = $('#holdTimer');
  if (!el) return;
  const tick = () => {
    const s = Math.max(0, Math.round((endAt - Date.now()) / 1000));
    el.textContent = s > 0 ? `⏱ Your tickets are held for ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'Your reservation has expired.';
    if (s <= 0) { clearInterval(timerId); fatal('Your reservation has expired and the tickets were released. Please select them again.', ORDER.event_slug); }
  };
  tick();
  timerId = setInterval(tick, 1000);
}

function setStep(n) {
  step = n;
  clearInterval(pollId);
  ({ 2: detailsStep, 3: summaryStep, 4: paymentStep, 5: verifyStep, 6: doneStep }[n])();
}

// ---------------- step 1: seat selection ----------------
async function seatStep(eventId) {
  const root = $('#checkoutRoot');
  root.innerHTML = skeletonCards(2);
  let ev, seatData;
  try {
    ev = (await api('/api/events/' + eventId)).event;
    seatData = await api(`/api/events/${eventId}/seats`);
  } catch (err) { return fatal(err.message); }
  if (!seatData.has_seating) return location.replace(`/event/${ev.slug}`);
  const selected = new Map(); // seat id -> { label, price, zone }
  const MAX = 10;

  const main = frame(1, `
    <div class="card"><h2>Choose your seats - ${escapeHtml(ev.title)}</h2>
      <div class="seat-legend"><span><i style="background:var(--light);border-bottom:3px solid var(--green)"></i>Available</span><span><i style="background:var(--gold)"></i>Selected</span><span><i style="background:#f5d9a8"></i>Held by someone</span><span><i style="background:#cfd4d8"></i>Sold</span><span><i style="background:#3a3f44"></i>Blocked</span></div>
      <div id="seatMap"></div>
      <div class="form-group" style="margin-top:14px"><label for="promo">Promo / discount code</label><input id="promo" maxlength="40" value="${escapeHtml(params.get('ref') || '')}" placeholder="Optional"></div>
      <div id="seatMsg" class="alert" hidden></div>
      <div class="wizard-nav"><a class="btn btn-outline-dark" href="/event/${escapeHtml(ev.slug)}">&larr; Back</a><button class="btn btn-primary" id="seatNext" type="button" disabled>Continue</button></div>
    </div>`);
  const side = $('#sideSummary');
  const redrawSide = () => {
    const list = [...selected.values()];
    side.innerHTML = `<h2>Your seats</h2>${list.length ? list.map((s) => `<div class="summary-line"><span>${escapeHtml(s.label)}</span><span>${formatKSh(s.price)}</span></div>`).join('') + `<div class="summary-line total"><span>Estimated total</span><span>${formatKSh(list.reduce((a, s) => a + s.price, 0))}</span></div>` : '<p class="hint">Click seats on the map. You can pick up to 10.</p>'}`;
    $('#seatNext').disabled = list.length === 0;
  };

  function drawMap(data) {
    $('#seatMap', main).innerHTML = data.zones.map((z) => {
      const rows = new Map();
      z.seats.forEach((s) => { if (!rows.has(s.row)) rows.set(s.row, []); rows.get(s.row).push(s); });
      return `<div class="seat-zone"><h4>${escapeHtml(z.name)} - ${formatKSh(z.price)} <span class="tag">${escapeHtml(z.zone_type)}</span></h4><div class="seat-stage">STAGE</div>
        <div class="seat-map">${[...rows].map(([row, seats]) => `<div class="seat-row"><span class="rl">${escapeHtml(row)}</span>${seats.map((s) => {
          const mine = selected.has(s.id);
          const disabled = !['available', 'mine'].includes(s.status) || !z.on_sale;
          return `<button type="button" class="seat ${mine ? 'selected' : s.status}" data-id="${s.id}" data-label="${escapeHtml(s.label)}" data-price="${z.price}" ${disabled ? 'disabled' : ''} aria-pressed="${mine}" aria-label="Seat ${escapeHtml(s.label)}, ${s.status}${mine ? ', selected' : ''}">${s.number}</button>`;
        }).join('')}</div>`).join('')}</div></div>`;
    }).join('');
    $$('.seat', main).forEach((b) => b.addEventListener('click', () => {
      const id = Number(b.dataset.id);
      if (selected.has(id)) { selected.delete(id); b.classList.remove('selected'); b.setAttribute('aria-pressed', 'false'); }
      else {
        if (selected.size >= MAX) return toast(`You can select up to ${MAX} seats.`, 'info');
        selected.set(id, { label: b.dataset.label, price: Number(b.dataset.price) });
        b.classList.add('selected'); b.setAttribute('aria-pressed', 'true');
      }
      redrawSide();
    }));
  }
  drawMap(seatData); redrawSide();

  // keep the map fresh while the person is choosing
  pollId = setInterval(async () => {
    try {
      const d = await api(`/api/events/${eventId}/seats`);
      d.zones.forEach((z) => z.seats.forEach((s) => { if (selected.has(s.id) && !['available', 'mine'].includes(s.status)) { selected.delete(s.id); toast(`Seat ${s.label} was just taken.`, 'error'); } }));
      drawMap(d); redrawSide();
    } catch (e) { /* ignore */ }
  }, 15000);

  $('#seatNext', main).addEventListener('click', async (e) => {
    const msg = $('#seatMsg', main);
    hideAlert(msg);
    setBusy(e.currentTarget, true, 'Holding your seats...');
    try {
      const d = await api('/api/checkout/hold', { method: 'POST', body: { event_id: Number(eventId), seat_ids: [...selected.keys()], promo_code: $('#promo', main).value.trim() } });
      clearInterval(pollId);
      history.replaceState(null, '', `/checkout.html?order=${d.order.id}`);
      params.set('order', d.order.id);
      await loadOrder(d.order.id);
      setStep(2);
    } catch (err) {
      showAlert(msg, 'error', err.message);
      setBusy(e.currentTarget, false);
      const d = await api(`/api/events/${eventId}/seats`).catch(() => null);
      if (d) { drawMap(d); }
    }
  });
}

// ---------------- step 2: details ----------------
function detailsStep() {
  const count = ORDER.items.reduce((s, i) => s + i.quantity, 0);
  const saved = ORDER.attendees || [];
  const per = ORDER.items.flatMap((i) => Array.from({ length: i.quantity }, () => i));
  const main = frame(2, `
    <div class="card"><div class="timer" id="holdTimer" role="timer"></div><h2>Your details</h2>
      <div id="detMsg" class="alert" hidden></div>
      <form id="detForm" novalidate>
        <div class="form-row">
          <div class="form-group"><label for="bName">Full name</label><input id="bName" value="${escapeHtml(ORDER.buyer_name || currentUser.full_name)}" required autocomplete="name"></div>
          <div class="form-group"><label for="bEmail">Email (your tickets are sent here)</label><input type="email" id="bEmail" value="${escapeHtml(ORDER.buyer_email || currentUser.email)}" required autocomplete="email"></div>
        </div>
        <div class="form-group"><label for="bPhone">Phone number (for M-Pesa and SMS updates)</label><input id="bPhone" value="${escapeHtml(ORDER.buyer_phone || currentUser.phone || '')}" autocomplete="tel" placeholder="0712 345 678"></div>
        ${count > 1 ? `<label class="check" style="margin-bottom:10px"><input type="checkbox" id="diffNames" ${saved.some((a, i) => i > 0 && a.name && a.name !== ORDER.buyer_name) ? 'checked' : ''}> Put different names on each ticket</label><div id="attBox" hidden>${per.map((i, n) => `<div class="repeater-item"><h4>Ticket ${n + 1}: ${escapeHtml(i.ticket_type_name)}${i.seat_label ? ' - seat ' + escapeHtml(i.seat_label) : ''}</h4><div class="form-row"><div class="form-group"><label for="aN${n}">Name</label><input id="aN${n}" value="${escapeHtml((saved[n] || {}).name || '')}"></div><div class="form-group"><label for="aE${n}">Email (optional)</label><input id="aE${n}" type="email" value="${escapeHtml((saved[n] || {}).email || '')}"></div></div></div>`).join('')}</div>` : ''}
        <div class="wizard-nav"><button type="button" class="btn btn-outline-dark" id="cancelOrder">Cancel order</button><button class="btn btn-primary" type="submit">Continue to summary</button></div>
      </form></div>`);
  startTimer();
  restrictNameInput($('#bName', main));
  $$('#attBox input[id^="aN"]', main).forEach(restrictNameInput);
  const diff = $('#diffNames', main);
  if (diff) { const t = () => { $('#attBox', main).hidden = !diff.checked; }; diff.addEventListener('change', t); t(); }
  $('#cancelOrder', main).addEventListener('click', cancelOrder);
  $('#detForm', main).addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#detMsg', main); hideAlert(msg);
    const name = $('#bName', main).value.trim(), email = $('#bEmail', main).value.trim(), phone = $('#bPhone', main).value.trim();
    if (name.length < 2 || !NAME_PATTERN.test(name)) return showAlert(msg, 'error', NAME_ERROR);
    if (!EMAIL_PATTERN.test(email)) return showAlert(msg, 'error', 'Please enter a valid email address.');
    if (phone && !/^\+?[0-9 ()-]{9,16}$/.test(phone)) return showAlert(msg, 'error', 'Please enter a valid phone number.');
    const attendees = per.map((_, n) => (diff && diff.checked ? { name: $(`#aN${n}`, main).value.trim() || name, email: $(`#aE${n}`, main).value.trim() || email } : { name, email }));
    const btn = $('button[type=submit]', main); setBusy(btn, true, 'Saving...');
    try {
      const d = await api(`/api/orders/${ORDER.id}/details`, { method: 'PUT', body: { buyer_name: name, buyer_email: email, buyer_phone: phone, attendees } });
      const keep = { tickets: ORDER.tickets }; ORDER = { ...d.order, ...keep }; endAt = Date.now() + Number(ORDER.seconds_left || 0) * 1000;
      setStep(3);
    } catch (err) { showAlert(msg, 'error', err.message); setBusy(btn, false); }
  });
}

async function cancelOrder() {
  if (!(await confirmDialog({ title: 'Cancel this order?', message: 'Your reserved tickets will be released.', confirmLabel: 'Cancel order', danger: true }))) return;
  try { await api('/api/orders/' + ORDER.id, { method: 'DELETE' }); toast('Order cancelled.'); location.href = `/event/${ORDER.event_slug}`; }
  catch (err) { toast(err.message, 'error'); }
}

// ---------------- step 3: order summary ----------------
function summaryStep() {
  const main = frame(3, `
    <div class="card"><div class="timer" id="holdTimer" role="timer"></div><h2>Review your order</h2>
      <p><strong>${escapeHtml(ORDER.buyer_name)}</strong><br>${escapeHtml(ORDER.buyer_email)}${ORDER.buyer_phone ? '<br>' + escapeHtml(ORDER.buyer_phone) : ''}</p>
      ${tableHTML([{ label: 'Ticket', html: (i) => escapeHtml(i.ticket_type_name) + (i.seat_label ? ` <small>(${escapeHtml(i.seat_label)})</small>` : '') }, { label: 'Qty', key: 'quantity' }, { label: 'Price', html: (i) => formatKSh(i.unit_price) }, { label: 'Total', html: (i) => formatKSh(i.line_total) }], ORDER.items)}
      <label class="check" style="margin-top:14px"><input type="checkbox" id="agree"> I accept the event's <a href="/event/${escapeHtml(ORDER.event_slug)}" target="_blank" rel="noopener">terms and refund policy</a>.</label>
      <div id="sumMsg" class="alert" hidden></div>
      <div class="wizard-nav"><button class="btn btn-outline-dark" id="backDet" type="button">&larr; Back</button><button class="btn btn-primary" id="toPay" type="button">${Number(ORDER.total) === 0 ? 'Confirm free tickets' : 'Proceed to payment'}</button></div>
    </div>`);
  startTimer();
  $('#backDet', main).addEventListener('click', () => setStep(2));
  $('#toPay', main).addEventListener('click', () => {
    if (!$('#agree', main).checked) return showAlert($('#sumMsg', main), 'error', 'Please accept the terms to continue.');
    if (Number(ORDER.total) === 0) return payNow('free');
    setStep(4);
  });
}

// ---------------- step 4: payment ----------------
function paymentStep() {
  const main = frame(4, `
    <div class="card"><div class="timer" id="holdTimer" role="timer"></div><h2>Payment</h2>
      ${PAYMODE !== 'live' ? '<div class="alert alert-info"><strong>Demo mode:</strong> no real money moves. After you press Pay you can simulate the result.</div>' : ''}
      <div id="payMsg" class="alert" hidden></div>
      <fieldset class="pay-methods" style="border:0"><legend class="sr-only">Payment method</legend>
        <label class="pay-method"><input type="radio" name="method" value="mpesa" checked> <span><strong>M-Pesa</strong> (STK Push)<br><small>A prompt is sent to your phone.</small></span></label>
        <label class="pay-method"><input type="radio" name="method" value="card"> <span><strong>Visa / Mastercard</strong><br><small>Secure card payment.</small></span></label>
        <label class="pay-method"><input type="radio" name="method" value="bank"> <span><strong>Bank transfer</strong><br><small>Tickets are issued after the organizer confirms your transfer.</small></span></label>
      </fieldset>
      <div class="form-group" id="mpesaBox"><label for="mpPhone">M-Pesa phone number</label><input id="mpPhone" value="${escapeHtml(ORDER.buyer_phone || '')}" placeholder="0712 345 678" autocomplete="tel"></div>
      <div class="summary-line total"><span>Amount to pay</span><span>${formatKSh(ORDER.total)}</span></div>
      <div class="wizard-nav"><button class="btn btn-outline-dark" id="backSum" type="button">&larr; Back</button><button class="btn btn-primary" id="payBtn" type="button">Pay ${formatKSh(ORDER.total)}</button></div>
      <div id="payExtra"></div>
    </div>`);
  startTimer();
  const toggle = () => { $('#mpesaBox', main).hidden = $('input[name=method]:checked', main).value !== 'mpesa'; };
  $$('input[name=method]', main).forEach((r) => r.addEventListener('change', toggle)); toggle();
  $('#backSum', main).addEventListener('click', () => setStep(3));
  $('#payBtn', main).addEventListener('click', () => payNow($('input[name=method]:checked', main).value));
}

async function payNow(method) {
  const msg = $('#payMsg') || $('#sumMsg');
  if (msg) hideAlert(msg);
  const btn = $('#payBtn') || $('#toPay');
  setBusy(btn, true, 'Processing...');
  try {
    const d = await api(`/api/orders/${ORDER.id}/pay`, { method: 'POST', body: { method, phone: $('#mpPhone') ? $('#mpPhone').value.trim() : '' } });
    if (d.status === 'successful') { await loadOrder(ORDER.id); return setStep(6); }
    if (d.action && d.action.type === 'redirect') { window.location.href = d.action.url; return; }
    setStep(5);
    const box = $('#verifyBox');
    if (d.action && d.action.type === 'bank') {
      clearInterval(timerId);
      box.innerHTML = `<h2>Bank transfer instructions</h2><div class="alert alert-info">${escapeHtml(d.action.message)}</div><p class="secret">Reference: ${escapeHtml(d.action.reference)}</p><p class="hint" style="margin:10px 0">We will notify you as soon as the transfer is confirmed.</p><a class="btn btn-primary" href="/dashboard.html#orders">Go to my orders</a>`;
      return;
    }
    box.innerHTML = `<div class="spinner"></div><h2>${escapeHtml((d.action && d.action.type === 'stk') ? 'Check your phone' : 'Waiting for payment')}</h2><p>${escapeHtml((d.action && d.action.message) || '')}</p><p class="hint">We are verifying your payment securely with the server...</p><div id="simBox"></div>`;
    if (d.simulation) simulationBox(d.payment_id);
    pollPayment(d.payment_id);
  } catch (err) {
    if (err.status === 410) return fatal(err.message, ORDER.event_slug);
    if (msg) showAlert(msg, 'error', err.message); else toast(err.message, 'error');
    setBusy(btn, false);
  }
}

// ---------------- step 5: verification ----------------
function verifyStep() {
  frame(5, `<div class="card verifying" id="verifyBox"><div class="spinner"></div><h2>Verifying payment...</h2></div>`);
}

function simulationBox(paymentId) {
  $('#simBox').innerHTML = `<div class="sim-box"><h4>🧪 Demo payment simulator</h4><p class="hint">Pretend to be the customer's phone/bank:</p>
    <div class="row-actions"><button class="btn btn-primary btn-sm" data-o="success">✓ Payment successful</button><button class="btn btn-outline-dark btn-sm" data-o="fail">✕ Payment failed</button><button class="btn btn-outline-dark btn-sm" data-o="cancel">Cancel prompt</button></div></div>`;
  $$('#simBox [data-o]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/api/payments/${paymentId}/simulate`, { method: 'POST', body: { outcome: b.dataset.o } }); }
    catch (err) { toast(err.message, 'error'); }
  }));
}

function pollPayment(paymentId) {
  let tries = 0;
  const check = async () => {
    tries++;
    try {
      const d = await api('/api/payments/' + paymentId);
      if (d.status === 'successful') { clearInterval(pollId); await loadOrder(d.order_id); return setStep(6); }
      if (['failed', 'cancelled'].includes(d.status)) {
        clearInterval(pollId);
        const box = $('#verifyBox');
        if (box) box.innerHTML = `<h2>Payment ${d.status}</h2><div class="alert alert-error">Your payment did not go through. Your tickets are still reserved for a few minutes.</div><button class="btn btn-primary" id="retryPay" type="button">Try again</button>`;
        const r = $('#retryPay'); if (r) r.addEventListener('click', () => setStep(4));
        return;
      }
    } catch (err) { /* keep polling */ }
    if (tries > 60) {
      clearInterval(pollId);
      const box = $('#verifyBox');
      if (box) box.innerHTML = '<h2>Still waiting...</h2><p>We have not received a confirmation yet. If money left your account, your tickets will appear in My Tickets automatically.</p><a class="btn btn-primary" href="/tickets.html">Go to My Tickets</a>';
    }
  };
  clearInterval(pollId);
  pollId = setInterval(check, 3000);
  check();
}

// ---------------- step 6: confirmed ----------------
function doneStep() {
  clearInterval(timerId);
  const tickets = ORDER.tickets || [];
  frame(6, `
    <div class="card receipt"><div class="check" aria-hidden="true">✓</div><h2>Order Confirmed</h2><p class="hint">Payment successful. Your digital ticket${tickets.length === 1 ? ' has' : 's have'} been generated${tickets.length ? '' : ' (they will appear shortly)'}.</p>
      <div class="receipt-rows">
        <div><span>Order</span><strong>${escapeHtml(ORDER.order_number)}</strong></div>
        <div><span>Event</span><strong>${escapeHtml(ORDER.event_title)}</strong></div>
        <div><span>Date</span><strong>${formatDate(ORDER.event_date)} ${formatTime(ORDER.event_time)}</strong></div>
        <div><span>Total paid</span><strong>${formatKSh(ORDER.total)}</strong></div>
      </div>
      <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">${tickets.map((t) => `<div class="ticket-card"><span class="ticket-code">${escapeHtml(t.ticket_code)}</span><div class="qr-box"><img src="/api/tickets/${t.id}/qr.png" alt="QR code for ticket ${escapeHtml(t.ticket_code)}" width="160" height="160"></div><p>${escapeHtml(t.attendee_name || '')}</p><a class="btn btn-primary btn-sm btn-block" href="/ticket.html?id=${t.id}">View ticket</a><a class="btn btn-outline-dark btn-sm btn-block" style="margin-top:6px" href="/api/tickets/${t.id}/pdf">Download PDF</a></div>`).join('')}</div>
      <div class="receipt-buttons" style="margin-top:16px"><a href="/tickets.html" class="btn btn-primary">My Tickets</a><a href="/events.html" class="btn btn-outline-dark">Browse more events</a></div>
    </div>`);
  history.replaceState(null, '', `/checkout.html?order=${ORDER.id}`);
}
