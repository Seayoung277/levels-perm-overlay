# Levels.fyi PERM Overlay

A Manifest V3 Chrome extension that shows a company's U.S. DOL OFLC **PERM labor certification** stats in a small badge next to the company title on `levels.fyi/companies/<slug>` pages, and a compact badge after every company name on leaderboard pages (`levels.fyi/leaderboard/...`).

**Privacy / scope:** the content script reads only `location.pathname` to get the company slug. On leaderboards it reads only the slug from each company link's `href` (`/company/<slug>/...`). It does not read, scrape, store, or send any Levels.fyi compensation data. All PERM data comes from the JSON file bundled with the extension. It makes no network requests.

## Layout

```
extension/
  manifest.json          MV3 manifest (permissions: storage; host: www.levels.fyi)
  background.js          Service worker: loads and caches the JSON, answers messages, stores settings
  content.js             Detects SPA route changes and injects the Shadow DOM badge and popover
  popup/popup.html|js    On/off toggle, data_as_of, alias overrides
  data/perm_summary.json Sample dataset (amazon, google, meta, microsoft, salesforce, apple)
scripts/
  build_perm_data.py     Converts a DOL PERM .xlsx/.csv file into perm_summary.json
```

> The bundled `perm_summary.json` is built from the real DOL OFLC PERM disclosure files for FY2018–FY2026 (top 5,000 employers).

## What the pill shows: filing activity, not approval rate

A high approval rate can be misleading: a company can keep it high simply by filing fewer, safer cases. The pill therefore answers *"is this company still actively filing PERM?"*:

- Filings are bucketed by **filing date** (`RECEIVED_DATE`), not decision date.
- DOL only publishes decided cases, so recent filing quarters are under-counted for *everyone*. To cancel that, each company's filings are measured as a **share of all employers' filings** in the same quarter.
- **Momentum** = share over the last 4 complete filing quarters ÷ share over the 3 years before. A quarter is "complete" once DOL has published ≥50% of a typical quarter's volume.
- PERM-friendliness levels:
  - 🟢 **PERM friendly** — momentum ≥ 0.6 across its usual range of roles.
  - 🟡 **Selective filing** — volume holds up, but distinct occupations (SOC codes) filed in the last 4 quarters are < 50% of its yearly norm (PERM possibly limited to certain roles).
  - 🟡 **Filing cooling — at risk** — momentum 0.25–0.6, or a > 75% drop in the last 2 quarters.
  - 🔴 **PERM paused / weak** — momentum < 0.25.
  - ⚪ **Not enough data** — < 10 filings/yr.
- The popover also shows latest filing month, a 16-quarter market-share chart, approval rate for the latest decision year, and a rough *filings per 1k employees* using the `# of Employees` figure shown on the levels.fyi page (global headcount — context only; no compensation data is ever read).
- Inherent lag: the newest complete filing quarter is usually ~9–12 months old.

## Load unpacked in Chrome

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder.
3. Visit https://www.levels.fyi/companies/amazon.

## Verification steps

1. **Badge placement:** on `/companies/amazon`, a pill like `● PERM: Friendly · 1,318/yr` appears inline, right of the company name. Green = friendly, yellow = selective or cooling, red = paused, gray = not enough data.
2. **Popover:** click the pill to open a card with the activity status and reason, filing counts vs 3-yr baseline, a quarterly share chart, the approval rate and status counts, a by-decision-year chart, legal entities, top states, and a source footer. Click outside it or press `Esc` to close it.
3. **SPA navigation:** move from Amazon to Google (or to `/companies/amazon/salaries/...`) using in-site links. The badge updates without a reload, and DevTools shows exactly one `[data-perm-overlay-slug]` element.
4. **Non-company routes:** on `/` or `/leaderboard`, no badge appears.
5. **Unknown company:** on something like `/companies/some-startup`, a gray `PERM: no data` pill appears.
6. **Fallback:** if no matching `<h1>` shows up within about 4s, the pill floats in the bottom-right corner instead.
7. **Leaderboard:** open `/leaderboard/Software-Engineer/Entry-Level-Engineer/country/United-States/`. Every company name gets a compact status badge. Clicking a badge opens its card without following the link, and only one card is open at a time. Changing filters updates the badges.
8. **Popup:** the toggle hides or shows the badge on open tabs right away. To test an alias, enter slug `aws`, search "amazon", pick it, and save. `/companies/aws` then shows Amazon's data.
8. **Isolation:** in DevTools, the badge lives under a `#shadow-root (open)`, so page styles don't affect it.
9. **MV3 lifecycle:** in `chrome://extensions`, click the service worker's "Inspect" link and stop it, then reload a company page. The badge still loads because the worker restarts and reloads the JSON.

## Rebuilding data from DOL OFLC files

Download the PERM disclosure files from the DOL OFLC Performance Data page, e.g. `PERM_Disclosure_Data_FY2026_Q4.xlsx`, plus the prior years if you want the trend chart.

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install pandas openpyxl

# Latest file first; pass every older year as --prior (≥4 years recommended for the 3-yr baseline).
python scripts/build_perm_data.py ~/Downloads/PERM_Disclosure_Data_FY2026_Q4.xlsx \
  --prior ~/Downloads/PERM_Disclosure_Data_FY2025_Q4.xlsx \
  --prior ~/Downloads/PERM_Disclosure_Data_FY2024_Q4.xlsx \
  --prior ~/Downloads/PERM_Disclosure_Data_FY2023_Q4.xlsx \
  --data-as-of "FY2026 Q4 (through Sep 30, 2026)" \
  --top 5000
```

- The fiscal year is read from each filename (`FY2026`). Use `--fy` / `--prior-fy` if a filename doesn't include it.
- `EMPLOYER_NAME` is lowercased, and punctuation and legal suffixes (Inc, LLC, Corp, Ltd, …) are removed. Names are then mapped through `ALIAS_MAP` at the top of the script. Edit that map to merge subsidiaries (e.g. `"tableau software" → "salesforce"`). Its keys must be in normalized form.
- Employers not in the map get a slug made from their normalized name, e.g. `acme-widgets`.
- `approval_rate = (certified + certified_expired) / (certified + certified_expired + denied + withdrawn)`.
- In the trend, `certified` includes Certified-Expired.
- After rebuilding, click **Reload** on the extension in `chrome://extensions`.

## Notes

- There's no `eval`, no inline scripts, and no remote code or CDN assets. The icons and chart are inline SVG.
- All text inserted into the Shadow DOM is HTML-escaped. The popup builds its DOM with `textContent`.
- The `<h1>` match is heuristic: it compares letters and digits only against the slug or display name. If Levels.fyi changes its markup, the widget falls back to the floating pill.

## Website (GitHub Pages)

`docs/` is a static site published at https://seayoung277.github.io/levels-perm-overlay/

- `#/` ranks every employer from most to least PERM-friendly. You can search it, filter by status, and sort by column.
- `#/c/<slug>` is a detail page for one company. It shows the filing trend, decisions, roles, entities, and a link to the company's Levels.fyi page.

`build_perm_data.py` writes `docs/data/perm_summary.json` automatically. Preview locally with `python3 -m http.server -d docs`.

## Software-engineer focus

By default, the builder (`--role swe`) counts only software-engineering occupations (SOC codes):

- 2018 codes: 15-1251 programmers, 15-1252 software developers, 15-1253 QA/testers, 15-1254 web developers.
- Older files use the 2010 equivalents, 15-1131 to 15-1134.

All statuses, counts and charts are based on these software filings. Each company also carries `swe_share_latest`: the share of its latest-FY PERM cases that are software roles. Pass `--role all` to count every occupation.
