# Levels.fyi PERM Overlay

A Manifest V3 Chrome extension that shows a company's U.S. DOL OFLC **PERM labor certification** stats in a small badge next to the company title on `levels.fyi/companies/<slug>` pages.

**Privacy / scope:** the content script reads only `location.pathname` to get the company slug. It does not read, scrape, store, or send any Levels.fyi compensation data. All PERM data comes from the JSON file bundled with the extension. It makes no network requests.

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

> The bundled `perm_summary.json` holds **sample numbers for demo purposes**. To show real figures, rebuild it from the official DOL files (see below).

## Load unpacked in Chrome

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder.
3. Visit https://www.levels.fyi/companies/amazon.

## Verification steps

1. **Badge placement:** on `/companies/amazon`, a pill like `● PERM: 94% (4,940 FY26)` appears inline, right of the `<h1>` company name. The dot is green at ≥90%, amber at 75–89%, red below 75%, and gray when there's no data.
2. **Popover:** click the pill to open a card with the approval rate, the four status counts, an FY24–FY26 bar chart, legal entities, top states, and a source footer. Click outside it or press `Esc` to close it.
3. **SPA navigation:** move from Amazon to Google (or to `/companies/amazon/salaries/...`) using in-site links. The badge updates without a reload, and DevTools shows exactly one `[data-perm-overlay-slug]` element.
4. **Non-company routes:** on `/` or `/leaderboard`, no badge appears.
5. **Unknown company:** on something like `/companies/some-startup`, a gray `PERM: no data` pill appears.
6. **Fallback:** if no matching `<h1>` shows up within about 4s, the pill floats in the bottom-right corner instead.
7. **Popup:** the toggle hides or shows the badge on open tabs right away. To test an alias, enter slug `aws`, search "amazon", pick it, and save. `/companies/aws` then shows Amazon's data.
8. **Isolation:** in DevTools, the badge lives under a `#shadow-root (open)`, so page styles don't affect it.
9. **MV3 lifecycle:** in `chrome://extensions`, click the service worker's "Inspect" link and stop it, then reload a company page. The badge still loads because the worker restarts and reloads the JSON.

## Rebuilding data from DOL OFLC files

Download the PERM disclosure files from the DOL OFLC Performance Data page, e.g. `PERM_Disclosure_Data_FY2026_Q4.xlsx`, plus the prior years if you want the trend chart.

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install pandas openpyxl

python scripts/build_perm_data.py ~/Downloads/PERM_Disclosure_Data_FY2026_Q4.xlsx \
  --prior ~/Downloads/PERM_Disclosure_Data_FY2025.xlsx \
  --prior ~/Downloads/PERM_Disclosure_Data_FY2024.xlsx \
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
