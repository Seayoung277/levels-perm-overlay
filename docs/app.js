/* PERM Friendliness site — static, no dependencies. Routes: #/ (ranking), #/c/<slug> (detail). */
(() => {
  'use strict';

  const STATUS = {
    active: { rank: 0, tier: 'good', label: 'PERM friendly' },
    selective: { rank: 1, tier: 'warn', label: 'Selective filing' },
    slowing: { rank: 2, tier: 'warn', label: 'Filing cooling — at risk' },
    paused: { rank: 3, tier: 'bad', label: 'PERM paused / weak' },
    low: { rank: 4, tier: 'none', label: 'Not enough data' },
  };
  const WHY = {
    active: 'Filing at or near its usual pace, across its usual range of roles, relative to the overall PERM market.',
    selective: 'Still filing, but for far fewer occupations than usual — PERM may only be offered for certain roles.',
    slowing: 'Filing noticeably less than its 3-year norm relative to the market — a pause could follow.',
    slowingDrop: 'Filings dropped sharply in the last two quarters — a pause could follow.',
    paused: 'Filing far below its 3-year norm — likely a PERM pause or very limited sponsorship.',
    low: 'Too few filings to judge how PERM-friendly this employer is.',
  };
  const PAGE = 100;
  const app = document.getElementById('app');
  let DATA = null, ROWS = [];
  const ui = { q: '', show: new Set(Object.keys(STATUS)), sort: 'default', dir: 1, page: 0 };

  // ---------- helpers ----------
  const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : '—');
  const pct = (r) => (typeof r === 'number' ? `${Math.round(r * 100)}%` : '—');
  const trendPct = (m) => (typeof m === 'number' ? `${m >= 1 ? '+' : ''}${Math.round((m - 1) * 100)}%` : '—');
  const month = (ym) => {
    if (!ym) return '—';
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'short', year: 'numeric' });
  };
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  }
  function svg(tag, attrs, ...kids) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    for (const kid of kids.flat(Infinity)) if (kid != null) el.append(kid.nodeType ? kid : String(kid));
    return el;
  }
  const st = (c) => STATUS[(c.activity || {}).status] || STATUS.low;
  const badge = (c) => h('span', { class: `badge ${st(c).tier}` }, h('span', { class: 'dot' }), st(c).label);

  // ---------- ranking ----------
  function sortRows() {
    const key = {
      default: (c) => [st(c).rank, -(c.activity.recent_12m || 0)],
      name: (c) => [c.display_name.toLowerCase()],
      recent: (c) => [-(c.activity.recent_12m || 0)],
      base: (c) => [-(c.activity.baseline_per_yr || 0)],
      trend: (c) => [-(c.activity.momentum ?? -1)],
      last: (c) => [-(Number((c.activity.last_filed || '0').replace('-', '')))],
      approval: (c) => [-(c.approval_rate ?? -1)],
    }[ui.sort];
    ROWS.sort((a, b) => {
      const ka = key(a), kb = key(b);
      for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return (ka[i] < kb[i] ? -1 : 1) * ui.dir;
      return 0;
    });
  }

  function renderRanking() {
    document.title = 'Software Engineer PERM Friendliness Ranking';
    const q = ui.q.trim().toLowerCase();
    const filtered = ROWS.filter((c) => ui.show.has(c.activity.status || 'low') &&
      (!q || c.display_name.toLowerCase().includes(q) || c.slug.includes(q) ||
        (c.legal_entities || []).some((e) => e.toLowerCase().includes(q))));
    const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
    ui.page = Math.min(ui.page, pages - 1);
    const slice = filtered.slice(ui.page * PAGE, (ui.page + 1) * PAGE);
    const am = DATA._meta.activity || {};

    const legend = h('div', { class: 'legend' }, Object.entries(STATUS).map(([k, s]) => {
      const n = ROWS.filter((c) => (c.activity.status || 'low') === k).length;
      return h('label', { class: s.tier },
        h('input', { type: 'checkbox', checked: ui.show.has(k), onchange: (e) => {
          e.target.checked ? ui.show.add(k) : ui.show.delete(k); ui.page = 0; renderRanking();
        } }),
        h('span', { class: 'dot' }), `${s.label} (${fmt(n)})`);
    }));

    const search = h('input', { type: 'search', placeholder: 'Search company or legal entity…', value: ui.q,
      oninput: (e) => { ui.q = e.target.value; ui.page = 0; renderRanking(); restoreFocus(); } });

    const col = (key, label, cls) => h('th', { class: cls, onclick: () => {
      if (ui.sort === key) ui.dir *= -1; else { ui.sort = key; ui.dir = 1; }
      sortRows(); renderRanking();
    } }, label, ui.sort === key ? (ui.dir === 1 ? ' ▾' : ' ▴') : '');

    const table = h('table', {},
      h('thead', {}, h('tr', {},
        h('th', { class: 'num' }, '#'), col('name', 'Company'), col('default', 'PERM friendliness'),
        col('recent', 'Filed, last 4 qtrs', 'num'), col('base', '3-yr norm / yr', 'num'),
        col('trend', 'Trend vs norm', 'num'), col('last', 'Latest filing', 'num'),
        col('approval', `Approval (${DATA._meta.latest_fy || 'latest FY'})`, 'num'))),
      h('tbody', {}, slice.map((c, i) => h('tr', {},
        h('td', { class: 'num' }, ui.page * PAGE + i + 1),
        h('td', {}, h('a', { href: `#/c/${encodeURIComponent(c.slug)}` }, c.display_name)),
        h('td', {}, badge(c)),
        h('td', { class: 'num' }, fmt(c.activity.recent_12m)),
        h('td', { class: 'num' }, fmt(c.activity.baseline_per_yr)),
        h('td', { class: 'num' }, trendPct(c.activity.momentum)),
        h('td', { class: 'num' }, month(c.activity.last_filed)),
        h('td', { class: 'num' }, pct(c.approval_rate))))));

    const pager = h('div', { class: 'pager' },
      h('button', { disabled: ui.page === 0, onclick: () => { ui.page--; renderRanking(); scrollTo(0, 0); } }, '← Prev'),
      h('span', { class: 'count' }, `Page ${ui.page + 1} of ${pages}`),
      h('button', { disabled: ui.page >= pages - 1, onclick: () => { ui.page++; renderRanking(); scrollTo(0, 0); } }, 'Next →'));

    app.replaceChildren(
      h('h1', {}, DATA._meta.role === 'swe' ? 'Software engineer PERM friendliness ranking' : 'PERM friendliness ranking'),
      h('p', { class: 'muted' }, `${fmt(ROWS.length)} employers, ranked from most to least PERM-friendly ${DATA._meta.role === 'swe' ? 'for software engineers (programmer, software developer, QA/test and web developer occupations) ' : ''}based on filing activity `,
        `(${am.window || ''}), not approval rate — a company can keep a high approval rate simply by filing less.`),
      legend,
      h('div', { class: 'controls' }, search, h('span', { class: 'count' }, `${fmt(filtered.length)} shown`)),
      table, pager, methodology());
  }
  function restoreFocus() {
    const el = app.querySelector('input[type=search]');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }

  function methodology() {
    return h('details', { class: 'method card', style: 'margin-top:16px' },
      h('summary', {}, 'How is PERM friendliness calculated?'),
      h('ul', {},
        h('li', {}, 'Only software-engineering occupations are counted (SOC 15-1251/1252/1253/1254 and their 2010 equivalents 15-1131–1134). Data scientists, IT managers, analysts, etc. are excluded.'),
        h('li', {}, 'Filings are grouped by filing date (RECEIVED_DATE), not decision date.'),
        h('li', {}, 'DOL only publishes decided cases, so recent quarters are under-counted for everyone. Each company is measured as its share of all PERM filings in a quarter, which cancels that effect.'),
        h('li', {}, 'Trend = share over the last 4 complete filing quarters ÷ share over the 3 years before.'),
        h('li', {}, 'Friendly: trend ≥ 60% of norm. Cooling: 25–60%, or a >75% drop in the last 2 quarters. Paused: < 25%. Selective: volume holds but fewer than half its usual occupations (SOC codes). Not enough data: < 10 filings/yr.'),
        h('li', {}, 'Employer legal names are normalized and subsidiaries merged; unusual names may be split or mismatched.')));
  }

  // ---------- detail ----------
  function shareChart(a, am) {
    const q = a.quarterly || [], qs = am.quarters || [], tot = am.quarter_totals || [];
    if (!q.length || q.length !== qs.length) return h('p', { class: 'muted' }, 'No filing-date data.');
    const share = q.map((v, i) => (tot[i] ? v / tot[i] : 0));
    const W = 520, H = 160, pad = 18, n = q.length, max = Math.max(...share, 1e-9);
    const slot = W / n, bw = Math.min(22, slot * 0.6);
    return svg('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', 'font-size': 10, fill: 'currentColor', role: 'img', 'aria-label': 'Quarterly filings share' },
      q.map((v, i) => {
        const hh = Math.max(1, (share[i] / max) * (H - pad * 2)), x = i * slot + (slot - bw) / 2, y = H - pad - hh;
        return [
          svg('rect', { x, y, width: bw, height: hh, rx: 2, fill: i >= n - 4 ? 'var(--accent)' : 'var(--bar)' },
            svg('title', {}, `${qs[i]}: ${fmt(v)} filed (${(share[i] * 100).toFixed(2)}% of all PERM filings)`)),
          v ? svg('text', { x: x + bw / 2, y: y - 3, 'text-anchor': 'middle' }, fmt(v)) : null,
          i % 2 === 0 ? svg('text', { x: x + bw / 2, y: H - 3, 'text-anchor': 'middle' }, qs[i].replace('20', "'")) : null,
        ];
      }));
  }
  function fyChart(trend) {
    if (!trend || !trend.length) return h('p', { class: 'muted' }, 'No data.');
    const W = 520, H = 150, pad = 18, n = trend.length, max = Math.max(1, ...trend.map((t) => t.certified || 0));
    const slot = W / n, bw = Math.min(36, slot * 0.6);
    return svg('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', 'font-size': 10, fill: 'currentColor', role: 'img', 'aria-label': 'Certified by decision year' },
      trend.map((t, i) => {
        const hh = Math.max(1, ((t.certified || 0) / max) * (H - pad * 2)), x = i * slot + (slot - bw) / 2, y = H - pad - hh;
        return [
          svg('rect', { x, y, width: bw, height: hh, rx: 3, fill: i === n - 1 ? 'var(--good)' : 'var(--bar)' },
            svg('title', {}, `${t.fy}: ${fmt(t.certified)} certified, ${fmt(t.denied)} denied, ${fmt(t.withdrawn)} withdrawn`)),
          svg('text', { x: x + bw / 2, y: y - 3, 'text-anchor': 'middle' }, fmt(t.certified)),
          svg('text', { x: x + bw / 2, y: H - 3, 'text-anchor': 'middle' }, t.fy.replace('FY20', 'FY')),
        ];
      }));
  }

  function renderDetail(slug) {
    const c = DATA.companies[slug];
    if (!c) {
      app.replaceChildren(h('p', {}, h('a', { href: '#/' }, '← Back to ranking')),
        h('h1', {}, 'Company not found'), h('p', { class: 'muted' }, `No PERM data for “${slug}”.`));
      return;
    }
    document.title = `${c.display_name} — PERM friendliness`;
    const a = c.activity || {}, am = DATA._meta.activity || {}, s = c.stats || {}, status = st(c);
    const rank = ROWS.findIndex((x) => x.slug === slug) + 1;
    const why = a.status === 'slowing' && a.recent_drop ? WHY.slowingDrop : WHY[a.status] || WHY.low;
    const levels = `https://www.levels.fyi/companies/${encodeURIComponent(slug)}`;

    app.replaceChildren(
      h('p', {}, h('a', { href: '#/' }, '← Back to ranking')),
      h('div', { class: 'detail' },
        h('h1', {}, c.display_name),
        h('div', { class: `status ${status.tier}` }, h('span', { class: 'dot', style: 'width:14px;height:14px' }), status.label),
        h('p', { class: 'muted' }, why, ` Ranked #${fmt(rank)} of ${fmt(ROWS.length)} (default ranking).`),
        h('a', { class: 'cta', href: levels, target: '_blank', rel: 'noopener' }, `View ${c.display_name} on Levels.fyi ↗`),
        h('div', { class: 'grid2' },
          h('section', { class: 'card' }, h('h2', {}, `Software-engineer filings · ${am.window || ''}`),
            h('div', { class: 'kv' },
              h('span', {}, 'Filed, last 4 complete quarters'), h('span', {}, fmt(a.recent_12m)),
              h('span', {}, '3-yr norm, per year'), h('span', {}, fmt(a.baseline_per_yr)),
              h('span', {}, 'Trend vs norm (market-adjusted)'), h('span', {}, trendPct(a.momentum)),
              h('span', {}, 'Occupations filed, last 4 qtrs'), h('span', {}, a.roles_baseline ? `${fmt(a.roles_recent)} (norm ~${a.roles_baseline})` : fmt(a.roles_recent)),
              h('span', {}, 'Latest filing seen'), h('span', {}, month(a.last_filed)),
              h('span', {}, `Software share of all its PERM cases (${c.latest_fy || 'latest FY'})`), h('span', {}, c.swe_share_latest == null ? '—' : `${pct(c.swe_share_latest)} of ${fmt(c.all_roles_latest)}`))),
          h('section', { class: 'card' }, h('h2', {}, `${c.latest_fy || 'Latest'} software-engineer decisions`),
            h('div', { class: 'kv' },
              h('span', {}, 'Approval rate'), h('span', {}, pct(c.approval_rate)),
              h('span', {}, 'Certified'), h('span', {}, fmt(s.certified)),
              h('span', {}, 'Certified-Expired'), h('span', {}, fmt(s.certified_expired)),
              h('span', {}, 'Denied'), h('span', {}, fmt(s.denied)),
              h('span', {}, 'Withdrawn'), h('span', {}, fmt(s.withdrawn))),
            h('p', { class: 'muted', style: 'font-size:12px;margin:8px 0 0' }, 'Approval = (certified + certified-expired) ÷ all decided cases.'))),
        h('section', { class: 'card', style: 'margin-top:16px' },
          h('h2', {}, 'Quarterly filings by filing date (height = share of all PERM filings)'), shareChart(a, am),
          h('p', { class: 'muted', style: 'font-size:12px' }, `Blue = the last 4 complete quarters. Filings after ${am.filed_cutoff || 'the cutoff'} are mostly still pending at DOL and not yet published.`)),
        h('div', { class: 'grid2' },
          h('section', { class: 'card' }, h('h2', {}, 'Certified by decision year'), fyChart(c.trend)),
          h('section', { class: 'card' }, h('h2', {}, 'Top roles filed, last 4 qtrs'),
            (a.top_roles || []).length
              ? h('ul', {}, a.top_roles.map(([t, f]) => h('li', {}, `${t} — ${Math.round(f * 100)}%`)))
              : h('p', { class: 'muted' }, 'No recent filings.'),
            h('h2', { style: 'margin-top:14px' }, 'Top worksite states'),
            h('div', { class: 'chips' }, (c.top_states || []).map((x) => h('span', { class: 'chip' }, x))))),
        h('section', { class: 'card', style: 'margin-top:16px' }, h('h2', {}, 'Legal entities matched'),
          h('ul', {}, (c.legal_entities || []).map((e) => h('li', {}, e))))));
    scrollTo(0, 0);
  }

  // ---------- routing ----------
  function route() {
    const m = location.hash.match(/^#\/c\/(.+)$/);
    if (m) renderDetail(decodeURIComponent(m[1])); else renderRanking();
  }

  fetch('data/perm_summary.json')
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then((d) => {
      DATA = d;
      const latest = Object.values(d.companies).find((c) => c.latest_fy);
      d._meta.latest_fy = latest && latest.latest_fy;
      ROWS = Object.entries(d.companies).map(([slug, c]) => Object.assign(c, { slug, activity: c.activity || { status: 'low' } }));
      sortRows();
      document.getElementById('source').textContent =
        `Source: ${d._meta.source || 'DOL OFLC PERM Disclosure Data'} · ${d._meta.data_as_of || ''} · filing activity through ${(d._meta.activity || {}).filed_cutoff || '—'}`;
      addEventListener('hashchange', route);
      route();
    })
    .catch((e) => app.replaceChildren(h('p', {}, `Failed to load data: ${e.message}`)));
})();
