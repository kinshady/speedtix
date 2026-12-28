// ============================================================
// event-details.js - public event page: banner, tickets, schedule, map, policies, reviews, assistant
// ============================================================
let EV = null;      // current event payload
let countdownTimer = null;

layoutReady.then(init);

async function init() {
  const box = $('#eventDetails');
  const params = new URLSearchParams(location.search);
  const m = /^\/event\/([^/]+)/.exec(location.pathname);
  const key = m ? decodeURIComponent(m[1]) : params.get('id');
  if (!key) { box.innerHTML = errorBox('Event not found.'); return; }
  box.innerHTML = `<div class="skeleton" style="min-height:380px"></div>`;
  try {
    EV = await api('/api/events/' + encodeURIComponent(key));
    render(box, params.get('ref') || '');
  } catch (err) { box.innerHTML = errorBox(err.message) + '<p style="text-align:center"><a class="btn btn-primary" href="/events.html">Browse events</a></p>'; }
}

const stars = (n) => { const r = Math.round(Number(n) || 0); return '★'.repeat(r) + '☆'.repeat(5 - r); };

function render(box, refCode) {
  const { event: ev, ticket_types: types, sessions, images, review_summary: rs } = EV;
  document.title = `${ev.title} | SpeedTix`;
  const past = Number(ev.is_past) === 1;
  const cancelled = ev.status === 'cancelled';
  const hasPlace = ev.event_type !== 'virtual';
  const mapQuery = encodeURIComponent([ev.venue_name, ev.venue_address, ev.venue_city, 'Kenya'].filter(Boolean).join(', '));
  const srcset = eventSrcset(ev);

  box.innerHTML = `
    ${cancelled ? '<div class="alert alert-error" role="alert"><strong>This event has been cancelled.</strong> ' + escapeHtml(ev.rejected_reason || '') + '</div>' : ''}
    ${!cancelled && past ? '<div class="alert alert-info">This event has already taken place.</div>' : ''}
    ${['draft', 'pending', 'rejected', 'suspended'].includes(ev.status) ? `<div class="alert alert-info">Preview - this event is <strong>${escapeHtml(ev.status)}</strong> and not visible to the public yet.</div>` : ''}
    <div class="details-hero">
      <img src="${escapeHtml(eventImg(ev, 'large'))}" ${srcset ? `srcset="${srcset}" sizes="(max-width: 1200px) 100vw, 1150px"` : ''} alt="${escapeHtml(ev.image_alt || ev.title)}" fetchpriority="high">
      <div class="overlay">
        <span class="tag">${escapeHtml(ev.category || '')}</span> ${ev.event_kind ? `<span class="tag">${escapeHtml(ev.event_kind)}</span>` : ''} <span class="tag">${escapeHtml(ev.event_type)}</span>
        <h1>${escapeHtml(ev.title)}</h1>
        <div class="hero-actions">
          <a class="btn btn-primary" href="#buy" id="buyTop">🎟️ BUY TICKET</a>
          <button type="button" class="btn btn-ghost" id="saveBtn" aria-pressed="${EV.is_favorite}">${EV.is_favorite ? '♥ SAVED' : '♡ SAVE EVENT'}</button>
          <button type="button" class="btn btn-ghost" data-share="/event/${escapeHtml(ev.slug)}" data-title="${escapeHtml(ev.title)}">↗ SHARE</button>
        </div>
      </div>
    </div>

    <div class="details-layout">
      <div>
        <div class="info-list">
          <div class="info-item"><small>Date</small><strong>📅 ${formatDate(ev.event_date)}${ev.end_date && String(ev.end_date).slice(0, 10) !== String(ev.event_date).slice(0, 10) ? ' - ' + formatDate(ev.end_date) : ''}</strong></div>
          <div class="info-item"><small>Time</small><strong>🕒 ${formatTime(ev.event_time)}${ev.end_time ? ' - ' + formatTime(ev.end_time) : ''}</strong></div>
          <div class="info-item"><small>Venue</small><strong>📍 ${escapeHtml(ev.venue_name || ev.location || 'To be announced')}</strong></div>
          <div class="info-item"><small>Location</small><strong>${escapeHtml([ev.venue_city, ev.venue_country].filter(Boolean).join(', ') || (ev.event_type === 'virtual' ? 'Online' : '-'))}</strong></div>
          <div class="info-item"><small>Organizer</small><strong><a href="/events.html?organizer=${ev.organizer_id}">${escapeHtml(ev.organizer_org || ev.organizer_name || 'SpeedTix')}</a></strong></div>
          <div class="info-item"><small>Starting price</small><strong>${Number(ev.ticket_price) === 0 ? 'Free' : formatKSh(ev.ticket_price)}</strong></div>
        </div>
        <div id="countdownBox"></div>

        <div class="tabs-inline" role="tablist" aria-label="Event information">
          ${['about:About', 'schedule:Schedule', 'venue:Venue & map', 'policies:Policies', 'reviews:Reviews' + (rs.count ? ` (${rs.count})` : '')].map((t, i) => { const [id, label] = t.split(':'); return `<button type="button" role="tab" data-t="${id}" class="${i === 0 ? 'active' : ''}" aria-selected="${i === 0}">${label}</button>`; }).join('')}
        </div>
        <div id="tabBody"></div>

        <div class="chat">
          <h3 style="color:var(--dark);margin-bottom:8px">💬 Ask about this event</h3>
          <div class="chat-log" id="chatLog" aria-live="polite"><div class="bubble bot">Hi! Ask me about the date, venue, ticket prices, availability, schedule or refunds.</div></div>
          <form class="inline-form" id="chatForm"><div><label for="chatQ" class="sr-only">Your question</label><input id="chatQ" maxlength="300" placeholder="e.g. How much is VIP?" autocomplete="off"></div><button class="btn btn-primary" type="submit">Ask</button></form>
        </div>
      </div>

      <aside class="card purchase-card" id="buy" aria-label="Buy tickets"><h2>Get Your Tickets</h2><div id="buyBody"></div></aside>
    </div>

    <section style="margin-top:40px"><h2 class="section-title" style="text-align:left;font-size:1.4rem">You might also like</h2><div class="grid grid-3" id="similar" style="margin-top:14px"></div></section>`;

  $('#saveBtn').addEventListener('click', toggleSave);
  $$('.tabs-inline button').forEach((b) => b.addEventListener('click', () => { $$('.tabs-inline button').forEach((x) => { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', String(x === b)); }); renderTab(b.dataset.t); }));
  $('#chatForm').addEventListener('submit', ask);
  renderTab('about');
  renderBuy(refCode);
  startCountdown(ev);
  api('/api/events/recommended?limit=3').then((d) => { $('#similar').innerHTML = d.events.filter((e) => e.id !== ev.id).slice(0, 3).map(eventCardHTML).join(''); }).catch(() => {});

  function renderTab(id) {
    const body = $('#tabBody');
    if (id === 'about') {
      body.innerHTML = `<div style="white-space:pre-line">${escapeHtml(ev.description || '')}</div>
        ${images.length > 1 ? `<h3 style="margin:18px 0 8px;color:var(--dark)">Gallery</h3><div class="gallery-grid">${images.map((i) => `<img src="${escapeHtml(i.path_sm)}" data-big="${escapeHtml(i.path_lg)}" alt="${escapeHtml(i.alt_text || ev.title)}" loading="lazy" tabindex="0">`).join('')}</div>` : ''}
        ${ev.age_restriction ? `<p style="margin-top:14px"><strong>Age:</strong> ${escapeHtml(ev.age_restriction)}</p>` : ''}
        ${ev.event_type !== 'physical' && ev.virtual_url ? '<p class="help" style="margin-top:14px">🔗 The online link is shown on your ticket after purchase.</p>' : ''}`;
      $$('.gallery-grid img', body).forEach((img) => img.addEventListener('click', () => openModal({ title: ev.title, wide: true, body: `<img src="${escapeHtml(img.dataset.big)}" alt="${escapeHtml(img.alt)}" style="width:100%;border-radius:10px">`, actions: [{ label: 'Close', onClick: (m) => m.close() }] })));
    } else if (id === 'schedule') {
      body.innerHTML = sessions.length ? `<div class="sched">${sessions.map((s) => `<div class="sched-item"><time>${formatTime(s.start_time)}<br><small>${formatTime(s.end_time)}</small></time><div><strong>${escapeHtml(s.title)}</strong>${s.speaker ? `<br><small>🎤 ${escapeHtml(s.speaker)}</small>` : ''}${s.room ? `<br><small>📍 ${escapeHtml(s.room)}</small>` : ''}${s.session_date ? `<br><small>${formatDate(s.session_date)}</small>` : ''}${s.description ? `<p>${escapeHtml(s.description)}</p>` : ''}</div></div>`).join('')}</div>` : emptyBox('The organizer has not published a schedule yet.');
    } else if (id === 'venue') {
      const lat = Number(ev.latitude), lng = Number(ev.longitude);
      const hasCoords = ev.latitude !== null && ev.longitude !== null && Number.isFinite(lat) && Number.isFinite(lng);
      body.innerHTML = `${hasPlace ? `<p><strong>${escapeHtml(ev.venue_name || '')}</strong><br>${escapeHtml(ev.venue_address || '')} ${escapeHtml(ev.venue_city || '')}</p>` : '<p>This is an online event.</p>'}
        ${hasPlace && hasCoords ? `<iframe class="map-embed" title="Map of ${escapeHtml(ev.venue_name || ev.title)}" loading="lazy" src="https://www.openstreetmap.org/export/embed.html?bbox=${lng - 0.01}%2C${lat - 0.006}%2C${lng + 0.01}%2C${lat + 0.006}&layer=mapnik&marker=${lat}%2C${lng}"></iframe>` : ''}
        ${hasPlace ? `<p style="margin-top:10px"><a class="btn btn-outline-dark btn-sm" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${hasCoords ? lat + ',' + lng : mapQuery}">Open in Google Maps</a></p>` : ''}
        ${ev.parking_info ? `<h3 style="margin:14px 0 4px;color:var(--dark)">Parking</h3><p>${escapeHtml(ev.parking_info)}</p>` : ''}
        ${ev.facilities ? `<h3 style="margin:14px 0 4px;color:var(--dark)">Facilities</h3><p>${escapeHtml(ev.facilities)}</p>` : ''}
        ${ev.venue_capacity ? `<p class="hint">Venue capacity: ${Number(ev.venue_capacity).toLocaleString('en-KE')}</p>` : ''}`;
    } else if (id === 'policies') {
      body.innerHTML = `<h3 style="color:var(--dark)">Refund policy</h3><p style="white-space:pre-line">${ev.refundable ? escapeHtml(ev.refund_policy || `Refunds are available up to ${ev.refund_days_before} day(s) before the event.`) : 'This event does not allow refunds.'}</p>
        ${ev.terms ? `<h3 style="margin-top:14px;color:var(--dark)">Terms &amp; conditions</h3><p style="white-space:pre-line">${escapeHtml(ev.terms)}</p>` : ''}
        ${ev.event_rules ? `<h3 style="margin-top:14px;color:var(--dark)">Event rules</h3><p style="white-space:pre-line">${escapeHtml(ev.event_rules)}</p>` : ''}
        ${ev.contact_email || ev.contact_phone ? `<h3 style="margin-top:14px;color:var(--dark)">Contact the organizer</h3><p>${[ev.contact_email && `<a href="mailto:${escapeHtml(ev.contact_email)}">${escapeHtml(ev.contact_email)}</a>`, ev.contact_phone && escapeHtml(ev.contact_phone)].filter(Boolean).join(' &middot; ')}</p>` : ''}`;
    } else {
      renderReviews(body);
    }
  }
}

function renderReviews(body) {
  const { review_summary: rs, reviews, can_review, has_reviewed } = EV;
  const row = (l, v) => (v ? `<div>${l}: <span class="stars" aria-label="${v.toFixed(1)} out of 5">${stars(v)}</span> ${v.toFixed(1)}</div>` : '');
  body.innerHTML = `
    ${rs.count ? `<div class="card" style="margin-bottom:14px"><div style="font-size:1.6rem" class="stars">${stars(rs.overall)} <small style="color:var(--muted);font-size:.9rem">${rs.overall.toFixed(1)} from ${rs.count} review(s)</small></div>${row('Event', rs.event)}${row('Venue', rs.venue)}${row('Organization', rs.organization)}</div>` : emptyBox('No reviews yet.')}
    ${can_review ? reviewFormHTML() : has_reviewed ? '<p class="hint">Thanks - you already reviewed this event.</p>' : '<p class="hint">Only attendees who were checked in at the event can leave a review.</p>'}
    ${reviews.map((r) => `<div class="review"><strong>${escapeHtml(r.full_name)}</strong> <span class="stars">${stars(r.overall)}</span> <small>${formatDate(r.created_at)}</small>${r.comment ? `<p>${escapeHtml(r.comment)}</p>` : ''}</div>`).join('')}`;
  const form = $('#reviewForm');
  if (form) form.addEventListener('submit', submitReview);
}

function starInput(name, label) {
  return `<fieldset style="border:0;margin-bottom:8px"><legend style="font-weight:600">${label}</legend><div class="star-input">${[5, 4, 3, 2, 1].map((n) => `<input type="radio" id="${name}${n}" name="${name}" value="${n}"><label for="${name}${n}" title="${n} star${n > 1 ? 's' : ''}">★<span class="sr-only">${n} stars</span></label>`).join('')}</div></fieldset>`;
}
function reviewFormHTML() {
  return `<form id="reviewForm" class="card" style="margin-bottom:14px"><h3 style="color:var(--dark)">Rate this event</h3><div id="reviewMsg" class="alert" hidden></div>
    ${starInput('overall', 'Overall')}${starInput('event_rating', 'The event')}${starInput('venue_rating', 'The venue')}${starInput('organization_rating', 'Organization')}
    <div class="form-group"><label for="comment">Your review (optional)</label><textarea id="comment" maxlength="1000"></textarea></div>
    <button class="btn btn-primary" type="submit">Submit review</button></form>`;
}
async function submitReview(e) {
  e.preventDefault();
  const msg = $('#reviewMsg');
  const get = (n) => { const c = $(`input[name="${n}"]:checked`); return c ? Number(c.value) : 0; };
  const body = { overall: get('overall'), event_rating: get('event_rating'), venue_rating: get('venue_rating'), organization_rating: get('organization_rating'), comment: $('#comment').value.trim() };
  if (Object.values(body).slice(0, 4).some((v) => !v)) return showAlert(msg, 'error', 'Please give all four star ratings.');
  try {
    await api(`/api/events/${EV.event.id}/reviews`, { method: 'POST', body });
    toast('Thank you for your review!');
    EV = await api('/api/events/' + EV.event.id);
    renderReviews($('#tabBody'));
  } catch (err) { showAlert(msg, 'error', err.message); }
}

async function toggleSave() {
  if (!currentUser) return toast('Please log in to save events.', 'info');
  const btn = $('#saveBtn');
  try {
    await api(`/api/favorites/${EV.event.id}`, { method: EV.is_favorite ? 'DELETE' : 'POST' });
    EV.is_favorite = !EV.is_favorite;
    btn.textContent = EV.is_favorite ? '♥ SAVED' : '♡ SAVE EVENT';
    btn.setAttribute('aria-pressed', String(EV.is_favorite));
    toast(EV.is_favorite ? 'Saved to your favorites.' : 'Removed from favorites.');
  } catch (err) { toast(err.message, 'error'); }
}

async function ask(e) {
  e.preventDefault();
  const input = $('#chatQ'), log = $('#chatLog');
  const q = input.value.trim();
  if (!q) return;
  log.insertAdjacentHTML('beforeend', `<div class="bubble me">${escapeHtml(q)}</div>`);
  input.value = '';
  try {
    const d = await api(`/api/events/${EV.event.id}/ask`, { method: 'POST', body: { question: q } });
    log.insertAdjacentHTML('beforeend', `<div class="bubble bot">${escapeHtml(d.answer)}</div>`);
  } catch (err) { log.insertAdjacentHTML('beforeend', `<div class="bubble bot">${escapeHtml(err.message)}</div>`); }
  log.scrollTop = log.scrollHeight;
}

function startCountdown(ev) {
  const box = $('#countdownBox');
  if (!ev.event_date || ev.status !== 'published') return;
  const start = new Date(`${String(ev.event_date).slice(0, 10)}T${String(ev.event_time || '00:00').slice(0, 5)}:00`);
  const tick = () => {
    const ms = start - Date.now();
    if (ms <= 0) { box.innerHTML = '<p class="pill ok">Happening now or already started</p>'; clearInterval(countdownTimer); return; }
    const d = Math.floor(ms / 864e5), h = Math.floor((ms % 864e5) / 36e5), m = Math.floor((ms % 36e5) / 6e4), s = Math.floor((ms % 6e4) / 1e3);
    box.innerHTML = `<div class="countdown" role="timer" aria-label="Time until the event starts">${[[d, 'days'], [h, 'hours'], [m, 'mins'], [s, 'secs']].map(([v, l]) => `<div><b>${v}</b><small>${l}</small></div>`).join('')}</div>`;
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

// ---------------- ticket selection card ----------------
function renderBuy(refCode) {
  const { event: ev, ticket_types: types, waitlist } = EV;
  const body = $('#buyBody');
  const past = Number(ev.is_past) === 1;
  if (ev.status !== 'published' || past) { body.innerHTML = `<div class="alert alert-info">Tickets are not on sale for this event.</div>`; return; }

  if (Number(ev.has_seating)) {
    body.innerHTML = `<div class="tt-list">${types.map((t) => `<div class="tt-item ${t.on_sale ? '' : 'off'}"><div><h4>${escapeHtml(t.name)}</h4><small>${escapeHtml(t.description || '')}</small></div><div class="tt-price">${formatKSh(t.unit_price)}</div></div>`).join('')}</div>
      <p class="hint" style="margin:10px 0">This event has assigned seating. Pick your seats on the next step.</p>
      <a class="btn btn-primary btn-block" id="seatGo" href="/checkout.html?event=${ev.id}${refCode ? '&ref=' + encodeURIComponent(refCode) : ''}">Choose seats</a>`;
    $('#seatGo').addEventListener('click', (e) => { if (!currentUser) { e.preventDefault(); goLogin(); } });
    return;
  }

  const qty = {};
  const wlFor = (t) => waitlist.find((w) => w.ticket_type_id === t.id && w.status === 'notified');
  const html = types.map((t) => {
    const reserved = wlFor(t);
    const max = reserved ? Math.min(reserved.quantity, 10) : Math.min(t.max_per_attendee, t.quantity_available, 10);
    const canBuy = t.on_sale && (!t.sold_out || reserved);
    const myWait = waitlist.find((w) => w.ticket_type_id === t.id && w.status === 'waiting');
    let note = '';
    if (!t.on_sale && t.status === 'active') note = t.sales_start && new Date(String(t.sales_start).replace(' ', 'T')) > new Date() ? `Sales start ${formatDateTime(t.sales_start)}` : 'Sales have ended';
    else if (t.status !== 'active') note = 'Not on sale right now';
    return `<div class="tt-item ${canBuy ? '' : 'off'}" data-tt="${t.id}">
      <div><h4>${escapeHtml(t.name)} <span class="tag">${escapeHtml(t.access_level)}</span></h4>
        <small>${escapeHtml(t.description || '')}</small>
        ${t.sold_out && !reserved ? '<small><span class="pill bad">Sold out</span></small>' : !t.sold_out && t.quantity_available <= 10 ? `<small><span class="pill warn">Only ${t.quantity_available} left</span></small>` : ''}
        ${reserved ? `<small><span class="pill ok">Reserved for you until ${formatDateTime(reserved.expires_at)}</span></small>` : ''}
        ${t.group_min_qty ? `<small>Buy ${t.group_min_qty}+ and save ${t.group_discount_pct}% each</small>` : ''}
        ${t.dynamic_pricing ? '<small>Price rises as tickets sell</small>' : ''}
        ${note ? `<small>${escapeHtml(note)}</small>` : ''}</div>
      <div style="text-align:right"><div class="tt-price">${t.unit_price === 0 ? 'Free' : formatKSh(t.unit_price)}</div>
        ${canBuy ? `<div class="mini-qty" data-max="${max}"><button type="button" data-d="-1" aria-label="Fewer ${escapeHtml(t.name)} tickets" disabled>−</button><span aria-live="polite">0</span><button type="button" data-d="1" aria-label="More ${escapeHtml(t.name)} tickets">+</button></div>`
          : t.sold_out && t.on_sale ? (myWait ? '<span class="pill ok">On waitlist</span>' : `<button type="button" class="btn btn-outline-dark btn-sm" data-wait="${t.id}">Join waitlist</button>`) : ''}
      </div></div>`;
  }).join('');
  body.innerHTML = `<div class="tt-list">${html}</div>
    <div class="form-group" style="margin-top:14px"><label for="promo">Promo / discount code</label><input id="promo" maxlength="40" value="${escapeHtml(refCode)}" placeholder="Optional" autocomplete="off">${refCode ? '<p class="hint">Referral code applied.</p>' : ''}</div>
    <div id="buyMsg" class="alert" hidden></div>
    <div class="total-row"><span>Total:</span><strong id="grandTotal">KSh 0</strong></div>
    <button type="button" class="btn btn-primary btn-block" id="goCheckout" disabled>Buy Ticket</button>
    <p class="hint" style="margin-top:8px">Tickets are held for you while you check out.</p>`;

  const typeById = new Map(types.map((t) => [t.id, t]));
  const update = () => {
    let total = 0, units = 0;
    Object.entries(qty).forEach(([id, q]) => {
      const t = typeById.get(Number(id)); if (!q) return;
      let unit = t.unit_price;
      if (t.group_min_qty && q >= t.group_min_qty) unit = unit * (1 - t.group_discount_pct / 100);
      total += unit * q; units += q;
    });
    $('#grandTotal').textContent = formatKSh(Math.round(total * 100) / 100);
    $('#goCheckout').disabled = units === 0;
  };
  $$('.mini-qty', body).forEach((box) => {
    const id = Number(box.closest('[data-tt]').dataset.tt), max = Number(box.dataset.max);
    qty[id] = 0;
    $$('button', box).forEach((b) => b.addEventListener('click', () => {
      qty[id] = Math.max(0, Math.min(max, qty[id] + Number(b.dataset.d)));
      $('span', box).textContent = qty[id];
      $('[data-d="-1"]', box).disabled = qty[id] <= 0;
      $('[data-d="1"]', box).disabled = qty[id] >= max;
      update();
    }));
  });
  $$('[data-wait]', body).forEach((b) => b.addEventListener('click', async () => {
    if (!currentUser) return goLogin();
    try { const d = await api(`/api/events/${ev.id}/waitlist`, { method: 'POST', body: { ticket_type_id: Number(b.dataset.wait), quantity: 1 } }); toast(d.message); b.outerHTML = '<span class="pill ok">On waitlist</span>'; }
    catch (err) { toast(err.message, 'error'); }
  }));
  $('#goCheckout').addEventListener('click', async (e) => {
    const msg = $('#buyMsg');
    hideAlert(msg);
    if (!currentUser) return goLogin(msg);
    const items = Object.entries(qty).filter(([, q]) => q > 0).map(([id, q]) => ({ ticket_type_id: Number(id), quantity: q }));
    setBusy(e.currentTarget, true, 'Reserving your tickets...');
    try {
      const d = await api('/api/checkout/hold', { method: 'POST', body: { event_id: ev.id, items, promo_code: $('#promo').value.trim() } });
      window.location.href = `/checkout.html?order=${d.order.id}`;
    } catch (err) { showAlert(msg, 'error', err.message); setBusy(e.currentTarget, false); }
  });
}

function goLogin(msg) {
  const next = encodeURIComponent(`event-details.html?id=${EV.event.id}`);
  if (msg) { msg.className = 'alert alert-error'; msg.innerHTML = `Please log in to purchase a ticket. <a href="/login.html?next=${next}"><strong>Login here</strong></a>`; msg.hidden = false; }
  else window.location.href = `/login.html?next=${next}`;
}
