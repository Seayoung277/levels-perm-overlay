// Content script: reads ONLY location.pathname to get the company slug.
// Never reads or transmits any compensation data from the page.
(() => {
  'use strict';

  const COMPANY_RE = /^\/companies\/([^\/?#]+)/;
  const IGNORED = new Set(['', 'search', 'all', 'compare', 'index', 'list']);
  const H1_TIMEOUT_MS = 4000;
  const HOST_ATTR = 'data-perm-overlay-slug';

  let currentSlug = null;   // slug currently rendered (or being rendered)
  let renderToken = 0;      // invalidates stale async work on navigation
  let lastPath = null;

  // ---------- helpers ----------
  const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : '—');
  const pct = (r) => (typeof r === 'number' ? `${Math.round(r * 100)}%` : '—');
  const shortFy = (fy) => String(fy || '').replace(/^FY20/, 'FY');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function slugFromPath(path) {
    const m = COMPANY_RE.exec(path);
    if (!m) return null;
    const slug = decodeURIComponent(m[1]).toLowerCase();
    return IGNORED.has(slug) ? null : slug;
  }

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError || !resp || !resp.ok) return resolve(null);
          resolve(resp.result);
        });
      } catch (_) { resolve(null); } // extension context invalidated
    });
  }

  // Pill color reflects *filing activity*, not approval rate: a company can keep a
  // high approval rate precisely by filing fewer cases.
  const STATUS = {
    active: { tier: 'good', label: 'PERM friendly', short: 'Friendly' },
    selective: { tier: 'warn', label: 'Selective filing', short: 'Selective' },
    slowing: { tier: 'warn', label: 'Filing cooling — at risk', short: 'Cooling' },
    paused: { tier: 'bad', label: 'PERM paused / weak', short: 'Paused' },
    low: { tier: 'none', label: 'Not enough data', short: 'Low volume' },
  };
  function tier(company) {
    const st = company && company.activity && company.activity.status;
    return (STATUS[st] || STATUS.low).tier;
  }

  // levels.fyi company info grid: <h6>1,576,000</h6><span># of Employees</span>.
  // Only this headcount figure is read — never any compensation data.
  function readHeadcount() {
    for (const cap of document.querySelectorAll('span')) {
      if (cap.textContent.trim().toLowerCase() !== '# of employees') continue;
      const val = cap.previousElementSibling && cap.previousElementSibling.textContent;
      const n = parseInt(String(val || '').replace(/[^0-9]/g, ''), 10);
      if (n > 0) return n;
    }
    return null;
  }

  function monthLabel(ym) {
    if (!ym) return 'n/a';
    const [y, m] = ym.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'short', year: 'numeric' });
  }

  // Quarterly filings as a share of all employers' filings that quarter, so the DOL
  // backlog (which hits everyone equally) doesn't look like a company slowdown.
  function activitySvg(a, am) {
    const q = (a && a.quarterly) || [], qs = (am && am.quarters) || [], tot = (am && am.quarter_totals) || [];
    if (!q.length || q.length !== qs.length) return '<div class="sub">No filing-date data.</div>';
    const share = q.map((v, i) => (tot[i] ? v / tot[i] : 0));
    const W = 290, H = 70, pad = 12, n = q.length, max = Math.max(...share, 1e-9);
    const slot = W / n, bw = Math.min(14, slot * 0.6);
    const bars = q.map((v, i) => {
      const h = Math.max(1, (share[i] / max) * (H - pad * 2));
      const x = i * slot + (slot - bw) / 2, y = H - pad - h;
      const fill = i >= n - 4 ? '#3b82f6' : 'var(--bar)';
      const lab = i % 4 === 0 || i === n - 1 ? `<text x="${x + bw / 2}" y="${H - 1}" text-anchor="middle">${esc(qs[i].replace('20', "'"))}</text>` : '';
      return `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="2" fill="${fill}"><title>${esc(qs[i])}: ${fmt(v)} filed (${(share[i] * 100).toFixed(2)}% of all PERM filings)</title></rect>${lab}`;
    }).join('');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Quarterly filings share">${bars}</svg>`;
  }

  const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  function findHeading(slug, company) {
    // levels.fyi company header: [class*=companyInfoContainer] > ... > h5[class*=companyName]
    // (CSS-module hash prefix like "EEJ_Ja_" may change, so match by substring).
    const nameEl = document.querySelector(
      '[class*="companyInfoContainer"] [class*="companyName"]:not([class*="companyNameContainer"])'
    );
    if (nameEl) return nameEl;
    const h1s = Array.from(document.querySelectorAll('h1'));
    if (!h1s.length) return null;
    const targets = [squash(slug), squash(company && company.display_name)].filter(Boolean);
    const match = h1s.find((h) => {
      const t = squash(h.textContent);
      return t && targets.some((x) => t.includes(x) || x.includes(t));
    });
    // Fallback: first visible h1 if it's the only one (likely the page title).
    return match || (h1s.length === 1 ? h1s[0] : null);
  }

  function waitForHeading(slug, company, token) {
    return new Promise((resolve) => {
      const found = findHeading(slug, company);
      if (found) return resolve(found);
      const obs = new MutationObserver(() => {
        if (token !== renderToken) { obs.disconnect(); clearTimeout(t); return resolve(null); }
        const h = findHeading(slug, company);
        if (h) { obs.disconnect(); clearTimeout(t); resolve(h); }
      });
      obs.observe(document.body, { childList: true, subtree: true });
      const t = setTimeout(() => { obs.disconnect(); resolve(null); }, H1_TIMEOUT_MS);
    });
  }

  function removeAll() {
    document.querySelectorAll(`[${HOST_ATTR}]`).forEach((el) => el.remove());
    document.querySelectorAll("[data-perm-overlay-popover]").forEach((el) => el.remove());
  }

  // ---------- rendering ----------
  const STYLES = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .wrap { position: relative; display: inline-flex; align-items: center;
      font: 500 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      --bg: #ffffff; --fg: #1f2937; --muted: #6b7280; --border: rgba(0,0,0,.12); --bar: #94a3b8; --shadow: 0 10px 30px rgba(0,0,0,.18);
    }
    @media (prefers-color-scheme: dark) {
      .wrap { --bg: #1f2430; --fg: #e5e7eb; --muted: #9ca3af; --border: rgba(255,255,255,.14); --bar: #64748b; --shadow: 0 10px 30px rgba(0,0,0,.5); }
    }
    .pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px;
      border: 1px solid var(--border); background: var(--bg); color: var(--fg); cursor: pointer; white-space: nowrap;
      font: inherit; }
    .pill:hover { filter: brightness(0.97); }
    .pill:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
    .good .dot { background: #16a34a; } .warn .dot { background: #f59e0b; }
    .bad .dot { background: #dc2626; }  .none .dot { background: #9ca3af; }
    .card { position: fixed; z-index: 2147483647; width: 320px; max-height: calc(100vh - 24px); overflow: auto;
      background: var(--bg); color: var(--fg); border: 1px solid var(--border); border-radius: 12px;
      box-shadow: var(--shadow); padding: 14px; font-weight: 400; font-size: 12px; line-height: 1.4; }
    .card[hidden] { display: none; }
    h3 { margin: 0 0 2px; font-size: 14px; font-weight: 600; }
    .sub { color: var(--muted); margin-bottom: 10px; }
    .rate { font-size: 22px; font-weight: 700; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 12px; margin: 8px 0 12px; }
    .grid span:nth-child(even) { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }
    .sec { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 10px 0 4px; }
    ul { margin: 0; padding-left: 16px; } li { margin: 1px 0; word-break: break-word; }
    .chips { display: flex; flex-wrap: wrap; gap: 4px; }
    .chip { border: 1px solid var(--border); border-radius: 6px; padding: 1px 6px; font-size: 11px; }
    svg text { fill: var(--muted); font-size: 10px; }
    .foot { margin-top: 12px; padding-top: 8px; border-top: 1px solid var(--border); color: var(--muted); font-size: 10.5px; }
  `;

  function trendSvg(trend) {
    if (!Array.isArray(trend) || !trend.length) return '<div class="sub">No trend data.</div>';
    const W = 290, H = 80, pad = 14, n = trend.length;
    const max = Math.max(1, ...trend.map((t) => t.certified || 0));
    const slot = W / n, bw = Math.min(40, slot * 0.55);
    const bars = trend.map((t, i) => {
      const h = Math.max(2, ((t.certified || 0) / max) * (H - pad * 2));
      const x = i * slot + (slot - bw) / 2, y = H - pad - h;
      const fill = i === n - 1 ? '#16a34a' : 'var(--bar)';
      return `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="3" fill="${fill}"><title>${esc(t.fy)}: ${fmt(t.certified)} certified, ${fmt(t.denied)} denied, ${fmt(t.withdrawn)} withdrawn</title></rect>
        <text x="${x + bw / 2}" y="${y - 3}" text-anchor="middle">${fmt(t.certified)}</text>
        <text x="${x + bw / 2}" y="${H - 2}" text-anchor="middle">${esc(shortFy(t.fy))}</text>`;
    }).join('');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Certified filings trend">${bars}</svg>`;
  }

  function pillLabel(company) {
    if (!company) return 'PERM: no data';
    const a = company.activity || {};
    const st = STATUS[a.status] || STATUS.low;
    return a.status === 'low' ? `SWE PERM: ${st.short}` : `SWE PERM: ${st.short} · ${fmt(a.recent_12m)}/yr`;
  }

  function compactLabel(company) {
    const st = (company && company.activity && STATUS[company.activity.status]) || STATUS.low;
    return company ? st.short : 'No data';
  }

  function cardHtml(company, meta, slug) {
    const source = `Source: ${esc(meta.source || 'DOL OFLC PERM Disclosure Data')} · ${esc(meta.data_as_of || '')}`;
    const disclaimer = 'Disclosure data lags real-time filings and may not reflect all entities. Not legal advice.';
    if (!company) {
      return `<h3>No PERM data found</h3>
        <div class="sub">No match for “${esc(slug)}”. Add an alias override from the extension popup.</div>
        <div class="foot">${source}<br>${disclaimer}</div>`;
    }
    const s = company.stats || {};
    const states = (company.top_states || []).map((x) => `<span class="chip">${esc(x)}</span>`).join('');
    const ents = (company.legal_entities || []).slice(0, 8).map((e) => `<li>${esc(e)}</li>`).join('');
    const a = company.activity || {}, am = meta.activity || {};
    const st = STATUS[a.status] || STATUS.low;
    const mom = typeof a.momentum === 'number'
      ? `${a.momentum >= 1 ? '+' : ''}${Math.round((a.momentum - 1) * 100)}% vs 3-yr baseline (market-adjusted)` : '';
    const hc = readHeadcount();
    const per1k = hc && a.recent_12m ? (a.recent_12m / hc) * 1000 : null;
    const why = {
      active: 'Filing at or near its usual pace, across its usual range of roles, relative to the overall PERM market.',
      selective: `Still filing, but for far fewer occupations than usual (${a.roles_recent} vs ~${a.roles_baseline}/yr) — PERM may only be offered for certain roles.`,
      slowing: a.recent_drop ? 'Filings dropped sharply in the last two quarters — a pause could follow.' : 'Filing noticeably less than its 3-year norm relative to the market — a pause could follow.',
      paused: 'Filing far below its 3-year norm — likely a PERM pause or very limited sponsorship.',
      low: 'Too few filings to judge how PERM-friendly this employer is.',
    }[a.status] || '';
    return `<h3>${esc(company.display_name)} — Software engineer PERM</h3>
      <div class="sub">Software-engineer filings by filing date · ${esc(am.window || '')}</div>
      <div class="${st.tier}"><span class="dot" style="display:inline-block;margin-right:6px"></span><span class="rate" style="font-size:18px">${esc(st.label)}</span></div>
      <div class="sub" style="margin-top:4px">${esc(why)}</div>
      <div class="grid">
        <span>Filed, last 4 qtrs</span><span>${fmt(a.recent_12m)}</span>
        <span>3-yr baseline, per yr</span><span>${fmt(a.baseline_per_yr)}</span>
        ${mom ? `<span>Trend</span><span>${esc(mom)}</span>` : ''}
        ${a.roles_baseline ? `<span>Occupations, last 4 qtrs</span><span>${fmt(a.roles_recent)} (norm ~${esc(a.roles_baseline)})</span>` : ''}
        <span>Latest filing seen</span><span>${esc(monthLabel(a.last_filed))}</span>
        ${per1k !== null ? `<span>Per 1k employees*</span><span>${per1k.toFixed(1)}</span>` : ''}
      </div>
      ${(a.top_roles || []).length ? `<div class="sec">Top roles filed, last 4 qtrs</div><ul>${a.top_roles.map(([t, f]) => `<li>${esc(t)} — ${Math.round(f * 100)}%</li>`).join('')}</ul>` : ''}
      <div class="sec">Quarterly filings (share of all PERM filings)</div>
      ${activitySvg(a, am)}
      <div class="sub" style="font-size:10.5px">Filings after ${esc(am.filed_cutoff || 'the cutoff')} are mostly still pending at DOL and not yet published.${per1k !== null ? ' *Uses levels.fyi global headcount; rough context only.' : ''}</div>
      <div class="sec">${esc(company.latest_fy)} software-engineer decisions</div>
      <div><span class="rate">${pct(company.approval_rate)}</span> <span class="sub">approval rate</span></div>
      <div class="grid">
        <span>Certified</span><span>${fmt(s.certified)}</span>
        <span>Certified-Expired</span><span>${fmt(s.certified_expired)}</span>
        <span>Denied</span><span>${fmt(s.denied)}</span>
        <span>Withdrawn</span><span>${fmt(s.withdrawn)}</span>
      </div>
      <div class="sec">Certified by decision year</div>
      ${trendSvg(company.trend)}
      ${ents ? `<div class="sec">Legal entities matched</div><ul>${ents}</ul>` : ''}
      ${states ? `<div class="sec">Top worksite states</div><div class="chips">${states}</div>` : ''}
      <div class="foot">${source}<br>${disclaimer}</div>`;
  }

  function buildWidget(slug, company, meta, floating, opts = {}) {
    const host = document.createElement('span');
    host.setAttribute(opts.attr || HOST_ATTR, slug);
    if (floating) {
      host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
    } else {
      host.style.cssText = `display:inline-flex;align-items:center;vertical-align:middle;margin-left:${opts.compact ? 8 : 10}px;flex:none;`;
    }
    const root = host.attachShadow({ mode: 'open' });
    const t = tier(company);
    const label = opts.compact ? compactLabel(company) : pillLabel(company);
    root.innerHTML = `<style>${STYLES}${opts.compact ? '.pill{padding:2px 8px;font-size:11px;gap:5px}' : ''}</style>
      <span class="wrap ${t} ${floating ? 'floating' : ''}">
        <button class="pill" type="button" aria-expanded="false" aria-haspopup="dialog" title="${esc(pillLabel(company))}">
          <span class="dot"></span><span>${esc(label)}</span>
        </button>
      </span>`;
    const pill = root.querySelector('.pill');

    // The popover lives in its own host on <body> so no page stacking context can cover it.
    // Created lazily on first open, and its document listeners exist only while open.
    let popHost = null, card = null;
    const ensurePop = () => {
      if (popHost) return;
      popHost = document.createElement('span');
      popHost.setAttribute('data-perm-overlay-popover', '');
      popHost.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;';
      const popRoot = popHost.attachShadow({ mode: 'open' });
      popRoot.innerHTML = `<style>${STYLES}</style>
        <div class="wrap ${t}"><div class="card" role="dialog" aria-label="PERM details" hidden>${cardHtml(company, meta, slug)}</div></div>`;
      popHost.addEventListener('click', (e) => e.stopPropagation());
      document.body.appendChild(popHost);
      card = popRoot.querySelector('.card');
    };
    const place = () => {
      if (!card || card.hidden) return;
      const r = pill.getBoundingClientRect();
      const cw = card.offsetWidth, ch = card.offsetHeight;
      const vw = window.innerWidth, vh = window.innerHeight;
      let left = floating ? r.right - cw : r.left;
      left = Math.max(8, Math.min(left, vw - cw - 8));
      let top = r.bottom + 8;
      if (floating || (top + ch > vh - 8 && r.top - ch - 8 >= 8)) top = r.top - ch - 8;
      top = Math.max(8, top);
      card.style.left = left + 'px';
      card.style.top = top + 'px';
    };
    const onDocClick = (e) => { const p = e.composedPath(); if (!p.includes(host) && !p.includes(popHost)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(false); pill.focus(); } };
    const listen = (on) => {
      const f = on ? 'addEventListener' : 'removeEventListener';
      document[f]('click', onDocClick, true);
      document[f]('keydown', onKey, true);
      window[f]('scroll', place, true);
      window[f]('resize', place);
    };
    const isOpen = () => !!card && !card.hidden;
    function setOpen(open) {
      if (open === isOpen()) return;
      if (open) {
        // Only one popover open at a time (matters on leaderboards with many pills).
        document.querySelectorAll('[data-perm-overlay-slug],[data-perm-overlay-lb]').forEach((el) => {
          if (el !== host && el._permClose) el._permClose();
        });
        ensurePop();
      }
      card.hidden = !open;
      pill.setAttribute('aria-expanded', String(open));
      listen(open);
      place();
    }

    pill.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); setOpen(!isOpen()); });
    // Block clicks inside the widget from reaching levels.fyi handlers / the enclosing company link.
    host.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
    host._permClose = () => setOpen(false);
    host._permCleanup = () => { if (isOpen()) listen(false); if (popHost) popHost.remove(); };
    return host;
  }

  function teardown() {
    document.querySelectorAll(`[${HOST_ATTR}]`).forEach((el) => { el._permCleanup && el._permCleanup(); });
    removeAll();
  }

  // ---------- main flow ----------
  async function render(slug) {
    const token = ++renderToken;
    currentSlug = slug;
    teardown();
    if (!slug) return;

    const data = await send({ type: 'lookup', slug });
    if (token !== renderToken || !data || !data.enabled) return;

    const heading = await waitForHeading(slug, data.company, token);
    if (token !== renderToken) return;

    teardown(); // defensive: guarantee no duplicates
    const widget = buildWidget(slug, data.company, data.meta, !heading);
    if (heading) {
      if (heading.tagName === 'H1') {
        heading.appendChild(widget);
      } else {
        // Put the pill inside the name element, on the same line, vertically centered.
        heading.style.display = 'flex';
        heading.style.alignItems = 'center';
        heading.style.flexWrap = 'nowrap';
        heading.appendChild(widget);
      }
    }
    else document.body.appendChild(widget);
  }

  // ---------- leaderboard / list pages ----------
  // Company rows link to /company/<slug>/salaries/. We read only that href slug — never row contents.
  const LB_ATTR = 'data-perm-overlay-lb';
  const LINK_RE = /^\/company\/([^\/?#]+)/;
  const lookupCache = new Map(); // slug -> Promise<lookup result>
  const isListPage = (path) => /^\/leaderboard(\/|$)/.test(path);
  const cachedLookup = (slug) => {
    if (!lookupCache.has(slug)) lookupCache.set(slug, send({ type: 'lookup', slug }));
    return lookupCache.get(slug);
  };

  function scanList() {
    const token = renderToken;
    document.querySelectorAll('a[href^="/company/"]').forEach((a) => {
      const name = a.querySelector('strong');
      if (!name) return; // only the company-name links, not other /company/ links
      const m = LINK_RE.exec(a.getAttribute('href'));
      if (!m) return;
      const slug = decodeURIComponent(m[1]).toLowerCase();
      const prev = a.querySelector(`[${LB_ATTR}]`);
      if (a.getAttribute('data-perm-overlay-done') === slug && prev) return;
      if (prev && prev.getAttribute(LB_ATTR) !== slug) { prev._permCleanup && prev._permCleanup(); prev.remove(); }
      if (a.getAttribute('data-perm-overlay-done') === slug) return; // lookup in flight
      a.setAttribute('data-perm-overlay-done', slug);
      cachedLookup(slug).then((data) => {
        if (token !== renderToken || !data || !data.enabled || !a.isConnected) return;
        if (a.getAttribute('data-perm-overlay-done') !== slug || a.querySelector(`[${LB_ATTR}]`)) return;
        name.after(buildWidget(slug, data.company, data.meta, false, { compact: true, attr: LB_ATTR }));
      });
    });
  }

  function teardownList() {
    document.querySelectorAll(`[${LB_ATTR}]`).forEach((el) => { el._permCleanup && el._permCleanup(); el.remove(); });
    document.querySelectorAll('[data-perm-overlay-done]').forEach((a) => a.removeAttribute('data-perm-overlay-done'));
  }

  // Re-attach if React re-rendered the heading and dropped our node.
  function ensureAttached() {
    if (!currentSlug) return;
    const existing = document.querySelector(`[${HOST_ATTR}="${CSS.escape(currentSlug)}"]`);
    if (!existing) render(currentSlug);
  }

  let checkScheduled = false;
  function checkRoute() {
    checkScheduled = false;
    const path = location.pathname;
    if (path !== lastPath) {
      lastPath = path;
      const slug = slugFromPath(path);
      if (slug !== currentSlug) render(slug);
      teardownList();
      if (isListPage(path)) scanList();
      return;
    }
    ensureAttached();
    if (isListPage(path)) scanList();
  }
  const scheduleCheck = () => {
    if (checkScheduled) return;
    checkScheduled = true;
    setTimeout(checkRoute, 250);
  };

  window.addEventListener('popstate', scheduleCheck);
  new MutationObserver(scheduleCheck).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(() => { if (location.pathname !== lastPath) scheduleCheck(); }, 1000); // pushState safety net

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.enabled || changes.aliases)) {
      const slug = slugFromPath(location.pathname);
      currentSlug = null;
      lookupCache.clear();
      teardownList();
      render(slug);
      if (isListPage(location.pathname)) scanList();
    }
  });

  checkRoute();
})();
