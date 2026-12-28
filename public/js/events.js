// ============================================================
// events.js - home page (featured + recommended) and the discovery page (search, filters, sort, pages)
// ============================================================
layoutReady.then(() => {
  if ($('#featuredEvents')) initHome();
  if ($('#eventsList')) initDiscovery();
});

async function initHome() {
  const box = $('#featuredEvents');
  box.innerHTML = skeletonCards(3);
  try {
    const data = await api('/api/events?sort=popular&limit=3');
    box.innerHTML = data.events.length ? data.events.map(eventCardHTML).join('') : emptyBox('No upcoming events yet. Please check back soon.');
  } catch (err) { box.innerHTML = errorBox(err.message); }

  // Category tiles with live counts
  try {
    const { categories } = await api('/api/categories');
    const grid = $('#categoryGrid');
    if (grid) {
      grid.innerHTML = categories.map((c) => `<a class="category-card" href="/events.html?category=${encodeURIComponent(c.name)}"><span class="icon" aria-hidden="true">${escapeHtml(c.icon)}</span>${escapeHtml(c.name)}<br><small>${c.events} event${c.events === 1 ? '' : 's'}</small></a>`).join('');
    }
  } catch (e) { /* the static fallback tiles stay */ }

  // Personalized suggestions (popular events for guests)
  const rec = $('#recommended');
  if (rec) {
    rec.innerHTML = skeletonCards(3);
    try {
      const d = await api('/api/events/recommended?limit=3');
      $('#recommendedTitle').textContent = currentUser ? 'Recommended for you' : 'Popular right now';
      rec.innerHTML = d.events.length ? d.events.map((ev) => eventCardHTML(ev) + '').join('') : emptyBox('No suggestions yet.');
    } catch (e) { rec.innerHTML = ''; }
  }
}

async function initDiscovery() {
  const list = $('#eventsList');
  const f = { q: $('#searchInput'), category: $('#categoryFilter'), city: $('#cityFilter'), from: $('#fromFilter'), to: $('#toFilter'),
    price_min: $('#priceMin'), price_max: $('#priceMax'), format: $('#formatFilter'), kind: $('#kindFilter'), sort: $('#sortFilter') };
  const count = $('#resultCount');
  let page = 1;

  // Fill dropdowns from the server
  try {
    const { categories } = await api('/api/categories');
    f.category.innerHTML = '<option value="">All categories</option>' + categories.map((c) => `<option>${escapeHtml(c.name)}</option>`).join('');
  } catch (e) { /* keep defaults */ }

  const params = new URLSearchParams(location.search);
  Object.entries(f).forEach(([k, el]) => { if (el && params.get(k)) el.value = params.get(k); });
  if (params.get('organizer')) f.organizerId = params.get('organizer');

  async function load() {
    list.innerHTML = skeletonCards(6);
    count.textContent = '';
    const query = {};
    Object.entries(f).forEach(([k, el]) => { if (el && el.value) query[k] = el.value; });
    if (f.organizerId) query.organizer = f.organizerId;
    query.page = page; query.limit = 12;
    try {
      const data = await api('/api/events?' + qs(query));
      if (!data.events.length) {
        list.innerHTML = emptyBox('No events match your search. Try changing the filters.', '<button type="button" class="btn btn-primary" id="resetFilters">Clear filters</button>');
        const r = $('#resetFilters'); if (r) r.addEventListener('click', reset);
        $('#pager').innerHTML = '';
        return;
      }
      count.textContent = `${data.total} event${data.total === 1 ? '' : 's'} found`;
      list.innerHTML = data.events.map(eventCardHTML).join('');
      $('#pager').innerHTML = pagerHTML(data.page, data.pages);
      bindPager($('#pager'), (p) => { page = p; load(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    } catch (err) { list.innerHTML = errorBox(err.message); }
  }
  function reset() { Object.values(f).forEach((el) => { if (el && el.tagName) el.value = el.id === 'sortFilter' ? 'date' : ''; }); f.organizerId = null; page = 1; load(); }

  const reload = () => { page = 1; load(); };
  const slow = debounce(reload, 350);
  [f.q, f.city, f.price_min, f.price_max].forEach((el) => el && el.addEventListener('input', slow));
  [f.category, f.from, f.to, f.format, f.kind, f.sort].forEach((el) => el && el.addEventListener('change', reload));
  $('#clearFilters').addEventListener('click', reset);
  load();
}
