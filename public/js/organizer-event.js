// ============================================================
// organizer-event.js - 7-step event editor: info (+image) -> date/time -> venue -> tickets/seating -> schedule -> policies -> preview & publish
// ============================================================
const STEP_NAMES = ['Event info', 'Date & time', 'Venue', 'Tickets', 'Schedule', 'Policies', 'Preview & publish'];
const KINDS = ['Conference', 'Concert', 'Workshop', 'Festival', 'Meetup', 'Sports match', 'Exhibition', 'Party', 'Other'];
const TIMEZONES = ['Africa/Nairobi', 'Africa/Kampala', 'Africa/Dar_es_Salaam', 'Africa/Kigali', 'Africa/Addis_Ababa', 'Africa/Lagos', 'Africa/Johannesburg', 'Europe/London', 'UTC'];
const ACCESS = ['general', 'vip', 'vvip', 'corporate', 'student', 'group', 'couple', 'complimentary', 'season'];
const TEMPLATES = {
  Regular: { name: 'Regular', access_level: 'general', price: 1000, quantity: 100 },
  VIP: { name: 'VIP', access_level: 'vip', price: 3000, quantity: 50, description: 'Premium area with priority entry' },
  VVIP: { name: 'VVIP', access_level: 'vvip', price: 8000, quantity: 20, description: 'Exclusive area, hospitality included' },
  'Early Bird': { name: 'Early Bird', access_level: 'general', price: 800, quantity: 50, description: 'Limited early-bird price' },
  Student: { name: 'Student', access_level: 'student', price: 500, quantity: 50, description: 'Valid student ID required at the gate' },
  Group: { name: 'Group (5+)', access_level: 'group', price: 900, quantity: 50, group_min_qty: 5, group_discount_pct: 10, description: 'Discount when you buy 5 or more' },
  Couple: { name: 'Couple', access_level: 'couple', price: 1800, quantity: 40, max_per_attendee: 2, description: 'Entry for two people' },
  Corporate: { name: 'Corporate', access_level: 'corporate', price: 12000, quantity: 10, description: 'Table / package for companies' },
  Complimentary: { name: 'Complimentary', access_level: 'complimentary', price: 0, quantity: 20, description: 'Invitation tickets' },
  'Season Pass': { name: 'Season Pass', access_level: 'season', price: 5000, quantity: 30, description: 'Access to all sessions' }
};

