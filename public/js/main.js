// ============================================================
// main.js - shared core used by every page
// (API wrapper with CSRF, toasts, modals, navbar, footer, event cards, helpers)
// ============================================================
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

// ---------- Theme (light / dark) ----------
(function initTheme() {
  let t = null;
  try { t = localStorage.getItem('eh-theme'); } catch (e) { /* storage blocked */ }
  if (!t && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) t = 'dark';
  if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
})();
function toggleTheme() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  if (dark) document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', 'dark');
  try { localStorage.setItem('eh-theme', dark ? 'light' : 'dark'); } catch (e) { /* ignore */ }
}

// ---------- Constants ----------
const PLACEHOLDER_IMG = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450">' +
  '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#00591B"/><stop offset="1" stop-color="#00A651"/></linearGradient></defs>' +
  '<rect width="800" height="450" fill="url(#g)"/>' +
  '<text x="400" y="245" font-family="Arial" font-size="56" fill="#D2AC67" text-anchor="middle">SpeedTix</text></svg>'
);
const LOADING_HTML = '<div class="loading"><div class="spinner"></div><p>Loading...</p></div>';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_PATTERN = /^\p{L}[\p{L}\s'.-]*$/u;
const NAME_ERROR = 'Full name can only contain letters, spaces, hyphens and apostrophes (no numbers).';
const ROLE_HOME = { super_admin: '/admin.html', organizer: '/organizer.html', staff: '/staff.html', attendee: '/dashboard.html' };
const ROLE_LABEL = { super_admin: 'Super Administrator', organizer: 'Event Organizer', staff: 'Event Staff', attendee: 'Attendee' };

let currentUser = null;
let csrfToken = null;

// Pictures that fail to load are replaced with the placeholder (no inline onerror, so the strict CSP stays happy)
document.addEventListener('error', (e) => {
  const t = e.target;
  if (t && t.tagName === 'IMG' && !t.dataset.fallback) {
    t.dataset.fallback = '1';
    t.removeAttribute('srcset');
    t.src = PLACEHOLDER_IMG;
  }
}, true);

// ---------- Talking to the backend ----------
async function getCsrf(force) {
  if (!csrfToken || force) {
    const r = await fetch('/api/auth/csrf', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' }
    });
    if (!r.ok) throw new Error('Could not establish a secure session. Refresh the page and try again.');
    const data = await r.json();
    if (!data || typeof data.token !== 'string' || data.token.length < 32) {
      throw new Error('Could not establish a secure session. Refresh the page and try again.');
    }
    csrfToken = data.token;
  }
  return csrfToken;
}

// api('/api/x')                         -> GET
// api('/api/x', {method:'POST', body})  -> JSON body
// api('/api/x', {method:'POST', formData}) -> file upload
async function api(url, options = {}, retried = false) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = {};
  let body;
  if (options.formData) body = options.formData;
  else if (options.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(options.body); }
  if (method !== 'GET') headers['X-CSRF-Token'] = await getCsrf();

  let response;
  try {
    response = await fetch(url, { method, headers, body, credentials: 'same-origin' });
  } catch (e) {
    throw new Error('Cannot reach the server. Please check your connection and try again.');
  }
  let data = {};
  try { data = await response.json(); } catch (e) { /* no JSON body */ }

  if (!response.ok) {
    if (response.status === 403 && data.code === 'CSRF' && !retried) { await getCsrf(true); return api(url, options, true); }
    const err = new Error(data.message || 'Something went wrong. Please try again.');
    err.status = response.status;
    err.data = data;
    throw err;
  }
  return data;
}

const qs = (obj) => {
  const p = new URLSearchParams();
  Object.entries(obj).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') p.set(k, v); });
  return p.toString();
};
const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function setBusy(btn, busy, label) { if (!btn) return; if (busy) { btn.dataset.l = btn.textContent; btn.disabled = true; if (label) btn.textContent = label; } else { btn.disabled = false; if (btn.dataset.l) btn.textContent = btn.dataset.l; } }

