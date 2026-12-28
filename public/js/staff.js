// ============================================================
// staff.js - Event Staff: assigned events, QR scanner (camera), manual check-in, live stats
// ============================================================
let SEL = null;       // selected event id
let gateId = '';      // selected gate
let stream = null, scanTimer = null, detector = null, busy = false, lastCode = '', lastAt = 0;

layoutReady.then(() => {
  const root = $('#staffRoot');
  if (!root) return;
  if (!currentUser || !['staff', 'organizer'].includes(currentUser.role)) { location.href = '/login.html?next=staff.html'; return; }
  loadEvents();
});

async function loadEvents() {
  const root = $('#staffRoot');
  root.innerHTML = `<div class="container page-body"><div class="dash-title"><h1>${currentUser.role === 'staff' ? 'Events' : 'Check-in for my events'}</h1></div>
    <p class="hint" style="margin-bottom:12px">${currentUser.role === 'staff' ? 'All published events are listed. You can scan tickets and check in attendees for the events you are <strong>assigned</strong> to.' : ''}</p>
    <div id="evList" class="grid" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr))">${skeletonCards(2)}</div><div id="ops"></div></div>`;
  try {
    const { events } = await api('/api/staff/events');
    const box = $('#evList');
    if (!events.length) { box.innerHTML = emptyBox(currentUser.role === 'staff' ? 'There are no published events yet.' : 'You have no published events.'); return; }
    box.innerHTML = events.map((e) => e.assigned ? `<div class="event-tile" tabindex="0" role="button" data-ev="${e.id}" aria-label="Open ${escapeHtml(e.title)}">
      <img src="${escapeHtml(e.image_sm || e.image || PLACEHOLDER_IMG)}" alt="${escapeHtml(e.image_alt || '')}"><div><strong>${escapeHtml(e.title)}</strong> <span class="pill ok">Assigned</span><br><small>${formatDate(e.event_date)} &middot; ${formatTime(e.event_time)}</small><br><small>📍 ${escapeHtml(e.location || '')}</small>
      <br><small>${e.gate_name ? '🚪 ' + escapeHtml(e.gate_name) + ' &middot; ' : ''}Expected ${e.expected} &middot; In ${e.checked_in} &middot; Left ${e.remaining}</small>
      ${e.sessions.length ? `<br><small>Sessions: ${e.sessions.map((s) => escapeHtml(s.title)).join(', ')}</small>` : ''}
      <div class="progress" aria-hidden="true"><i style="width:${e.expected ? Math.round((e.checked_in / e.expected) * 100) : 0}%"></i></div></div></div>`
      : `<div class="event-tile" style="cursor:default;opacity:.85"><img src="${escapeHtml(e.image_sm || e.image || PLACEHOLDER_IMG)}" alt="${escapeHtml(e.image_alt || '')}"><div><strong>${escapeHtml(e.title)}</strong> <span class="pill">Not assigned</span><br><small>${formatDate(e.event_date)} &middot; ${formatTime(e.event_time)}</small><br><small>📍 ${escapeHtml(e.location || '')}</small><br><small>View only - ask the organizer to assign you to scan tickets.</small><br><a href="/event/${escapeHtml(e.slug)}">View event page</a></div></div>`).join('');
    const open = (el) => { $$('.event-tile').forEach((x) => x.classList.toggle('sel', x === el)); openEvent(Number(el.dataset.ev)); };
    $$('.event-tile[data-ev]').forEach((el) => { el.addEventListener('click', () => open(el)); el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(el); } }); });
    const mine = $$('.event-tile[data-ev]');
    if (mine.length === 1) open(mine[0]);
  } catch (err) { $('#evList').innerHTML = errorBox(err.message); }
}

