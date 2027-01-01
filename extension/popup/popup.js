'use strict';

const $ = (id) => document.getElementById(id);
let selectedKey = null;

function send(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (resp) => {
      if (chrome.runtime.lastError) return reject(chrome.runtime.lastError);
      if (!resp || !resp.ok) return reject(new Error((resp && resp.error) || 'Unknown error'));
      resolve(resp.result);
    });
  });
}

function status(msg) { $('status').textContent = msg; }

function renderAliases(aliases) {
  const ul = $('aliases');
  ul.textContent = '';
  const entries = Object.entries(aliases || {});
  if (!entries.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'None';
    ul.appendChild(li);
    return;
  }
  for (const [from, to] of entries) {
    const li = document.createElement('li');
    li.textContent = `${from} → ${to} `;
    const btn = document.createElement('button');
    btn.textContent = '×';
    btn.title = 'Remove';
    btn.addEventListener('click', async () => {
      const r = await send({ type: 'setAlias', from, to: null });
      renderAliases(r.aliases);
    });
    li.appendChild(btn);
    ul.appendChild(li);
  }
}

async function init() {
  try {
    const { meta, settings, count } = await send({ type: 'getMeta' });
    $('asof').textContent = `Data as of ${meta.data_as_of || 'unknown'} · ${count} companies`;
    $('enabled').checked = settings.enabled;
    renderAliases(settings.aliases);
  } catch (e) {
    $('asof').textContent = `Error loading data: ${e.message}`;
  }

  // Prefill slug from active tab (tab.url is visible for levels.fyi via host_permissions).
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const m = tab && tab.url && /levels\.fyi\/companies\/([^\/?#]+)/.exec(tab.url);
    if (m) $('from').value = decodeURIComponent(m[1]).toLowerCase();
  } catch (_) { /* ignore */ }
}

$('enabled').addEventListener('change', (e) => send({ type: 'setEnabled', enabled: e.target.checked }));

let searchTimer;
$('query').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  selectedKey = null;
  searchTimer = setTimeout(async () => {
    const results = await send({ type: 'search', query: e.target.value }).catch(() => []);
    const ul = $('results');
    ul.textContent = '';
    for (const r of results) {
      const li = document.createElement('li');
      li.textContent = `${r.display_name} (${r.key})`;
      li.addEventListener('click', () => {
        selectedKey = r.key;
        ul.querySelectorAll('li').forEach((x) => x.classList.remove('sel'));
        li.classList.add('sel');
      });
      ul.appendChild(li);
    }
  }, 150);
});

$('save').addEventListener('click', async () => {
  const from = $('from').value.trim();
  if (!from) return status('Enter a levels.fyi slug.');
  if (!selectedKey) return status('Pick a dataset company from search results.');
  try {
    const r = await send({ type: 'setAlias', from, to: selectedKey });
    renderAliases(r.aliases);
    status(`Saved: ${from} → ${selectedKey}`);
  } catch (e) { status(e.message); }
});

init();
