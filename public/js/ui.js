// ============================================================
// ui.js - helpers for dashboards: sidebar layout, tables, pagination, date-range bar, KPI cards, reports
// ============================================================

// mountDashboard(root, { title, user, tabs:[{ id, label, icon, render(container), badge?() }] })
function mountDashboard(root, { title, user, tabs }) {
  root.innerHTML = `
    <div class="dash">
      <div class="dash-top"><strong>${escapeHtml(title)}</strong><button type="button" class="btn btn-outline-dark btn-sm" id="dashToggle" aria-expanded="false">☰ Menu</button></div>
      <aside class="dash-side" id="dashSide" aria-label="${escapeHtml(title)} menu">
        <div class="dash-user">
          <span class="avatar">${user.profile_photo ? `<img src="${escapeHtml(user.profile_photo)}" alt="">` : escapeHtml(initials(user.full_name))}</span>
          <div><strong>${escapeHtml(user.full_name)}</strong><small>${escapeHtml(ROLE_LABEL[user.role] || user.role)}</small></div>
        </div>
        <nav class="dash-nav">${tabs.map((t) => `<a href="${t.href || '#' + t.id}" data-tab="${t.id}">${t.icon || ''} ${escapeHtml(t.label)}<span class="count" hidden></span></a>`).join('')}</nav>
      </aside>
      <div class="dash-main" id="dashMain" tabindex="-1"></div>
    </div>`;
  const main = $('#dashMain', root);
  let current = null;
  async function go(id, force) {
    const tab = tabs.find((t) => t.id === id) || tabs[0];
    if (current === tab.id && !force) return;
    current = tab.id;
    $$('.dash-nav a', root).forEach((a) => { const on = a.dataset.tab === tab.id; a.classList.toggle('active', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    main.innerHTML = `<section>${skeletonCards(2)}</section>`;
    $('#dashSide', root).classList.remove('open');
    try { const sec = document.createElement('section'); await tab.render(sec); main.innerHTML = ''; main.appendChild(sec); }
    catch (err) { main.innerHTML = `<section>${errorBox(err.message)}</section>`; }
  }
  window.addEventListener('hashchange', () => go(location.hash.slice(1)));
  $('#dashToggle', root).addEventListener('click', (e) => { const o = $('#dashSide', root).classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', String(o)); });
  go(location.hash.slice(1) || tabs[0].id, true);
  return { go: (id) => { location.hash = id; }, reload: () => go(current, true), main };
}

// Table. columns: [{ label, key | get(row) | html(row) }]
function tableHTML(columns, rows, emptyMsg = 'Nothing to show yet.') {
  if (!rows || !rows.length) return emptyBox(emptyMsg);
  return `<div class="table-wrap"><table>
    <thead><tr>${columns.map((c) => `<th scope="col">${escapeHtml(c.label)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${columns.map((c) => `<td>${c.html ? c.html(r) : escapeHtml(c.get ? c.get(r) : r[c.key] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

function pagerHTML(page, pages) {
  if (!pages || pages <= 1) return '';
  return `<div class="pager"><button type="button" class="btn btn-outline-dark btn-sm" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>&larr; Prev</button>
    <span>Page ${page} of ${pages}</span>
    <button type="button" class="btn btn-outline-dark btn-sm" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>Next &rarr;</button></div>`;
}
function bindPager(root, cb) { $$('[data-page]', root).forEach((b) => b.addEventListener('click', () => cb(Number(b.dataset.page)))); }

const kpi = (label, value, sub = '') => `<div class="stat-card"><small>${escapeHtml(label)}</small><div class="value">${value}</div>${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</div>`;
const chartCard = (id, title) => `<div class="chart-card"><h3>${escapeHtml(title)}</h3><div id="${id}"></div></div>`;

// Today / This week / This month / This year / Custom range.  getRange() -> { range, from, to }
function rangeBar(container, onChange, initial = 'month') {
  const state = { range: initial, from: '', to: '' };
  container.innerHTML = `<div class="range-bar" role="group" aria-label="Date range">
    ${[['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['year', 'This year'], ['custom', 'Custom']].map(([k, l]) => `<button type="button" class="tab-btn ${k === initial ? 'active' : ''}" data-r="${k}">${l}</button>`).join('')}
    <span id="rbCustom" hidden><input type="date" id="rbFrom" aria-label="From date"> &ndash; <input type="date" id="rbTo" aria-label="To date"> <button type="button" class="btn btn-primary btn-sm" id="rbApply">Apply</button></span></div>`;
  $$('[data-r]', container).forEach((b) => b.addEventListener('click', () => {
    $$('[data-r]', container).forEach((x) => x.classList.toggle('active', x === b));
    state.range = b.dataset.r;
    $('#rbCustom', container).hidden = state.range !== 'custom';
    if (state.range !== 'custom') onChange({ ...state });
  }));
  $('#rbApply', container).addEventListener('click', () => {
    state.from = $('#rbFrom', container).value; state.to = $('#rbTo', container).value;
    if (!state.from || !state.to) return toast('Choose both a start and an end date.', 'error');
    if (state.to < state.from) return toast('The end date cannot be before the start date.', 'error');
    onChange({ ...state });
  });
  return { get: () => ({ ...state }) };
}

// Reports: pick a report + range, preview it, export to CSV / Excel / PDF
async function reportPanel(container) {
  const { reports } = await api('/api/reports');
  if (!reports.length) { container.innerHTML = emptyBox('No reports are available for your role.'); return; }
  container.innerHTML = `
    <div class="toolbar">
      <div><label for="repType" class="sr-only">Report</label><select id="repType">${reports.map((r) => `<option value="${r.key}">${escapeHtml(r.title)}</option>`).join('')}</select></div>
      <div><label for="repRange" class="sr-only">Period</label><select id="repRange"><option value="">All time</option><option value="today">Today</option><option value="week">This week</option><option value="month">This month</option><option value="year">This year</option></select></div>
      <button class="btn btn-primary btn-sm" id="repGo" type="button">Preview</button>
      <a class="btn btn-outline-dark btn-sm" id="repCsv" href="#">⬇ CSV</a>
      <a class="btn btn-outline-dark btn-sm" id="repXlsx" href="#">⬇ Excel</a>
      <a class="btn btn-outline-dark btn-sm" id="repPdf" href="#">⬇ PDF</a>
    </div><div id="repOut"></div>`;
  const params = () => qs({ range: $('#repRange', container).value });
  const link = (fmt) => `/api/reports/${$('#repType', container).value}?format=${fmt}&${params()}`;
  const refreshLinks = () => { $('#repCsv', container).href = link('csv'); $('#repXlsx', container).href = link('xlsx'); $('#repPdf', container).href = link('pdf'); };
  async function preview() {
    refreshLinks();
    const out = $('#repOut', container);
    out.innerHTML = LOADING_HTML;
    try {
      const d = await api(link('json'));
      out.innerHTML = `<p class="hint" style="margin-bottom:8px">${d.total} row(s)${d.total > d.rows.length ? ` - showing the first ${d.rows.length}. Export to get everything.` : ''}</p>` +
        tableHTML(d.columns.map((c) => ({ label: c.label, get: (r) => (r[c.key] === null || r[c.key] === undefined ? '' : String(r[c.key])) })), d.rows, 'No data for this report yet.');
    } catch (e) { out.innerHTML = errorBox(e.message); }
  }
  $('#repGo', container).addEventListener('click', preview);
  $('#repType', container).addEventListener('change', refreshLinks);
  $('#repRange', container).addEventListener('change', refreshLinks);
  refreshLinks();
  preview();
}

// Handy: collect values from inputs by id prefix
const val = (id, root = document) => { const el = (root.querySelector ? root : document).querySelector('#' + id); return el ? el.value.trim() : ''; };
const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