async function openEvent(id) {
  stopScan();
  SEL = id;
  const ops = $('#ops');
  ops.innerHTML = `<div style="margin-top:20px">${skeletonCards(1)}</div>`;
  try {
    const d = await api('/api/staff/events/' + id);
    gateId = d.assignment && d.assignment.gate_id ? String(d.assignment.gate_id) : '';
    ops.innerHTML = `
      <div style="margin-top:22px"><h2 style="color:var(--dark)">${escapeHtml(d.event.title)}</h2>
        <div class="kpis" id="stKpis"></div>
        <div class="card" style="margin-bottom:16px"><div class="toolbar" style="margin-bottom:0"><label for="gateSel"><strong>Gate:</strong></label><select id="gateSel"><option value="">No gate</option>${d.gates.map((g) => `<option value="${g.id}" ${String(g.id) === gateId ? 'selected' : ''}>${escapeHtml(g.name)}</option>`).join('')}</select>
          <span class="hint" id="gateStats"></span></div></div>
        <div class="card" style="margin-bottom:16px"><h2>📷 Scan QR ticket</h2>
          ${window.isSecureContext ? '' : '<div class="alert alert-info">The camera only works on <strong>https://</strong> or <strong>localhost</strong>. Open the site over HTTPS on your phone, or use manual check-in below.</div>'}
          <div class="scanner" id="scanBox" hidden><video id="cam" playsinline muted></video><div class="frame"></div></div>
          <div class="row-actions" style="justify-content:center"><button class="btn btn-primary" id="camStart" type="button">Start camera</button><button class="btn btn-outline-dark" id="camStop" type="button" hidden>Stop camera</button></div>
          <div id="scanOut" aria-live="assertive"></div>
          <div class="inline-form" style="margin-top:14px"><div><label for="codeIn">Or paste / type the scanned code</label><input id="codeIn" autocomplete="off" placeholder="STX:STX-2026-XXXXX:..."></div><button class="btn btn-outline-dark" id="codeGo" type="button">Validate</button></div></div>
        <div class="card" style="margin-bottom:16px"><h2>🔎 Search &amp; manual check-in</h2><div class="inline-form"><div><label for="srQ">Name, email or ticket ID</label><input id="srQ" autocomplete="off"></div></div><div id="srOut" style="margin-top:10px"></div></div>
        <div class="card"><h2>Recent scans</h2><div id="recent"></div></div></div>`;
    drawStats(d.stats);
    drawRecent(d.recent_scans);
    $('#gateSel').addEventListener('change', (e) => { gateId = e.target.value; });
    $('#camStart').addEventListener('click', startScan);
    $('#camStop').addEventListener('click', stopScan);
    $('#codeGo').addEventListener('click', () => { const v = $('#codeIn').value.trim(); if (v) submitScan(v); });
    $('#srQ').addEventListener('input', debounce(search, 350));
    ops.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) { ops.innerHTML = errorBox(err.message); }
}

function drawStats(s) {
  $('#stKpis').innerHTML = kpi('Expected attendees', s.expected) + kpi('Checked in', s.checked_in) + kpi('Remaining', s.remaining) + `<div class="stat-card"><small>Progress</small><div class="value">${s.expected ? Math.round((s.checked_in / s.expected) * 100) : 0}%</div><div class="progress"><i style="width:${s.expected ? Math.round((s.checked_in / s.expected) * 100) : 0}%"></i></div></div>`;
  $('#gateStats').textContent = s.by_gate.length ? 'By gate: ' + s.by_gate.map((g) => `${g.gate} ${g.count}`).join(' · ') : '';
}

function drawRecent(scans) {
  $('#recent').innerHTML = tableHTML([
    { label: 'Time', html: (s) => formatDateTime(s.scanned_at) }, { label: 'Attendee', html: (s) => escapeHtml(s.attendee_name || '-') },
    { label: 'Ticket', html: (s) => s.ticket_code ? `<span class="ticket-code">${escapeHtml(s.ticket_code)}</span>` : '-' }, { label: 'Gate', html: (s) => escapeHtml(s.gate_name || '-') },
    { label: 'Method', key: 'method' }, { label: 'Result', html: (s) => statusBadge(s.result) }
  ], scans, 'No scans yet.');
}

async function refreshEvent() {
  try { const d = await api('/api/staff/events/' + SEL); drawStats(d.stats); drawRecent(d.recent_scans); } catch (e) { /* ignore */ }
}

// ---------------- camera + QR decoding ----------------
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }

async function startScan() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return toast('Camera is not available. Use manual check-in below.', 'error');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
  } catch (e) { return toast('Camera permission was denied or no camera was found.', 'error'); }
  const video = $('#cam');
  video.srcObject = stream;
  await video.play().catch(() => {});
  $('#scanBox').hidden = false; $('#camStart').hidden = true; $('#camStop').hidden = false;
  if ('BarcodeDetector' in window) detector = new BarcodeDetector({ formats: ['qr_code'] });
  else if (!window.jsQR) { try { await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jsQR/1.4.0/jsQR.min.js'); } catch (e) { toast('Could not load the QR decoder. Use manual check-in.', 'error'); } }
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  scanTimer = setInterval(async () => {
    if (busy || video.readyState < 2) return;
    let code = null;
    try {
      if (detector) { const r = await detector.detect(video); if (r.length) code = r[0].rawValue; }
      else if (window.jsQR) {
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const r = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (r) code = r.data;
      }
    } catch (e) { /* skip frame */ }
    if (code && !(code === lastCode && Date.now() - lastAt < 4000)) { lastCode = code; lastAt = Date.now(); submitScan(code); }
  }, 250);
}

function stopScan() {
  clearInterval(scanTimer); scanTimer = null;
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  const box = $('#scanBox'); if (box) box.hidden = true;
  const a = $('#camStart'), b = $('#camStop'); if (a) a.hidden = false; if (b) b.hidden = true;
}

function beep(ok) {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = ok ? 880 : 220; o.connect(g); g.connect(ac.destination); g.gain.value = 0.15;
    o.start(); setTimeout(() => { o.stop(); ac.close(); }, ok ? 140 : 380);
  } catch (e) { /* no audio */ }
}

