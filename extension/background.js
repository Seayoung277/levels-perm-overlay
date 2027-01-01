// MV3 service worker. May be torn down at any time: in-memory cache is a
// best-effort optimization; persistent state lives in chrome.storage.local.
'use strict';

const DEFAULT_SETTINGS = { enabled: true, aliases: {} }; // aliases: { levelsSlug: datasetKey }
let dataPromise = null;

function loadData() {
  if (!dataPromise) {
    dataPromise = fetch(chrome.runtime.getURL('data/perm_summary.json'))
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .catch((err) => {
        dataPromise = null; // allow retry
        throw err;
      });
  }
  return dataPromise;
}

async function getSettings() {
  const s = await chrome.storage.local.get(DEFAULT_SETTINGS);
  return { enabled: s.enabled !== false, aliases: s.aliases || {} };
}

function normalizeSlug(s) {
  return String(s || '').toLowerCase().trim().replace(/[^a-z0-9-]/g, '');
}

async function lookup(rawSlug) {
  const [data, settings] = await Promise.all([loadData(), getSettings()]);
  const slug = normalizeSlug(rawSlug);
  const key = settings.aliases[slug] || slug;
  return {
    enabled: settings.enabled,
    slug,
    key,
    meta: data._meta || {},
    company: (data.companies || {})[key] || null,
  };
}

async function search(query) {
  const data = await loadData();
  const q = String(query || '').toLowerCase().trim();
  if (!q) return [];
  const out = [];
  for (const [key, c] of Object.entries(data.companies || {})) {
    const hay = [key, c.display_name, ...(c.legal_entities || [])].join(' ').toLowerCase();
    if (hay.includes(q)) out.push({ key, display_name: c.display_name });
    if (out.length >= 20) break;
  }
  return out;
}

const handlers = {
  async lookup(msg) { return lookup(msg.slug); },
  async getMeta() {
    const [data, settings] = await Promise.all([loadData(), getSettings()]);
    return { meta: data._meta || {}, settings, count: Object.keys(data.companies || {}).length };
  },
  async setEnabled(msg) {
    await chrome.storage.local.set({ enabled: !!msg.enabled });
    return { ok: true };
  },
  async search(msg) { return search(msg.query); },
  async setAlias(msg) {
    const { aliases } = await getSettings();
    const from = normalizeSlug(msg.from);
    if (!from) throw new Error('Missing slug');
    if (msg.to) aliases[from] = normalizeSlug(msg.to);
    else delete aliases[from];
    await chrome.storage.local.set({ aliases });
    return { ok: true, aliases };
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const h = msg && handlers[msg.type];
  if (!h) return false;
  h(msg)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
  return true; // keep channel open for async response
});

chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get(null);
  const patch = {};
  if (cur.enabled === undefined) patch.enabled = true;
  if (!cur.aliases) patch.aliases = {};
  if (Object.keys(patch).length) await chrome.storage.local.set(patch);
});