const S = { id: null, E: null, step: 1, up: null, types: [], promos: [], zones: [], sessions: [], hasSeating: false };
const toLocal = (s) => (s ? String(s).replace(' ', 'T').slice(0, 16) : '');
const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
const opts = (list, sel) => list.map((o) => `<option ${o === sel ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('');

layoutReady.then(async () => {
  const root = $('#wizardRoot');
  if (!root) return;
  if (!currentUser || !['organizer', 'super_admin'].includes(currentUser.role)) { location.href = '/login.html?next=organizer.html'; return; }
  const id = new URLSearchParams(location.search).get('id');
  if (id) {
    try { S.id = Number(id); await reloadEditor(); } catch (err) { root.innerHTML = errorBox(err.message) + '<p style="text-align:center"><a class="btn btn-primary" href="/organizer.html">Back to dashboard</a></p>'; return; }
  } else {
    if (currentUser.role !== 'organizer') { location.href = '/admin.html'; return; }
    const { categories } = await api('/api/categories');
    S.E = { event: {}, categories: categories.map((c) => c.name), images: [], zones: [], ticket_types: [], promo_codes: [], sessions: [], missing: [] };
    hydrate();
  }
  render();
});

async function reloadEditor() { S.E = await api(`/api/organizer/events/${S.id}`); hydrate(); }

function hydrate() {
  const E = S.E;
  const zoned = new Set(E.zones.map((z) => z.ticket_type_id));
  S.types = E.ticket_types.map((t) => ({ id: t.id, name: t.name, description: t.description || '', price: t.price, quantity: t.quantity_total, sold: t.quantity_total - t.quantity_available, sales_start: toLocal(t.sales_start), sales_end: toLocal(t.sales_end), max_per_attendee: t.max_per_attendee, access_level: t.access_level, status: t.status, group_min_qty: t.group_min_qty || '', group_discount_pct: t.group_discount_pct || '', dynamic_threshold_pct: t.dynamic_threshold_pct || '', dynamic_increase_pct: t.dynamic_increase_pct || '', zoned: zoned.has(t.id) }));
  S.promos = E.promo_codes.map((p) => ({ id: p.id, code: p.code, kind: p.kind, discount_type: p.discount_type, discount_value: p.discount_value, min_quantity: p.min_quantity || '', max_uses: p.max_uses || '', starts_at: toLocal(p.starts_at), ends_at: toLocal(p.ends_at), status: p.status, used: p.used_count }));
  S.zones = E.zones.map((z) => ({ id: z.id, name: z.name, zone_type: z.zone_type, rows_count: z.rows_count, seats_per_row: z.seats_per_row, ticket_type_id: z.ticket_type_id, seat_count: z.seat_count, sold_count: z.sold_count }));
  S.hasSeating = !!Number(E.event.has_seating);
  S.sessions = E.sessions.map((s) => ({ id: s.id, session_date: s.session_date ? String(s.session_date).slice(0, 10) : '', title: s.title, description: s.description || '', speaker: s.speaker || '', start_time: String(s.start_time).slice(0, 5), end_time: String(s.end_time).slice(0, 5), room: s.room || '' }));
}

const put = (section, body) => api(`/api/organizer/events/${S.id}/${section}`, { method: 'PUT', body });

// ---------------- frame ----------------
function render() {
  const root = $('#wizardRoot');
  const ev = S.E.event;
  root.innerHTML = `
    <div class="dash-title"><h1>${S.id ? 'Edit event' : 'Create event'}${ev.title ? ' - ' + escapeHtml(ev.title) : ''}</h1><div>${ev.status ? statusBadge(ev.status) : ''} <a class="btn btn-outline-dark btn-sm" href="${currentUser.role === 'super_admin' ? '/admin.html#events' : '/organizer.html#events'}">&larr; Dashboard</a></div></div>
    ${ev.status === 'rejected' && ev.rejected_reason ? `<div class="alert alert-error" role="alert"><strong>Rejected:</strong> ${escapeHtml(ev.rejected_reason)}. Edit your event and publish again.</div>` : ''}
    ${['published', 'pending'].includes(ev.status) ? '<div class="alert alert-info">This event is live or waiting for approval. Changes you save appear immediately; attendees are told about date, time and venue changes.</div>' : ''}
    <div class="stepper" role="list">${STEP_NAMES.map((n, i) => `<button type="button" class="st ${i + 1 < S.step ? 'done' : ''} ${i + 1 === S.step ? 'active' : ''}" data-go="${i + 1}" role="listitem" style="border-top:0;border-left:0;border-right:0;font-family:inherit" ${S.id || i === 0 ? '' : 'disabled'} ${i + 1 === S.step ? 'aria-current="step"' : ''}><b>${i + 1}</b>${n}</button>`).join('')}</div>
    <div class="card"><div id="wzMsg" class="alert" hidden></div><div id="wzBody"></div>
      <div class="wizard-nav"><button type="button" class="btn btn-outline-dark" id="wzBack" ${S.step === 1 ? 'disabled' : ''}>&larr; Back</button>
        <div class="row-actions">${S.step < 7 ? '<button type="button" class="btn btn-outline-dark" id="wzSave">Save draft</button><button type="button" class="btn btn-primary" id="wzNext">Save &amp; continue</button>' : ''}</div></div></div>`;
  $$('[data-go]', root).forEach((b) => b.addEventListener('click', () => { if (S.id || b.dataset.go === '1') { S.step = Number(b.dataset.go); render(); } }));
  $('#wzBack', root).addEventListener('click', () => { S.step--; render(); });
  const step = STEPS_UI[S.step - 1]();
  $('#wzBody', root).innerHTML = step.html;
  step.bind($('#wzBody', root));
  const msg = $('#wzMsg', root);
  const run = async (btn, go) => {
    hideAlert(msg);
    setBusy(btn, true, 'Saving...');
    try {
      const ok = await step.save();
      if (ok === false) { setBusy(btn, false); return; }
      toast('Saved.');
      if (go) { S.step++; }
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { showAlert(msg, 'error', err.message); msg.scrollIntoView({ block: 'center', behavior: 'smooth' }); setBusy(btn, false); }
  };
  const sv = $('#wzSave', root), nx = $('#wzNext', root);
  if (sv) sv.addEventListener('click', () => run(sv, false));
  if (nx) nx.addEventListener('click', () => run(nx, true));
}
const fail = (m) => { showAlert($('#wzMsg'), 'error', m); $('#wzMsg').scrollIntoView({ block: 'center', behavior: 'smooth' }); return false; };

// ---------------- step 1: info + image ----------------
function step1() {
  const ev = S.E.event;
  const cover = S.E.images.find((i) => Number(i.is_cover));
  const gallery = S.E.images.filter((i) => !Number(i.is_cover));
  return {
    html: `
      <h2>Event information</h2>
      <div class="form-group"><label for="evTitle">Event name <span aria-hidden="true">*</span></label><input id="evTitle" maxlength="150" value="${escapeHtml(ev.title || '')}"></div>
      <div class="form-row"><div class="form-group"><label for="evCat">Category <span aria-hidden="true">*</span></label><select id="evCat"><option value="">Select category</option>${opts(S.E.categories, ev.category)}</select></div>
        <div class="form-group"><label for="evKind">Event type</label><select id="evKind"><option value="">Select type</option>${opts(KINDS, ev.event_kind)}</select></div></div>
      <div class="form-group"><label for="evDesc">Event description <span aria-hidden="true">*</span></label><textarea id="evDesc" rows="6">${escapeHtml(ev.description || '')}</textarea>
        <button class="btn btn-outline-dark btn-sm" type="button" id="aiBtn" style="margin-top:8px">✨ Write with AI</button> <span class="hint">AI suggests text - always review it.</span></div>
      <div class="form-group"><label for="evShort">Short description (shown on cards, max 300 characters)</label><input id="evShort" maxlength="300" value="${escapeHtml(ev.short_description || '')}"></div>
      <h3 style="color:var(--dark);margin:10px 0">Event image / poster <span aria-hidden="true">*</span></h3><div id="upBox"></div>
      ${S.id ? `<h3 style="color:var(--dark);margin:18px 0 8px">Gallery (optional)</h3><div class="gallery-grid">${gallery.map((g) => `<div class="img-tile"><img src="${escapeHtml(g.path_sm)}" alt="${escapeHtml(g.alt_text || '')}"><div class="tile-actions"><button type="button" data-cover="${g.id}">Make cover</button><button type="button" data-del="${g.id}">Delete</button></div></div>`).join('')}</div>
        <input type="file" id="gFile" accept="image/jpeg,image/png,image/webp" hidden><button class="btn btn-outline-dark btn-sm" type="button" id="gAdd" style="margin-top:10px">+ Add gallery image</button>` : '<p class="hint">You can add gallery images after saving this step.</p>'}`,
    bind(el) {
      S.up = new ImageUploader($('#upBox', el), { existing: cover ? { url: cover.path_md, alt: cover.alt_text } : (ev.image ? { url: ev.image, alt: ev.image_alt || '' } : null) });
      $('#aiBtn', el).addEventListener('click', () => {
        const m = openModal({ title: 'Write with AI', body: `<div class="form-group"><label for="aiTone">Tone</label><select id="aiTone"><option value="exciting">Exciting</option><option value="professional">Professional</option><option value="friendly">Friendly</option></select></div><div class="form-group"><label for="aiHl">Highlights (comma separated, optional)</label><input id="aiHl" placeholder="live DJ, food court, free parking"></div>`,
          actions: [{ label: 'Cancel', onClick: (mm) => mm.close() }, { label: 'Generate', cls: 'btn-primary', onClick: async (mm, btn) => {
            setBusy(btn, true, 'Writing...');
            try { const d = await api('/api/organizer/ai/describe', { method: 'POST', body: { name: $('#evTitle', el).value.trim(), category: $('#evCat', el).value, tone: $('#aiTone', mm.el).value, highlights: $('#aiHl', mm.el).value } }); $('#evDesc', el).value = d.description; $('#evShort', el).value = d.short_description.slice(0, 300); mm.close(); toast('Draft text added - please review it.', 'info'); }
            catch (e) { toast(e.message, 'error'); setBusy(btn, false); } } }] });
        return m;
      });
      const gf = $('#gFile', el);
      if (gf) {
        $('#gAdd', el).addEventListener('click', () => gf.click());
        gf.addEventListener('change', async () => {
          const f = gf.files[0]; gf.value = '';
          if (!f) return;
          if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return toast('Please select a JPG, PNG or WEBP image.', 'error');
          if (f.size > 5 * 1024 * 1024) return toast('Image is too large. The maximum size is 5 MB.', 'error');
          const alt = await promptDialog({ title: 'Describe this picture', label: 'Alt text (for screen readers)', confirmLabel: 'Upload', multiline: false });
          if (!alt) return;
          const fd = new FormData(); fd.append('image', f); fd.append('alt_text', alt); fd.append('kind', 'gallery');
          try { await api(`/api/organizer/events/${S.id}/image`, { method: 'POST', formData: fd }); toast('Gallery image added.'); await reloadEditor(); render(); } catch (e) { toast(e.message, 'error'); }
        });
        $$('[data-del]', el).forEach((b) => b.addEventListener('click', async () => { if (!(await confirmDialog({ title: 'Delete image?', message: 'This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return; try { await api(`/api/organizer/events/${S.id}/images/${b.dataset.del}`, { method: 'DELETE' }); await reloadEditor(); render(); } catch (e) { toast(e.message, 'error'); } }));
        $$('[data-cover]', el).forEach((b) => b.addEventListener('click', async () => { try { await api(`/api/organizer/events/${S.id}/images/${b.dataset.cover}/cover`, { method: 'PUT', body: {} }); await reloadEditor(); render(); } catch (e) { toast(e.message, 'error'); } }));
      }
    },
    async save() {
      const el = $('#wzBody');
      const title = $('#evTitle', el).value.trim(), category = $('#evCat', el).value, desc = $('#evDesc', el).value.trim();
      if (title.length < 3) return fail('Event name must be at least 3 characters.');
      if (!category) return fail('Please choose a category.');
      if (desc.length < 20) return fail('Please write a description of at least 20 characters.');
      if (!S.up.validate()) return fail(S.up.hasImage ? 'Please describe the image (alt text).' : 'Please select an event image.');
      const kind = $('#evKind', el).value;
      if (!S.id) {
        const r = await api('/api/organizer/events', { method: 'POST', body: { title, category, event_kind: kind, description: desc } });
        S.id = r.id; history.replaceState(null, '', `/organizer-event.html?id=${S.id}`);
      }
      await put('info', { title, description: desc, short_description: $('#evShort', el).value.trim(), category, event_kind: kind, image_alt: S.up.altText });
      const cover = (S.E.images || []).find((i) => Number(i.is_cover));
      if (S.up.removed && cover && !S.up.hasNewImage) await api(`/api/organizer/events/${S.id}/images/${cover.id}`, { method: 'DELETE' });
      if (S.up.hasNewImage) await S.up.upload(`/api/organizer/events/${S.id}/image`);
      await reloadEditor();
      return true;
    }
  };
}

// ---------------- step 2: date & time ----------------
function step2() {
  const ev = S.E.event;
  const d = (v) => (v ? String(v).slice(0, 10) : '');
  const t = (v) => (v ? String(v).slice(0, 5) : '');
  const rule = String(ev.recurrence_rule || '');
  return {
    html: `<h2>Date &amp; time</h2>
      <div class="form-row"><div class="form-group"><label for="dStart">Start date *</label><input type="date" id="dStart" value="${d(ev.event_date)}" min="${todayISO()}"></div><div class="form-group"><label for="tStart">Start time *</label><input type="time" id="tStart" value="${t(ev.event_time)}"></div></div>
      <div class="form-row"><div class="form-group"><label for="dEnd">End date *</label><input type="date" id="dEnd" value="${d(ev.end_date || ev.event_date)}"></div><div class="form-group"><label for="tEnd">End time *</label><input type="time" id="tEnd" value="${t(ev.end_time)}"></div></div>
      <div class="form-group"><label for="tz">Time zone</label><select id="tz">${opts(TIMEZONES, ev.timezone || 'Africa/Nairobi')}</select></div>
      <label class="check"><input type="checkbox" id="rec" ${Number(ev.is_recurring) ? 'checked' : ''}> This is a recurring event</label>
      <div id="recBox" class="form-row" style="margin-top:10px"><div class="form-group"><label for="recRule">Repeats</label><select id="recRule"><option value="daily" ${rule.startsWith('daily') ? 'selected' : ''}>Daily</option><option value="weekly" ${rule.startsWith('weekly') ? 'selected' : ''}>Weekly</option><option value="monthly" ${rule.startsWith('monthly') ? 'selected' : ''}>Monthly</option></select></div><div class="form-group"><label for="recUntil">Until (optional)</label><input type="date" id="recUntil" value="${escapeHtml(rule.split('|')[1] || '')}"></div></div>
      <p class="hint">Recurring details are shown on the event page; create each occurrence as its own event if tickets differ.</p>`,
    bind(el) {
      const tg = () => { $('#recBox', el).hidden = !$('#rec', el).checked; }; $('#rec', el).addEventListener('change', tg); tg();
      $('#dStart', el).addEventListener('change', () => { if (!$('#dEnd', el).value || $('#dEnd', el).value < $('#dStart', el).value) $('#dEnd', el).value = $('#dStart', el).value; });
    },
    async save() {
      const el = $('#wzBody');
      const b = { event_date: $('#dStart', el).value, end_date: $('#dEnd', el).value, event_time: $('#tStart', el).value, end_time: $('#tEnd', el).value, timezone: $('#tz', el).value, is_recurring: $('#rec', el).checked };
      if (!b.event_date || !b.event_time || !b.end_date || !b.end_time) return fail('Please fill in the start and end date and time.');
      if (b.end_date < b.event_date) return fail('The end date cannot be before the start date.');
      if (b.end_date === b.event_date && b.end_time <= b.event_time) return fail('The end time must be after the start time on the same day.');
      if (b.is_recurring) b.recurrence_rule = $('#recRule', el).value + ($('#recUntil', el).value ? '|' + $('#recUntil', el).value : '');
      await put('datetime', b);
      await reloadEditor();
      return true;
    }
  };
}

// ---------------- step 3: venue ----------------
function step3() {
  const ev = S.E.event, v = S.E.venue || {};
  return {
    html: `<h2>Venue</h2>
      <fieldset style="border:0;margin-bottom:12px"><legend style="font-weight:600;color:var(--dark)">This event is</legend><div class="row-actions">${['physical', 'virtual', 'hybrid'].map((t) => `<label class="check pay-method" style="padding:8px 16px"><input type="radio" name="etype" value="${t}" ${(ev.event_type || 'physical') === t ? 'checked' : ''}> ${t[0].toUpperCase() + t.slice(1)}</label>`).join('')}</div></fieldset>
      <div id="physBox"><div class="form-group"><label for="vName">Venue name *</label><input id="vName" maxlength="200" value="${escapeHtml(v.name || '')}"></div>
        <div class="form-group"><label for="vAddr">Address *</label><input id="vAddr" maxlength="255" value="${escapeHtml(v.address || '')}"></div>
        <div class="form-row-3"><div class="form-group"><label for="vCity">City *</label><input id="vCity" value="${escapeHtml(v.city || '')}"></div><div class="form-group"><label for="vCountry">Country</label><input id="vCountry" value="${escapeHtml(v.country || 'Kenya')}"></div><div class="form-group"><label for="vCap">Event capacity</label><input id="vCap" type="number" min="1" value="${v.capacity || ''}"></div></div>
        <div class="form-row"><div class="form-group"><label for="vLat">Map latitude</label><input id="vLat" type="number" step="any" value="${v.latitude ?? ''}"></div><div class="form-group"><label for="vLng">Map longitude</label><input id="vLng" type="number" step="any" value="${v.longitude ?? ''}"></div></div>
        <button class="btn btn-outline-dark btn-sm" type="button" id="geo">📍 Use my current location</button> <span class="hint">Or paste coordinates from Google Maps (right-click &rarr; copy coordinates).</span>
        <div id="mapPrev" style="margin-top:10px"></div>
        <div class="form-group" style="margin-top:12px"><label for="vPark">Parking information</label><textarea id="vPark" rows="2">${escapeHtml(v.parking_info || '')}</textarea></div>
        <div class="form-group"><label for="vFac">Venue facilities</label><textarea id="vFac" rows="2" placeholder="Toilets, wheelchair access, food court, Wi-Fi...">${escapeHtml(v.facilities || '')}</textarea></div></div>
      <div id="virtBox" class="form-group"><label for="vUrl">Online event link * (Zoom, Google Meet, YouTube...)</label><input id="vUrl" type="url" placeholder="https://" value="${escapeHtml(ev.virtual_url || '')}"><p class="hint">Only ticket holders see this link after purchase.</p></div>`,
    bind(el) {
      const tg = () => { const t = $('input[name=etype]:checked', el).value; $('#physBox', el).hidden = t === 'virtual'; $('#virtBox', el).hidden = t === 'physical'; };
      $$('input[name=etype]', el).forEach((r) => r.addEventListener('change', tg)); tg();
      const prev = () => { const lat = Number($('#vLat', el).value), lng = Number($('#vLng', el).value); $('#mapPrev', el).innerHTML = $('#vLat', el).value && $('#vLng', el).value && Number.isFinite(lat) && Number.isFinite(lng) ? `<iframe class="map-embed" title="Map preview" loading="lazy" src="https://www.openstreetmap.org/export/embed.html?bbox=${lng - 0.01}%2C${lat - 0.006}%2C${lng + 0.01}%2C${lat + 0.006}&layer=mapnik&marker=${lat}%2C${lng}"></iframe>` : ''; };
      $('#vLat', el).addEventListener('change', prev); $('#vLng', el).addEventListener('change', prev); prev();
      $('#geo', el).addEventListener('click', () => { if (!navigator.geolocation) return toast('Location is not available in this browser.', 'error'); navigator.geolocation.getCurrentPosition((p) => { $('#vLat', el).value = p.coords.latitude.toFixed(6); $('#vLng', el).value = p.coords.longitude.toFixed(6); prev(); }, () => toast('Could not get your location.', 'error')); });
    },
    async save() {
      const el = $('#wzBody');
      const type = $('input[name=etype]:checked', el).value;
      const b = { event_type: type, venue_name: $('#vName', el).value.trim(), address: $('#vAddr', el).value.trim(), city: $('#vCity', el).value.trim(), country: $('#vCountry', el).value.trim(), capacity: $('#vCap', el).value, latitude: $('#vLat', el).value, longitude: $('#vLng', el).value, parking_info: $('#vPark', el).value.trim(), facilities: $('#vFac', el).value.trim(), virtual_url: $('#vUrl', el).value.trim() };
      if (type !== 'virtual' && (!b.venue_name || !b.address || !b.city)) return fail('Please enter the venue name, address and city.');
      if (type !== 'physical' && !/^https?:\/\//i.test(b.virtual_url)) return fail('Please enter the online event link (starting with https://).');
      await put('venue', b);
      await reloadEditor();
      return true;
    }
  };
}

// ---------------- step 4: tickets, promo codes, seating ----------------
const ttItem = (t, i) => `<div class="repeater-item" data-i="${i}" data-r="types"><button type="button" class="remove" data-rm="types" aria-label="Remove ticket type">&times;</button><h4>${escapeHtml(t.name || 'New ticket')} ${t.sold ? `<span class="pill info">${t.sold} sold/held</span>` : ''}</h4>
  <div class="form-row"><div class="form-group"><label>Ticket name *</label><input data-k="name" value="${escapeHtml(t.name)}"></div><div class="form-group"><label>Access level</label><select data-k="access_level">${opts(ACCESS, t.access_level)}</select></div></div>
  <div class="form-group"><label>Description</label><input data-k="description" maxlength="500" value="${escapeHtml(t.description)}"></div>
  <div class="form-row-3"><div class="form-group"><label>Price (KSh) *</label><input type="number" min="0" step="1" data-k="price" value="${t.price}"></div>
    <div class="form-group"><label>Quantity *</label><input type="number" min="1" data-k="quantity" value="${t.quantity}" ${t.zoned ? 'disabled title="Set by seating zones"' : ''}>${t.zoned ? '<p class="hint">Set by seating</p>' : ''}</div>
    <div class="form-group"><label>Max per attendee</label><input type="number" min="1" max="50" data-k="max_per_attendee" value="${t.max_per_attendee}"></div></div>
  <div class="form-row"><div class="form-group"><label>Sales start</label><input type="datetime-local" data-k="sales_start" value="${t.sales_start}"></div><div class="form-group"><label>Sales end</label><input type="datetime-local" data-k="sales_end" value="${t.sales_end}"></div></div>
  <div class="form-group"><label>Status</label><select data-k="status"><option value="active" ${t.status === 'active' ? 'selected' : ''}>Active (on sale)</option><option value="paused" ${t.status === 'paused' ? 'selected' : ''}>Paused</option></select></div>
  <details><summary style="cursor:pointer;font-weight:600;color:var(--dark)">Group discount &amp; dynamic pricing</summary><div class="form-row-3" style="margin-top:10px"><div class="form-group"><label>Group size (min tickets)</label><input type="number" min="2" data-k="group_min_qty" value="${t.group_min_qty}"></div><div class="form-group"><label>Group discount %</label><input type="number" min="1" max="90" data-k="group_discount_pct" value="${t.group_discount_pct}"></div><div></div></div>
    <div class="form-row-3"><div class="form-group"><label>Raise price once % sold reaches</label><input type="number" min="1" max="100" data-k="dynamic_threshold_pct" value="${t.dynamic_threshold_pct}"></div><div class="form-group"><label>Raise price by %</label><input type="number" min="1" max="200" data-k="dynamic_increase_pct" value="${t.dynamic_increase_pct}"></div><div></div></div></details></div>`;

const promoItem = (p, i) => `<div class="repeater-item" data-i="${i}" data-r="promos"><button type="button" class="remove" data-rm="promos" aria-label="Remove promo code">&times;</button><h4>${escapeHtml(p.code || 'New code')} ${p.used ? `<span class="pill info">used ${p.used}x</span>` : ''}</h4>
  <div class="form-row-3"><div class="form-group"><label>Code *</label><input data-k="code" maxlength="40" value="${escapeHtml(p.code)}" style="text-transform:uppercase"></div><div class="form-group"><label>Kind</label><select data-k="kind">${['promo', 'discount', 'referral', 'group', 'flash'].map((k) => `<option ${k === p.kind ? 'selected' : ''}>${k}</option>`).join('')}</select></div><div class="form-group"><label>Status</label><select data-k="status"><option ${p.status === 'active' ? 'selected' : ''}>active</option><option ${p.status === 'inactive' ? 'selected' : ''}>inactive</option></select></div></div>
  <div class="form-row-3"><div class="form-group"><label>Discount type</label><select data-k="discount_type"><option value="percent" ${p.discount_type === 'percent' ? 'selected' : ''}>Percent (%)</option><option value="fixed" ${p.discount_type === 'fixed' ? 'selected' : ''}>Fixed (KSh)</option></select></div><div class="form-group"><label>Value *</label><input type="number" min="1" step="any" data-k="discount_value" value="${p.discount_value}"></div><div class="form-group"><label>Min tickets (group)</label><input type="number" min="1" data-k="min_quantity" value="${p.min_quantity}"></div></div>
  <div class="form-row-3"><div class="form-group"><label>Max uses</label><input type="number" min="1" data-k="max_uses" value="${p.max_uses}"></div><div class="form-group"><label>Starts (flash sale)</label><input type="datetime-local" data-k="starts_at" value="${p.starts_at}"></div><div class="form-group"><label>Ends</label><input type="datetime-local" data-k="ends_at" value="${p.ends_at}"></div></div></div>`;

const zoneItem = (z, i) => `<div class="repeater-item" data-i="${i}" data-r="zones"><button type="button" class="remove" data-rm="zones" aria-label="Remove zone">&times;</button><h4>${escapeHtml(z.name || 'New zone')}</h4>
  <div class="form-row-3"><div class="form-group"><label>Zone name *</label><input data-k="name" value="${escapeHtml(z.name)}"></div><div class="form-group"><label>Type</label><select data-k="zone_type">${['regular', 'vip', 'table'].map((k) => `<option ${k === z.zone_type ? 'selected' : ''}>${k}</option>`).join('')}</select></div><div class="form-group"><label>Ticket type *</label><select data-k="ticket_type_id"><option value="">Select</option>${S.types.filter((t) => t.id).map((t) => `<option value="${t.id}" ${Number(z.ticket_type_id) === t.id ? 'selected' : ''}>${escapeHtml(t.name)} - ${formatKSh(t.price)}</option>`).join('')}</select></div></div>
  <div class="form-row"><div class="form-group"><label>${z.zone_type === 'table' ? 'Number of tables' : 'Rows'} *</label><input type="number" min="1" max="60" data-k="rows_count" value="${z.rows_count}"></div><div class="form-group"><label>${z.zone_type === 'table' ? 'Seats per table' : 'Seats per row'} *</label><input type="number" min="1" max="100" data-k="seats_per_row" value="${z.seats_per_row}"></div></div>
  <p class="hint">${Number(z.rows_count) * Number(z.seats_per_row) || 0} seats${z.sold_count ? ` - ${z.sold_count} sold` : ''}</p></div>`;

function bindRepeaters(el) {
  const arrays = { types: S.types, promos: S.promos, zones: S.zones };
  // remove handlers from a previous render (this function runs again after every redraw of the step)
  if (el._rep) { el.removeEventListener('input', el._rep.sync); el.removeEventListener('change', el._rep.sync); el.removeEventListener('click', el._rep.click); }
  const sync = (e) => {
    const item = e.target.closest('[data-i]');
    if (!item || !e.target.dataset.k) return;
    arrays[item.dataset.r][Number(item.dataset.i)][e.target.dataset.k] = e.target.value;
  };
  const click = (e) => {
    const rm = e.target.closest('[data-rm]');
    if (!rm) return;
    arrays[rm.dataset.rm].splice(Number(rm.closest('[data-i]').dataset.i), 1);
    rerenderStep4();
  };
  el._rep = { sync, click };
  el.addEventListener('input', sync);
  el.addEventListener('change', sync);
  el.addEventListener('click', click);
}
function rerenderStep4() { const body = $('#wzBody'); const s = step4(); body.innerHTML = s.html; s.bind(body); STEP4_CURRENT = s; }
let STEP4_CURRENT = null;

function step4() {
  const draw = () => {
    const sold = S.zones.some((z) => z.sold_count);
    return `<h2>Tickets</h2>
      <p class="hint">Create one or more ticket types. Overselling is prevented automatically.</p>
      <div class="toolbar"><label for="ttAdd" class="sr-only">Add a ticket type</label><select id="ttAdd"><option value="">+ Add a ticket type...</option>${Object.keys(TEMPLATES).map((k) => `<option>${k}</option>`).join('')}<option>Custom</option></select></div>
      <div id="ttList">${S.types.map(ttItem).join('') || '<p class="hint">No ticket types yet - add at least one.</p>'}</div>
      <h3 style="color:var(--dark);margin:20px 0 6px">Promo, discount, referral &amp; flash-sale codes</h3>
      <button class="btn btn-outline-dark btn-sm" type="button" id="promoAdd">+ Add code</button><div id="promoList" style="margin-top:10px">${S.promos.map(promoItem).join('')}</div>
      <h3 style="color:var(--dark);margin:20px 0 6px">Seating (optional)</h3>
      <label class="check"><input type="checkbox" id="seatOn" ${S.hasSeating ? 'checked' : ''}> This event uses assigned seating (attendees pick their seats at checkout)</label>
      <div id="seatBox" ${S.hasSeating ? '' : 'hidden'} style="margin-top:12px">
        <p class="hint">First save your ticket types (the button below), then add zones and link each to a ticket type. Seats are created automatically. Held seats are released automatically when checkout expires.</p>
        <button class="btn btn-outline-dark btn-sm" type="button" id="zoneAdd">+ Add seating zone</button><div id="zoneList" style="margin-top:10px">${S.zones.map(zoneItem).join('')}</div>
        ${sold ? '<div class="alert alert-info">Seats have been sold, so zones can no longer be changed.</div>' : ''}
        <div class="row-actions" style="margin-top:10px"><button class="btn btn-primary btn-sm" type="button" id="seatSave">Save seating</button>${S.zones.length && S.zones.every((z) => z.id) ? '<button class="btn btn-outline-dark btn-sm" type="button" id="seatBlock">Block / unblock seats</button>' : ''}</div></div>`;
  };
  return {
    html: draw(),
    bind(el) {
      bindRepeaters($('#ttList', el).parentNode);
      $('#ttAdd', el).addEventListener('change', (e) => {
        const k = e.target.value; if (!k) return;
        const tpl = TEMPLATES[k] || { name: '', access_level: 'general', price: 1000, quantity: 100 };
        S.types.push({ id: null, name: tpl.name, description: tpl.description || '', price: tpl.price, quantity: tpl.quantity, sold: 0, sales_start: '', sales_end: '', max_per_attendee: tpl.max_per_attendee || 10, access_level: tpl.access_level, status: 'active', group_min_qty: tpl.group_min_qty || '', group_discount_pct: tpl.group_discount_pct || '', dynamic_threshold_pct: '', dynamic_increase_pct: '', zoned: false });
        rerenderStep4();
      });
      $('#promoAdd', el).addEventListener('click', () => { S.promos.push({ id: null, code: '', kind: 'promo', discount_type: 'percent', discount_value: 10, min_quantity: '', max_uses: '', starts_at: '', ends_at: '', status: 'active', used: 0 }); rerenderStep4(); });
      $('#seatOn', el).addEventListener('change', (e) => { S.hasSeating = e.target.checked; $('#seatBox', el).hidden = !S.hasSeating; });
      $('#zoneAdd', el).addEventListener('click', () => { if (S.types.some((t) => !t.id)) return toast('Save your ticket types first, then add zones.', 'info'); if (!S.types.length) return toast('Add a ticket type first.', 'info'); S.zones.push({ id: null, name: '', zone_type: 'regular', rows_count: 10, seats_per_row: 10, ticket_type_id: S.types[0].id, seat_count: 0, sold_count: 0 }); rerenderStep4(); });
      $('#seatSave', el).addEventListener('click', async (e) => {
        setBusy(e.currentTarget, true, 'Saving...');
        try {
          await put('seating', { has_seating: S.hasSeating, zones: S.zones.map((z) => ({ name: z.name, zone_type: z.zone_type, rows_count: num(z.rows_count), seats_per_row: num(z.seats_per_row), ticket_type_id: num(z.ticket_type_id) })) });
          await reloadEditor(); toast('Seating saved.'); rerenderStep4();
        } catch (er) { showAlert($('#wzMsg'), 'error', er.message); setBusy(e.currentTarget, false); }
      });
      const sb = $('#seatBlock', el);
      if (sb) sb.addEventListener('click', blockSeatsModal);
    },
    async save() {
      if (!S.types.length) return fail('Add at least one ticket type.');
      for (const t of S.types) { if (!String(t.name).trim()) return fail('Every ticket type needs a name.'); if (t.price === '' || Number(t.price) < 0) return fail(`"${t.name}": enter a valid price.`); if (!t.zoned && (!Number(t.quantity) || Number(t.quantity) < 1)) return fail(`"${t.name}": quantity must be at least 1.`); }
      const body = {
        ticket_types: S.types.map((t) => ({ id: t.id, name: t.name, description: t.description, price: num(t.price), quantity: num(t.quantity), max_per_attendee: num(t.max_per_attendee) || 10, access_level: t.access_level, status: t.status, sales_start: t.sales_start, sales_end: t.sales_end, group_min_qty: num(t.group_min_qty), group_discount_pct: num(t.group_discount_pct), dynamic_threshold_pct: num(t.dynamic_threshold_pct), dynamic_increase_pct: num(t.dynamic_increase_pct) })),
        promo_codes: S.promos.map((p) => ({ id: p.id, code: p.code, kind: p.kind, discount_type: p.discount_type, discount_value: num(p.discount_value), min_quantity: num(p.min_quantity), max_uses: num(p.max_uses), starts_at: p.starts_at, ends_at: p.ends_at, status: p.status }))
      };
      await put('tickets', body);
      await reloadEditor();
      return true;
    }
  };
}

async function blockSeatsModal() {
  const d = await api(`/api/organizer/events/${S.id}/seats`);
  const pick = new Set();
  const byZone = new Map();
  d.seats.forEach((s) => { if (!byZone.has(s.zone_id)) byZone.set(s.zone_id, []); byZone.get(s.zone_id).push(s); });
  const html = S.zones.map((z) => { const rows = new Map(); (byZone.get(z.id) || []).forEach((s) => { if (!rows.has(s.row_label)) rows.set(s.row_label, []); rows.get(s.row_label).push(s); }); return `<div class="seat-zone"><h4>${escapeHtml(z.name)}</h4><div class="seat-map">${[...rows].map(([r, seats]) => `<div class="seat-row"><span class="rl">${escapeHtml(r)}</span>${seats.map((s) => `<button type="button" class="seat ${s.status}" data-id="${s.id}" data-st="${s.status}" ${s.status === 'sold' ? 'disabled' : ''} aria-label="Seat ${escapeHtml(s.label)} ${s.status}">${s.seat_number}</button>`).join('')}</div>`).join('')}</div></div>`; }).join('');
  openModal({ title: 'Block / unblock seats', wide: true, body: `<p class="hint">Click available seats to block them (hold back for guests), or blocked seats to release them. Sold seats cannot be changed.</p>${html}`,
    actions: [{ label: 'Cancel', onClick: (m) => m.close() }, { label: 'Apply changes', cls: 'btn-primary', onClick: async (m) => {
      const toBlock = [...pick].filter((id) => $(`[data-id="${id}"]`, m.el).dataset.st === 'available');
      const toFree = [...pick].filter((id) => $(`[data-id="${id}"]`, m.el).dataset.st === 'blocked');
      try { if (toBlock.length) await api(`/api/organizer/events/${S.id}/seats/block`, { method: 'PUT', body: { seat_ids: toBlock, blocked: true } }); if (toFree.length) await api(`/api/organizer/events/${S.id}/seats/block`, { method: 'PUT', body: { seat_ids: toFree, blocked: false } }); toast('Seats updated.'); m.close(); await reloadEditor(); rerenderStep4(); } catch (e) { toast(e.message, 'error'); } } }],
    onClose: null });
  $$('.modal .seat').forEach((b) => b.addEventListener('click', () => { const id = Number(b.dataset.id); if (pick.has(id)) { pick.delete(id); b.classList.remove('pick'); } else { pick.add(id); b.classList.add('pick'); } }));
}

// ---------------- step 5: schedule ----------------
const sessItem = (s, i) => `<div class="repeater-item" data-i="${i}" data-r="sessions"><button type="button" class="remove" data-rm="sessions" aria-label="Remove session">&times;</button><h4>${escapeHtml(s.title || 'New session')}</h4>
  <div class="form-row"><div class="form-group"><label>Session title *</label><input data-k="title" value="${escapeHtml(s.title)}"></div><div class="form-group"><label>Speaker</label><input data-k="speaker" value="${escapeHtml(s.speaker)}"></div></div>
  <div class="form-row-3"><div class="form-group"><label>Date</label><input type="date" data-k="session_date" value="${s.session_date}"></div><div class="form-group"><label>Start *</label><input type="time" data-k="start_time" value="${s.start_time}"></div><div class="form-group"><label>End *</label><input type="time" data-k="end_time" value="${s.end_time}"></div></div>
  <div class="form-row"><div class="form-group"><label>Room / location</label><input data-k="room" value="${escapeHtml(s.room)}"></div><div class="form-group"><label>Description</label><input data-k="description" value="${escapeHtml(s.description)}"></div></div></div>`;
function step5() {
  return {
    html: `<h2>Event schedule</h2><p class="hint">Add the sessions of your programme (optional). Example: 09:00 Opening ceremony, 10:00 Main session...</p><button class="btn btn-outline-dark btn-sm" type="button" id="sessAdd">+ Add session</button><div id="sessList" style="margin-top:10px">${S.sessions.map(sessItem).join('')}</div>`,
    bind(el) {
      const list = $('#sessList', el);
      const redraw = () => { list.innerHTML = S.sessions.map(sessItem).join(''); };
      list.addEventListener('input', (e) => { const it = e.target.closest('[data-i]'); if (it && e.target.dataset.k) S.sessions[Number(it.dataset.i)][e.target.dataset.k] = e.target.value; });
      list.addEventListener('click', (e) => { const rm = e.target.closest('[data-rm]'); if (rm) { S.sessions.splice(Number(rm.closest('[data-i]').dataset.i), 1); redraw(); } });
      $('#sessAdd', el).addEventListener('click', () => { S.sessions.push({ id: null, session_date: String(S.E.event.event_date || '').slice(0, 10), title: '', description: '', speaker: '', start_time: '09:00', end_time: '10:00', room: '' }); redraw(); });
    },
    async save() {
      for (const s of S.sessions) { if (!s.title.trim()) return fail('Every session needs a title.'); if (!s.start_time || !s.end_time || s.end_time <= s.start_time) return fail(`"${s.title}": the end time must be after the start time.`); }
      await put('schedule', { sessions: S.sessions });
      await reloadEditor();
      return true;
    }
  };
}

// ---------------- step 6: policies ----------------
function step6() {
  const ev = S.E.event;
  return {
    html: `<h2>Policies &amp; contact</h2>
      <label class="check"><input type="checkbox" id="refOn" ${Number(ev.refundable ?? 1) ? 'checked' : ''}> Allow refunds</label>
      <div id="refBox" style="margin-top:10px"><div class="form-row"><div class="form-group"><label for="refDays">Refunds allowed until (days before the event)</label><input type="number" id="refDays" min="0" max="365" value="${ev.refund_days_before ?? 7}"></div></div>
        <div class="form-group"><label for="refPol">Refund policy *</label><textarea id="refPol" rows="3">${escapeHtml(ev.refund_policy || '')}</textarea></div></div>
      <div class="form-group"><label for="terms">Terms and conditions</label><textarea id="terms" rows="4">${escapeHtml(ev.terms || '')}</textarea></div>
      <div class="form-group"><label for="rules">Event rules</label><textarea id="rules" rows="3" placeholder="No outside food, no weapons...">${escapeHtml(ev.event_rules || '')}</textarea></div>
      <div class="form-group"><label for="age">Age restrictions</label><input id="age" placeholder="e.g. 18+ only, or Family friendly" value="${escapeHtml(ev.age_restriction || '')}"></div>
      <div class="form-row"><div class="form-group"><label for="cEmail">Contact email</label><input id="cEmail" type="email" value="${escapeHtml(ev.contact_email || '')}"></div><div class="form-group"><label for="cPhone">Contact phone</label><input id="cPhone" value="${escapeHtml(ev.contact_phone || '')}"></div></div>`,
    bind(el) { const tg = () => { $('#refBox', el).hidden = !$('#refOn', el).checked; }; $('#refOn', el).addEventListener('change', tg); tg(); },
    async save() {
      const el = $('#wzBody');
      const refundable = $('#refOn', el).checked;
      if (refundable && !$('#refPol', el).value.trim()) return fail('Please write your refund policy.');
      if (!$('#cEmail', el).value.trim() && !$('#cPhone', el).value.trim()) return fail('Please add a contact email or phone number.');
      await put('policies', { refundable, refund_days_before: num($('#refDays', el).value) ?? 7, refund_policy: $('#refPol', el).value.trim(), terms: $('#terms', el).value.trim(), event_rules: $('#rules', el).value.trim(), age_restriction: $('#age', el).value.trim(), contact_email: $('#cEmail', el).value.trim(), contact_phone: $('#cPhone', el).value.trim() });
      await reloadEditor();
      return true;
    }
  };
}

// ---------------- step 7: preview & publish ----------------
function step7() {
  const E = S.E, ev = E.event, v = E.venue || {};
  const missing = E.missing || [];
  const checks = ['Event name', 'Description', 'Category', 'Date & time', 'Venue', 'At least one ticket type', 'Event image', 'Contact information', 'Refund policy'];
  const canPublish = missing.length === 0 && ['draft', 'rejected'].includes(ev.status);
  return {
    html: `<h2>Preview &amp; publish</h2>
      <ul class="checklist" aria-label="Publishing checklist">${checks.map((c) => `<li class="${missing.includes(c) || (c === 'A future date') ? 'miss' : ''}">${c}</li>`).join('')}${missing.includes('A future date') ? '<li class="miss">A future date</li>' : ''}${missing.includes('Online event link') ? '<li class="miss">Online event link</li>' : ''}</ul>
      ${missing.length ? `<div class="alert alert-error" role="alert">Complete the missing items before publishing: ${escapeHtml(missing.join(', '))}.</div>` : '<div class="alert alert-success">Everything is ready.</div>'}
      <div class="preview-box">
        <div class="details-hero" style="height:260px"><img src="${escapeHtml(ev.image_lg || ev.image || PLACEHOLDER_IMG)}" alt="${escapeHtml(ev.image_alt || ev.title || '')}"><div class="overlay"><span class="tag">${escapeHtml(ev.category || '')}</span><h1>${escapeHtml(ev.title || 'Untitled event')}</h1></div></div>
        <p style="white-space:pre-line">${escapeHtml(ev.description || '')}</p>
        <div class="info-list"><div class="info-item"><small>Date</small><strong>${ev.event_date ? formatDate(ev.event_date) + (ev.end_date && String(ev.end_date).slice(0, 10) !== String(ev.event_date).slice(0, 10) ? ' - ' + formatDate(ev.end_date) : '') : '-'}</strong></div><div class="info-item"><small>Time</small><strong>${ev.event_time ? formatTime(ev.event_time) + ' - ' + formatTime(ev.end_time) : '-'}</strong></div><div class="info-item"><small>Venue</small><strong>${escapeHtml(v.name || ev.location || (ev.event_type === 'virtual' ? 'Online' : '-'))}</strong></div><div class="info-item"><small>Format</small><strong>${escapeHtml(ev.event_type || '-')}</strong></div></div>
        <h3 style="color:var(--dark)">Tickets</h3>${tableHTML([{ label: 'Ticket', key: 'name' }, { label: 'Price', html: (t) => formatKSh(t.price) }, { label: 'Quantity', key: 'quantity_total' }, { label: 'Status', html: (t) => statusBadge(t.status) }], E.ticket_types, 'No tickets yet.')}
        ${E.sessions.length ? `<h3 style="color:var(--dark);margin-top:14px">Schedule</h3><div class="sched">${E.sessions.map((s) => `<div class="sched-item"><time>${formatTime(s.start_time)}</time><div><strong>${escapeHtml(s.title)}</strong>${s.speaker ? `<br><small>${escapeHtml(s.speaker)}</small>` : ''}</div></div>`).join('')}</div>` : ''}
        <h3 style="color:var(--dark);margin-top:14px">Policies</h3><p><strong>Refunds:</strong> ${Number(ev.refundable) ? escapeHtml(ev.refund_policy || '') + ` (up to ${ev.refund_days_before} day(s) before)` : 'Not allowed'}</p>${ev.terms ? `<p><strong>Terms:</strong> ${escapeHtml(ev.terms)}</p>` : ''}
      </div>
      <div class="row-actions" style="margin-top:18px">
        <button class="btn btn-outline-dark" type="button" id="pvDraft">Save Draft</button>
        <a class="btn btn-outline-dark" href="/event/${escapeHtml(ev.slug || '')}" target="_blank" rel="noopener">Preview</a>
        ${['draft', 'rejected'].includes(ev.status) ? `<button class="btn btn-primary" type="button" id="pvPublish" ${canPublish ? '' : 'disabled'}>Publish Event</button>` : ''}
        <button class="btn btn-danger" type="button" id="pvCancel">Cancel</button></div>`,
    bind(el) {
      const dash = currentUser.role === 'super_admin' ? '/admin.html#events' : '/organizer.html#events';
      $('#pvDraft', el).addEventListener('click', () => { toast('Draft saved.'); setTimeout(() => { location.href = dash; }, 600); });
      $('#pvCancel', el).addEventListener('click', async () => { if (await confirmDialog({ title: 'Leave the editor?', message: 'Your saved steps are kept as a draft.', confirmLabel: 'Leave' })) location.href = dash; });
      const pub = $('#pvPublish', el);
      if (pub) pub.addEventListener('click', async () => {
        setBusy(pub, true, 'Publishing...');
        try { const r = await api(`/api/organizer/events/${S.id}/submit`, { method: 'POST' }); $('#wzBody').innerHTML = `<div class="receipt"><div class="check" aria-hidden="true">✓</div><h2>${r.status === 'pending' ? 'Submitted for approval' : 'Your event is live!'}</h2><p>${escapeHtml(r.message)}</p><div class="receipt-buttons" style="max-width:320px;margin:16px auto"><a class="btn btn-primary" href="${dash}">Go to dashboard</a>${r.status === 'published' ? `<a class="btn btn-outline-dark" href="/event/${escapeHtml(ev.slug)}">View public page</a>` : ''}</div></div>`; $('.wizard-nav').hidden = true; }
        catch (err) { showAlert($('#wzMsg'), 'error', err.message); setBusy(pub, false); }
      });
    },
    async save() { return true; }
  };
}

const STEPS_UI = [step1, step2, step3, step4, step5, step6, step7];