// ---------- Formatting ----------
function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const formatKSh = (n) => 'KSh ' + Number(n || 0).toLocaleString('en-KE');
function formatDate(s) {
  if (!s) return '';
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
function formatTime(s) {
  if (!s) return '';
  const [h, m] = String(s).split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}
function formatDateTime(s) {
  if (!s) return '';
  const d = new Date(String(s).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
const todayISO = () => new Date().toLocaleDateString('en-CA');
const initials = (name) => String(name || '?').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

const PILL = {
  ok: ['published', 'paid', 'successful', 'valid', 'active', 'approved', 'processed', 'sent', 'accepted', 'purchased', 'completed'],
  warn: ['pending', 'requested', 'draft', 'waiting', 'notified', 'partially_refunded', 'inactive', 'simulated', 'duplicate'],
  bad: ['failed', 'cancelled', 'rejected', 'suspended', 'refunded', 'invalid', 'expired', 'declined'],
  info: ['used', 'hybrid', 'virtual', 'physical']
};
function statusBadge(status) {
  const s = String(status ?? '');
  const cls = Object.keys(PILL).find((k) => PILL[k].includes(s)) || '';
  return `<span class="pill ${cls}">${escapeHtml(s.replace(/_/g, ' '))}</span>`;
}

function showAlert(el, type, message) { el.className = 'alert alert-' + type; el.textContent = message; el.hidden = false; el.setAttribute('role', type === 'error' ? 'alert' : 'status'); }
function hideAlert(el) { el.hidden = true; }
const errorBox = (m) => `<div class="alert alert-error" role="alert" style="grid-column:1/-1">${escapeHtml(m)}</div>`;
const emptyBox = (m, extra = '') => `<div class="empty"><p>${escapeHtml(m)}</p>${extra}</div>`;
const skeletonCards = (n = 3) => Array.from({ length: n }, () => '<div class="skeleton" aria-hidden="true"></div>').join('');

// ---------- Toasts ----------
function toast(message, type = 'success') {
  let wrap = $('#toasts');
  if (!wrap) { wrap = document.createElement('div'); wrap.id = 'toasts'; wrap.className = 'toast-wrap'; wrap.setAttribute('aria-live', 'polite'); document.body.appendChild(wrap); }
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `<span>${escapeHtml(message)}</span><button type="button" aria-label="Dismiss">&times;</button>`;
  wrap.appendChild(el);
  const close = () => el.remove();
  $('button', el).addEventListener('click', close);
  setTimeout(close, type === 'error' ? 7000 : 4500);
}

// ---------- Modals ----------
// openModal({ title, body (html string), wide, actions:[{label, cls, onClick(modal)}] }) -> { el, close }
function openModal({ title, body, wide, actions = [], onClose }) {
  const prev = document.activeElement;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
      <div class="modal-head"><h2 id="modalTitle">${escapeHtml(title || '')}</h2><button class="modal-x" type="button" aria-label="Close">&times;</button></div>
      <div class="modal-body">${body || ''}</div>
      ${actions.length ? '<div class="modal-foot"></div>' : ''}
    </div>`;
  document.body.appendChild(backdrop);
  const modal = { el: backdrop, close() { backdrop.remove(); document.removeEventListener('keydown', onKey); if (prev && prev.focus) prev.focus(); if (onClose) onClose(); } };
  function onKey(e) {
    if (e.key === 'Escape') modal.close();
    if (e.key === 'Tab') {
      const f = $$('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])', backdrop).filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  }
  document.addEventListener('keydown', onKey);
  $('.modal-x', backdrop).addEventListener('click', modal.close);
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) modal.close(); });
  const foot = $('.modal-foot', backdrop);
  actions.forEach((a) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn ' + (a.cls || 'btn-outline-dark'); b.textContent = a.label;
    b.addEventListener('click', () => a.onClick && a.onClick(modal, b));
    foot.appendChild(b);
  });
  const first = $('input, select, textarea, .btn-primary, .btn-danger', backdrop) || $('.modal-x', backdrop);
  setTimeout(() => first && first.focus(), 30);
  return modal;
}

function confirmDialog({ title = 'Are you sure?', message = '', confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v, m) => { if (done) return; done = true; m.close(); resolve(v); };
    openModal({
      title, body: `<p>${escapeHtml(message)}</p>`,
      actions: [
        { label: 'Cancel', onClick: (m) => finish(false, m) },
        { label: confirmLabel, cls: danger ? 'btn-danger' : 'btn-primary', onClick: (m) => finish(true, m) }
      ],
      onClose: () => { if (!done) { done = true; resolve(false); } }
    });
  });
}

// Ask for a text (e.g. a reason). Resolves with the text or null.
function promptDialog({ title, label, placeholder = '', confirmLabel = 'Submit', required = true, multiline = true, danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const field = multiline ? `<textarea id="promptInput" placeholder="${escapeHtml(placeholder)}"></textarea>` : `<input id="promptInput" placeholder="${escapeHtml(placeholder)}">`;
    const m = openModal({
      title, body: `<div class="form-group"><label for="promptInput">${escapeHtml(label)}</label>${field}<div class="field-error" id="promptErr" role="alert"></div></div>`,
      actions: [
        { label: 'Cancel', onClick: (mm) => { done = true; mm.close(); resolve(null); } },
        { label: confirmLabel, cls: danger ? 'btn-danger' : 'btn-primary', onClick: (mm) => {
          const v = $('#promptInput', mm.el).value.trim();
          if (required && v.length < 3) { $('#promptErr', mm.el).textContent = 'Please enter at least 3 characters.'; return; }
          done = true; mm.close(); resolve(v);
        } }
      ],
      onClose: () => { if (!done) resolve(null); }
    });
    return m;
  });
}

// ---------- Event images ----------
function eventImg(ev, size = 'card') {
  if (size === 'large') return ev.large_image || ev.image_lg || ev.image || PLACEHOLDER_IMG;
  return ev.card_image || ev.image_sm || ev.image || PLACEHOLDER_IMG;
}
function eventSrcset(ev) {
  if (ev.image_sm && ev.image && ev.image_lg) return `${escapeHtml(ev.image_sm)} 400w, ${escapeHtml(ev.image)} 800w, ${escapeHtml(ev.image_lg)} 1600w`;
  return '';
}
const eventUrl = (ev) => `/event/${ev.slug || ev.id}`;

// ---------- Event card ----------
function eventCardHTML(ev) {
  const left = Number(ev.available_tickets);
  const price = Number(ev.ticket_price);
  const srcset = eventSrcset(ev);
  return `
    <article class="event-card">
      <a class="event-img" href="${eventUrl(ev)}" tabindex="-1" aria-hidden="true">
        <img src="${escapeHtml(eventImg(ev))}" ${srcset ? `srcset="${srcset}" sizes="(max-width: 680px) 100vw, 400px"` : ''} alt="${escapeHtml(ev.image_alt || ev.title)}" loading="lazy" width="400" height="225">
        <span class="badge">${escapeHtml(ev.category || 'Event')}</span>
        ${left <= 0 && Number(ev.total_tickets) > 0 ? '<span class="ribbon">Sold out</span>' : ''}
      </a>
      <button class="fav-btn ${Number(ev.is_favorite) ? 'on' : ''}" type="button" data-fav="${ev.id}" aria-pressed="${Number(ev.is_favorite) ? 'true' : 'false'}" aria-label="Save ${escapeHtml(ev.title)} to favorites">${Number(ev.is_favorite) ? '♥' : '♡'}</button>
      <div class="event-body">
        <h3><a href="${eventUrl(ev)}" style="color:inherit">${escapeHtml(ev.title)}</a></h3>
        <p class="meta">📅 ${formatDate(ev.event_date)}${ev.event_time ? ' &middot; 🕒 ' + formatTime(ev.event_time) : ''}</p>
        <p class="meta">📍 ${escapeHtml(ev.venue_name || ev.location || 'Venue to be announced')}${ev.venue_city ? ', ' + escapeHtml(ev.venue_city) : ''}</p>
        <div class="event-footer">
          <span class="price">${price === 0 ? 'Free' : 'From ' + formatKSh(price)}</span>
          <div class="card-actions">
            <button class="share-btn" type="button" data-share="${escapeHtml(eventUrl(ev))}" data-title="${escapeHtml(ev.title)}" aria-label="Share ${escapeHtml(ev.title)}">↗</button>
            <a class="btn btn-primary btn-sm" href="${eventUrl(ev)}">View Details</a>
          </div>
        </div>
      </div>
    </article>`;
}

// ---------- Share + favorite (works on every page through event delegation) ----------
function shareEvent(path, title) {
  const url = location.origin + path;
  if (navigator.share && /Mobi|Android|iPhone/i.test(navigator.userAgent)) {
    navigator.share({ title, text: `Check out ${title} on SpeedTix`, url }).catch(() => {});
    return;
  }
  const t = encodeURIComponent(`Check out ${title} on SpeedTix`), u = encodeURIComponent(url);
  const m = openModal({
    title: 'Share this event',
    body: `<div class="share-grid">
      <a class="btn btn-primary" target="_blank" rel="noopener" href="https://wa.me/?text=${t}%20${u}">WhatsApp</a>
      <a class="btn btn-primary" target="_blank" rel="noopener" href="https://www.facebook.com/sharer/sharer.php?u=${u}">Facebook</a>
      <a class="btn btn-primary" target="_blank" rel="noopener" href="https://twitter.com/intent/tweet?text=${t}&url=${u}">X (Twitter)</a>
      <a class="btn btn-primary" href="mailto:?subject=${t}&body=${u}">Email</a>
    </div>
    <div class="form-group" style="margin-top:14px"><label for="shareLink">Event link</label><input id="shareLink" readonly value="${escapeHtml(url)}"></div>`,
    actions: [{ label: 'Copy link', cls: 'btn-primary', onClick: async () => { try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch (e) { $('#shareLink').select(); toast('Press Ctrl+C to copy.', 'info'); } } }, { label: 'Close', onClick: (mm) => mm.close() }]
  });
  return m;
}

document.addEventListener('click', async (e) => {
  const share = e.target.closest('[data-share]');
  if (share) { e.preventDefault(); shareEvent(share.dataset.share, share.dataset.title || 'this event'); return; }
  const fav = e.target.closest('[data-fav]');
  if (fav) {
    e.preventDefault();
    if (!currentUser) { toast('Please log in to save events.', 'info'); return; }
    const on = fav.classList.contains('on');
    try {
      await api(`/api/favorites/${fav.dataset.fav}`, { method: on ? 'DELETE' : 'POST' });
      fav.classList.toggle('on', !on);
      fav.setAttribute('aria-pressed', String(!on));
      if (fav.textContent.trim().length <= 2) fav.textContent = on ? '♡' : '♥';
      toast(on ? 'Removed from favorites.' : 'Saved to your favorites.');
    } catch (err) { toast(err.message, 'error'); }
  }
});

// ---------- Navbar / footer ----------
function navLinksFor(user) {
  const l = [['/index.html', 'Home'], ['/events.html', 'Events']];
  if (!user) return [...l, ['/index.html#about', 'About'], ['/index.html#contact', 'Contact'], ['/login.html', 'Login'], ['/register.html', 'Register', 'nav-cta']];
  if (user.role === 'attendee') return [...l, ['/tickets.html', 'My Tickets'], ['/dashboard.html', 'Dashboard']];
  if (user.role === 'organizer') return [...l, ['/organizer.html', 'Organizer Dashboard'], ['/staff.html', 'Check-in']];
  if (user.role === 'staff') return [...l, ['/staff.html', 'Staff Dashboard']];
  return [...l, ['/admin.html', 'Admin Dashboard']];
}

function renderNavbar() {
  const holder = $('#navbar');
  if (!holder) return;
  const page = location.pathname;
  const links = navLinksFor(currentUser).map(([href, text, cls]) => {
    const active = href.split('#')[0] === page && !href.includes('#') ? ' active' : '';
    return `<li><a href="${href}" class="${cls || ''}${active}"${active ? ' aria-current="page"' : ''}>${text}</a></li>`;
  }).join('');
  const tools = currentUser ? `
      <button class="icon-btn" id="bellBtn" type="button" aria-label="Notifications" aria-haspopup="true">🔔<span class="badge-dot" id="bellCount" hidden>0</span></button>
      <a class="avatar" href="/profile.html" aria-label="My profile">${currentUser.profile_photo ? `<img src="${escapeHtml(currentUser.profile_photo)}" alt="">` : escapeHtml(initials(currentUser.full_name))}</a>` : '';
  holder.innerHTML = `
    <a class="skip-link" href="#main">Skip to main content</a>
    <nav class="navbar" aria-label="Main">
      <div class="container nav-inner">
        <a class="logo" href="/index.html">🎟️ Speed<span>Tix</span></a>
        <button class="nav-toggle" id="navToggle" type="button" aria-label="Toggle menu" aria-expanded="false">&#9776;</button>
        <ul class="nav-links" id="navLinks">
          ${links}
          <li class="nav-tools">
            <button class="icon-btn" id="themeBtn" type="button" aria-label="Switch light/dark mode">🌓</button>
            ${tools}
            ${currentUser ? '<a href="#" id="logoutLink">Logout</a>' : ''}
          </li>
        </ul>
      </div>
    </nav>`;
  const main = $('main');
  if (main && !main.id) main.id = 'main';
  $('#navToggle').addEventListener('click', (e) => {
    const open = $('#navLinks').classList.toggle('open');
    e.currentTarget.setAttribute('aria-expanded', String(open));
  });
  $('#themeBtn').addEventListener('click', toggleTheme);
  const lo = $('#logoutLink');
  if (lo) lo.addEventListener('click', (e) => { e.preventDefault(); logoutUser(); });
  if (currentUser) { setupBell(); updateBell(currentUser.unread || 0); }
}

function updateBell(n) {
  const c = $('#bellCount');
  if (!c) return;
  c.hidden = !n;
  c.textContent = n > 99 ? '99+' : n;
}

function setupBell() {
  const btn = $('#bellBtn');
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const open = $('#notifPanel');
    if (open) { open.remove(); return; }
    const panel = document.createElement('div');
    panel.id = 'notifPanel';
    panel.className = 'dropdown-panel';
    panel.innerHTML = '<div class="dropdown-head">Notifications <button type="button" id="readAll">Mark all read</button></div><div class="notif-list" id="notifList">' + LOADING_HTML + '</div>';
    document.body.appendChild(panel);
    $('#readAll').addEventListener('click', async () => { await api('/api/notifications/read-all', { method: 'PUT' }).catch(() => {}); updateBell(0); loadNotifList(); });
    loadNotifList();
  });
  document.addEventListener('click', (e) => { const p = $('#notifPanel'); if (p && !p.contains(e.target)) p.remove(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const p = $('#notifPanel'); if (p) p.remove(); } });
  setInterval(async () => { try { const d = await api('/api/notifications?limit=1'); updateBell(d.unread); } catch (e) { /* ignore */ } }, 60000);
}

async function loadNotifList() {
  const box = $('#notifList');
  if (!box) return;
  try {
    const d = await api('/api/notifications?limit=12');
    updateBell(d.unread);
    box.innerHTML = d.notifications.length ? d.notifications.map((n) => `
      <a class="notif-item ${n.is_read ? '' : 'unread'}" href="${n.link ? '/' + escapeHtml(String(n.link).replace(/^\//, '')) : '#'}" data-nid="${n.id}">
        <strong>${escapeHtml(n.title)}</strong>${escapeHtml(String(n.message).slice(0, 140))}<br><small>${formatDateTime(n.created_at)}</small>
      </a>`).join('') : '<div class="chart-empty">You have no notifications yet.</div>';
    $$('.notif-item', box).forEach((a) => a.addEventListener('click', () => { api(`/api/notifications/${a.dataset.nid}/read`, { method: 'PUT' }).catch(() => {}); }));
  } catch (err) { box.innerHTML = errorBox(err.message); }
}

// ---------- Site / company contact info (edited by the Super Admin in Settings) ----------
const DEFAULT_SITE = {
  site_name: 'SpeedTix', company_address: 'Kenyatta Avenue, Nairobi, Kenya', support_email: 'support@speedtix.co.ke',
  company_phone: '+254 700 000 000', whatsapp_number: '', business_hours: '', facebook_url: '', x_url: '', instagram_url: ''
};
let siteInfo = { ...DEFAULT_SITE };

async function loadSiteInfo() {
  try { const d = await api('/api/public/settings'); siteInfo = { ...DEFAULT_SITE, ...d.site }; } catch (e) { siteInfo = { ...DEFAULT_SITE }; }
}
const safeLink = (u) => (/^https?:\/\/[^\s"'<>]+$/i.test(u || '') ? escapeHtml(u) : null);
const telHref = (p) => 'tel:' + String(p || '').replace(/[^\d+]/g, '');
// WhatsApp links need the international format without '+' or leading 0 (a local 07xx number becomes 2547xx)
const waHref = (p) => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('0')) d = '254' + d.slice(1); return 'https://wa.me/' + d; };

// The cards of the "Contact Us" section (also used for the live preview in admin Settings)
function contactCardsHTML(site) {
  const card = (icon, title, inner) => `<div class="info-card"><div class="icon" aria-hidden="true">${icon}</div><h3>${title}</h3><p>${inner}</p></div>`;
  const cards = [];
  if (site.company_address) cards.push(card('📍', 'Address', escapeHtml(site.company_address)));
  if (site.support_email) cards.push(card('📧', 'Email', `<a href="mailto:${escapeHtml(site.support_email)}">${escapeHtml(site.support_email)}</a>`));
  if (site.company_phone) cards.push(card('📞', 'Phone', `<a href="${escapeHtml(telHref(site.company_phone))}">${escapeHtml(site.company_phone)}</a>`));
  if (site.whatsapp_number) cards.push(card('💬', 'WhatsApp', `<a href="${escapeHtml(waHref(site.whatsapp_number))}" target="_blank" rel="noopener">${escapeHtml(site.whatsapp_number)}</a>`));
  if (site.business_hours) cards.push(card('🕘', 'Opening hours', escapeHtml(site.business_hours)));
  const social = [['Facebook', site.facebook_url], ['X (Twitter)', site.x_url], ['Instagram', site.instagram_url]].filter(([, u]) => safeLink(u));
  if (social.length) cards.push(card('🌐', 'Follow us', social.map(([n, u]) => `<a href="${safeLink(u)}" target="_blank" rel="noopener">${n}</a>`).join(' &middot; ')));
  return cards.length ? cards.join('') : '<p class="hint" style="grid-column:1/-1;text-align:center">Contact details will appear here soon.</p>';
}

function renderFooter() {
  const holder = $('#footer');
  if (!holder) return;
  const site = siteInfo;
  const socials = [['f', 'Facebook', site.facebook_url], ['X', 'X (Twitter)', site.x_url], ['in', 'Instagram', site.instagram_url]].filter(([, , u]) => safeLink(u));
  holder.innerHTML = `
    <footer class="footer">
      <div class="container footer-grid">
        <div><h4>About ${escapeHtml(site.site_name)}</h4><p>${escapeHtml(site.site_name)} makes it easy to discover events and buy tickets online. Find your next experience in just a few clicks.</p></div>
        <div><h4>Quick Links</h4><ul><li><a href="/index.html">Home</a></li><li><a href="/events.html">Events</a></li><li><a href="/login.html">Login</a></li><li><a href="/register.html">Register</a></li></ul></div>
        <div><h4>Contact</h4><ul>
          ${site.company_address ? `<li>📍 ${escapeHtml(site.company_address)}</li>` : ''}
          ${site.support_email ? `<li>📧 <a href="mailto:${escapeHtml(site.support_email)}">${escapeHtml(site.support_email)}</a></li>` : ''}
          ${site.company_phone ? `<li>📞 <a href="${escapeHtml(telHref(site.company_phone))}">${escapeHtml(site.company_phone)}</a></li>` : ''}
          ${site.whatsapp_number ? `<li>💬 <a href="${escapeHtml(waHref(site.whatsapp_number))}" target="_blank" rel="noopener">WhatsApp</a></li>` : ''}
          ${site.business_hours ? `<li>🕘 ${escapeHtml(site.business_hours)}</li>` : ''}</ul></div>
        ${socials.length ? `<div><h4>Follow Us</h4><div class="social">${socials.map(([t, n, u]) => `<a href="${safeLink(u)}" target="_blank" rel="noopener" aria-label="${n}">${t}</a>`).join('')}</div></div>` : '<div></div>'}
      </div>
      <div class="copyright">&copy; ${new Date().getFullYear()} ${escapeHtml(site.site_name)}. All rights reserved.</div>
    </footer>`;
}

async function logoutUser() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
  csrfToken = null;
  window.location.href = '/index.html';
}

// ---------- Form helpers ----------
function restrictNameInput(input) {
  if (!input) return;
  input.addEventListener('input', () => {
    const cleaned = input.value.replace(/[^\p{L}\s'.-]/gu, '');
    if (cleaned !== input.value) input.value = cleaned;
  });
}

function setupPasswordToggles(root = document) {
  const eyeOpen = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  const eyeOff = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
  $$('input[type="password"]', root).forEach((input) => {
    if (input.parentNode.classList.contains('password-field')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'password-field';
    input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'toggle-password';
    button.setAttribute('aria-label', 'Show password'); button.innerHTML = eyeOpen;
    wrapper.appendChild(button);
    button.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.innerHTML = show ? eyeOff : eyeOpen;
      button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
  });
}

// Pages call:  layoutReady.then(() => { ... })
const layoutReady = new Promise((resolve) => {
  document.addEventListener('DOMContentLoaded', async () => {
    try {
      const data = await api('/api/auth/me');
      currentUser = data.user;
      csrfToken = data.csrf || csrfToken;
    } catch (e) { currentUser = null; }
    await loadSiteInfo();
    renderNavbar();
    renderFooter();
    const contactBox = $('#contactCards');
    if (contactBox) contactBox.innerHTML = contactCardsHTML(siteInfo);
    setupPasswordToggles();
    resolve();
  });
});