async function submitScan(code) {
  busy = true;
  try {
    const r = await api('/api/staff/scan', { method: 'POST', body: { event_id: SEL, code, gate_id: gateId || null } });
    showResult(r);
    if (r.stats) drawStats(r.stats);
    refreshEvent();
  } catch (err) { showResult({ result: 'invalid', message: err.message }); }
  setTimeout(() => { busy = false; }, 1800);
}

function showResult(r) {
  const out = $('#scanOut');
  const t = r.ticket;
  const title = r.result === 'valid' ? '✓ VALID TICKET' : r.result === 'duplicate' ? '⚠ TICKET ALREADY USED' : '✕ INVALID TICKET';
  const prev = r.previous;
  out.innerHTML = `<div class="scan-result ${r.result}" role="alert"><h2>${title}</h2><p>${escapeHtml(r.message || '')}</p>
    ${t ? `<dl><dt>Attendee</dt><dd>${escapeHtml(t.attendee_name || '')}</dd><dt>Ticket type</dt><dd>${escapeHtml(t.ticket_type_name)}</dd><dt>Ticket ID</dt><dd>${escapeHtml(t.ticket_code)}</dd><dt>Event</dt><dd>${escapeHtml(t.event_title)}</dd><dt>Seat</dt><dd>${escapeHtml(t.seat_label || 'General admission')}</dd>${r.result === 'valid' ? `<dt>Entry time</dt><dd>${formatDateTime(r.entry_time)}</dd>` : ''}${prev ? `<dt>Checked in</dt><dd>${formatDateTime(prev.checked_in_at)}</dd><dt>Gate / staff</dt><dd>${escapeHtml(prev.gate_name || '-')} / ${escapeHtml(prev.staff_name || '-')}</dd>` : ''}</dl>` : ''}
    <button class="btn btn-ghost" type="button" id="scanNext" style="margin-top:12px">Scan next</button></div>`;
  $('#scanNext').addEventListener('click', () => { out.innerHTML = ''; busy = false; lastCode = ''; });
  beep(r.result === 'valid');
  if (navigator.vibrate) navigator.vibrate(r.result === 'valid' ? 120 : [200, 100, 200]);
  out.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---------------- search + manual check-in ----------------
async function search() {
  const q = $('#srQ').value.trim();
  const out = $('#srOut');
  if (q.length < 2) { out.innerHTML = ''; return; }
  try {
    const { tickets } = await api(`/api/staff/events/${SEL}/tickets?q=${encodeURIComponent(q)}`);
    out.innerHTML = tableHTML([
      { label: 'Attendee', html: (t) => `<strong>${escapeHtml(t.attendee_name || '')}</strong><br><small>${escapeHtml(t.attendee_email || '')}</small>` }, { label: 'Ticket', html: (t) => `${escapeHtml(t.ticket_type_name || 'General')}${t.seat_label ? ' - ' + escapeHtml(t.seat_label) : ''}<br><span class="ticket-code">${escapeHtml(t.ticket_code)}</span>` },
      { label: 'Status', html: (t) => statusBadge(t.status) },
      { label: '', html: (t) => t.status === 'valid' ? `<button class="btn btn-primary btn-sm" data-ci="${t.id}">Check in</button>` : t.checked_in_at ? `<small>${formatDateTime(t.checked_in_at)}</small>` : '' }
    ], tickets, 'No tickets match.');
    $$('[data-ci]', out).forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: 'Check in this attendee?', message: 'Confirm that you have verified their identity.', confirmLabel: 'Check in' }))) return;
      try { const r = await api('/api/staff/checkin', { method: 'POST', body: { event_id: SEL, ticket_id: Number(b.dataset.ci), gate_id: gateId || null } }); showResult(r); if (r.stats) drawStats(r.stats); refreshEvent(); search(); }
      catch (e) { toast(e.message, 'error'); }
    }));
  } catch (err) { out.innerHTML = errorBox(err.message); }
}

window.addEventListener('pagehide', stopScan);
