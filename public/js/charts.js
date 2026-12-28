// ============================================================
// charts.js - tiny dependency-free SVG charts (line, bar, grouped bar, horizontal bar, donut)
// ============================================================
const Charts = (() => {
  const COLORS = ['#007624', '#D2AC67', '#00A651', '#ED1C24', '#1f5fa8', '#8e5ea2', '#3c8f8f', '#7f8c8d'];
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const W = 600, H = 250, L = 46, R = 14, T = 14, B = 34;

  function niceMax(v) {
    if (v <= 0) return 4;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    const m = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
    return m < 10 ? Math.ceil(m / 4) * 4 : m; // small counts get whole-number ticks
  }
  const tick = (v) => (v >= 1e6 ? +(v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? +(v / 1e3).toFixed(1) + 'k' : String(Math.round(v * 10) / 10));
  function short(label) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(label);
    if (!m) return String(label).length > 14 ? String(label).slice(0, 13) + '…' : String(label);
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return m[3] === '01' && false ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }
  const empty = (el, msg) => { el.innerHTML = `<div class="chart-empty">${msg || 'No data for this period yet.'}</div>`; };
  const hasData = (arrs) => arrs.some((a) => a.some((v) => Number(v) > 0));

  function axes(max, labels, n, band) {
    let s = '';
    for (let i = 0; i <= 4; i++) {
      const y = T + ((H - T - B) * i) / 4;
      s += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="currentColor" opacity=".12"/>`;
      s += `<text x="${L - 6}" y="${y + 4}" text-anchor="end" font-size="11" fill="currentColor" opacity=".65">${tick(max - (max * i) / 4)}</text>`;
    }
    const step = Math.max(1, Math.ceil(n / 7));
    labels.forEach((l, i) => {
      if (i % step) return;
      s += `<text x="${band(i)}" y="${H - 10}" text-anchor="middle" font-size="11" fill="currentColor" opacity=".65">${esc(short(l))}</text>`;
    });
    return s;
  }

  function legend(series) {
    if (series.length < 2) return '';
    return `<div class="legend">${series.map((s, i) => `<span><i style="background:${s.color || COLORS[i]}"></i>${esc(s.name)}</span>`).join('')}</div>`;
  }

  function line(el, { labels, series, money, label }) {
    if (!labels || !hasData(series.map((s) => s.data))) return empty(el);
    const n = labels.length;
    const max = niceMax(Math.max(...series.flatMap((s) => s.data)));
    const x = (i) => (n === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (n - 1));
    const y = (v) => T + (H - T - B) * (1 - v / max);
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label || 'Line chart')}">${axes(max, labels, n, x)}`;
    series.forEach((s, k) => {
      const c = s.color || COLORS[k];
      const pts = s.data.map((v, i) => `${x(i)},${y(v)}`).join(' ');
      if (n > 1) svg += `<polygon points="${x(0)},${y(0)} ${pts} ${x(n - 1)},${y(0)}" fill="${c}" opacity=".10"/>`;
      svg += `<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round"/>`;
      if (n <= 40) s.data.forEach((v, i) => { svg += `<circle cx="${x(i)}" cy="${y(v)}" r="3.5" fill="${c}"><title>${esc(short(labels[i]))}: ${money ? 'KSh ' : ''}${Number(v).toLocaleString('en-KE')}</title></circle>`; });
    });
    el.innerHTML = svg + '</svg>' + legend(series);
  }

  function bars(el, { labels, series, money, label }) {
    if (!labels || !labels.length || !hasData(series.map((s) => s.data))) return empty(el);
    const n = labels.length, k = series.length;
    const max = niceMax(Math.max(...series.flatMap((s) => s.data)));
    const band = (W - L - R) / n;
    const bw = Math.min(40, (band * 0.72) / k);
    const cx = (i) => L + band * i + band / 2;
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label || 'Bar chart')}">${axes(max, labels, n, cx)}`;
    series.forEach((s, j) => {
      const c = s.color || COLORS[j];
      s.data.forEach((v, i) => {
        const h = (H - T - B) * (v / max);
        const bx = cx(i) - (bw * k) / 2 + j * bw;
        svg += `<rect x="${bx}" y="${H - B - h}" width="${bw - 2}" height="${h}" rx="3" fill="${c}"><title>${esc(short(labels[i]))} - ${esc(s.name || '')}: ${money ? 'KSh ' : ''}${Number(v).toLocaleString('en-KE')}</title></rect>`;
      });
    });
    el.innerHTML = svg + '</svg>' + legend(series);
  }

  function hbar(el, items, { money, label } = {}) {
    if (!items || !items.length || !items.some((i) => i.value > 0)) return empty(el);
    const max = Math.max(...items.map((i) => i.value));
    const rowH = 30, h = items.length * rowH + 10, lw = 130;
    let svg = `<svg viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(label || 'Bar chart')}">`;
    items.forEach((it, i) => {
      const bw = ((W - lw - 70) * it.value) / max;
      const y = 5 + i * rowH;
      svg += `<text x="${lw - 8}" y="${y + 17}" text-anchor="end" font-size="12" fill="currentColor">${esc(String(it.label).slice(0, 18))}</text>`;
      svg += `<rect x="${lw}" y="${y + 3}" width="${Math.max(2, bw)}" height="18" rx="4" fill="${COLORS[i % COLORS.length]}"><title>${esc(it.label)}: ${Number(it.value).toLocaleString('en-KE')}</title></rect>`;
      svg += `<text x="${lw + bw + 6}" y="${y + 17}" font-size="12" fill="currentColor" opacity=".75">${money ? 'KSh ' : ''}${Number(it.value).toLocaleString('en-KE')}</text>`;
    });
    el.innerHTML = svg + '</svg>';
  }

  function donut(el, items, { money, label } = {}) {
    const total = (items || []).reduce((s, i) => s + i.value, 0);
    if (!total) return empty(el);
    const r = 70, C = 2 * Math.PI * r;
    let off = 0;
    let svg = `<svg viewBox="0 0 240 190" role="img" aria-label="${esc(label || 'Donut chart')}"><g transform="translate(120 95) rotate(-90)">`;
    items.forEach((it, i) => {
      const len = (it.value / total) * C;
      svg += `<circle r="${r}" cx="0" cy="0" fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="30" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}"><title>${esc(it.label)}: ${Number(it.value).toLocaleString('en-KE')}</title></circle>`;
      off += len;
    });
    svg += `</g><text x="120" y="92" text-anchor="middle" font-size="22" font-weight="700" fill="currentColor">${money ? tick(total) : total.toLocaleString('en-KE')}</text><text x="120" y="110" text-anchor="middle" font-size="11" fill="currentColor" opacity=".65">total</text></svg>`;
    el.innerHTML = svg + `<div class="legend">${items.map((it, i) => `<span><i style="background:${COLORS[i % COLORS.length]}"></i>${esc(it.label)} (${Number(it.value).toLocaleString('en-KE')})</span>`).join('')}</div>`;
  }

  return { line, bars, hbar, donut, COLORS };
})();
