#!/usr/bin/env python3
"""Build extension/data/perm_summary.json from DOL OFLC PERM disclosure files.

Usage:
  python scripts/build_perm_data.py PERM_Disclosure_Data_FY2026_Q4.xlsx \
      --prior PERM_Disclosure_Data_FY2025.xlsx --prior PERM_Disclosure_Data_FY2024.xlsx \
      --data-as-of "FY2026 Q4 (through Sep 30, 2026)" --top 5000

Accepts .xlsx/.xls (openpyxl) or .csv. The fiscal year of each file is inferred
from the filename (FY20xx) or can be forced with --fy / --prior-fy.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path

import pandas as pd

# ---------------------------------------------------------------------------
# Editable alias map: normalized employer name -> levels.fyi company slug.
# Keys must be in *normalized* form (see normalize_employer()).
# ---------------------------------------------------------------------------
ALIAS_MAP: dict[str, str] = {
    "amazon com services": "amazon",
    "amazon web services": "amazon",
    "amazon development center us": "amazon",
    # normalize_employer() strips trailing "us"/"inc"/..., so also list stripped forms.
    "amazon development center": "amazon",
    "amazon dev center": "amazon",
    "amazon data services": "amazon",
    "amazon advertising": "amazon",
    "amazon com": "amazon",
    "google public sector": "google",
    "google": "google",
    "meta platforms": "meta",
    "facebook": "meta",
    "microsoft": "microsoft",
    "salesforce": "salesforce",
    "salesforce com": "salesforce",
    "tableau software": "salesforce",
    "slack technologies": "salesforce",
    "mulesoft": "salesforce",
    "apple": "apple",
}

DISPLAY_NAMES: dict[str, str] = {
    "amazon": "Amazon", "google": "Google", "meta": "Meta",
    "microsoft": "Microsoft", "salesforce": "Salesforce", "apple": "Apple",
    "goldman-sachs": "Goldman Sachs", "morgan-stanley": "Morgan Stanley", "jpmorgan-chase": "JPMorgan Chase",
    "deloitte": "Deloitte", "ey": "EY", "pwc": "PwC", "kpmg": "KPMG", "oracle": "Oracle", "uber": "Uber",
    "tiktok": "TikTok", "bytedance": "ByteDance", "walmart": "Walmart", "cisco": "Cisco",
    "fidelity-investments": "Fidelity Investments", "citi": "Citi", "mckinsey": "McKinsey & Company",
    "us-bank": "U.S. Bank", "att": "AT&T", "charles-schwab": "Charles Schwab",
    "boston-consulting-group": "Boston Consulting Group", "wells-fargo": "Wells Fargo", "cvs-health": "CVS Health",
    "cgi": "CGI", "capgemini": "Capgemini", "bank-of-america": "Bank of America", "geico": "GEICO",
    "paypal": "PayPal", "nokia": "Nokia", "nike": "Nike", "lucid-motors": "Lucid Motors",
    "micron-technology": "Micron Technology", "qualcomm": "Qualcomm", "intel": "Intel", "nvidia": "NVIDIA",
    "tesla": "Tesla", "linkedin": "LinkedIn", "doordash": "DoorDash", "servicenow": "ServiceNow",
    "databricks": "Databricks", "palo-alto-networks": "Palo Alto Networks", "ibm": "IBM", "adobe": "Adobe",
    "intuit": "Intuit", "ebay": "eBay", "synopsys": "Synopsys", "cummins": "Cummins",
    "accenture": "Accenture", "bloomberg": "Bloomberg", "asml": "ASML", "globallogic": "GlobalLogic",
}

LEGAL_SUFFIXES = (
    r"incorporated|inc|llc|l l c|llp|lp|ltd|limited|corp|corporation|co|company|"
    r"plc|pllc|pc|gmbh|ag|sa|na|us|usa"
)
_SUFFIX_RE = re.compile(rf"(?:\s+(?:{LEGAL_SUFFIXES}))+$")

# Column name candidates across DOL file vintages.
COL_CANDIDATES = {
    "employer": ["EMPLOYER_NAME", "EMP_BUSINESS_NAME", "EMPLOYER_BUSINESS_NAME"],
    "status": ["CASE_STATUS"],
    "state": ["WORKSITE_STATE", "PRIMARY_WORKSITE_STATE", "JOB_INFO_WORK_STATE", "WORKSITE_STATE_1"],
    "case": ["CASE_NUMBER", "CASE_NO"],
    "received": ["RECEIVED_DATE", "CASE_RECEIVED_DATE"],
    "soc": ["PWD_SOC_CODE", "PW_SOC_CODE"],
    "soc_title": ["PWD_SOC_TITLE", "PW_SOC_TITLE"],
}

STATUS_MAP = {
    "certified": "certified",
    "certified-expired": "certified_expired",
    "certified expired": "certified_expired",
    "denied": "denied",
    "withdrawn": "withdrawn",
}

US_STATES = {
    "ALABAMA": "AL", "ALASKA": "AK", "ARIZONA": "AZ", "ARKANSAS": "AR", "CALIFORNIA": "CA",
    "COLORADO": "CO", "CONNECTICUT": "CT", "DELAWARE": "DE", "DISTRICT OF COLUMBIA": "DC",
    "FLORIDA": "FL", "GEORGIA": "GA", "HAWAII": "HI", "IDAHO": "ID", "ILLINOIS": "IL",
    "INDIANA": "IN", "IOWA": "IA", "KANSAS": "KS", "KENTUCKY": "KY", "LOUISIANA": "LA",
    "MAINE": "ME", "MARYLAND": "MD", "MASSACHUSETTS": "MA", "MICHIGAN": "MI", "MINNESOTA": "MN",
    "MISSISSIPPI": "MS", "MISSOURI": "MO", "MONTANA": "MT", "NEBRASKA": "NE", "NEVADA": "NV",
    "NEW HAMPSHIRE": "NH", "NEW JERSEY": "NJ", "NEW MEXICO": "NM", "NEW YORK": "NY",
    "NORTH CAROLINA": "NC", "NORTH DAKOTA": "ND", "OHIO": "OH", "OKLAHOMA": "OK", "OREGON": "OR",
    "PENNSYLVANIA": "PA", "RHODE ISLAND": "RI", "SOUTH CAROLINA": "SC", "SOUTH DAKOTA": "SD",
    "TENNESSEE": "TN", "TEXAS": "TX", "UTAH": "UT", "VERMONT": "VT", "VIRGINIA": "VA",
    "WASHINGTON": "WA", "WEST VIRGINIA": "WV", "WISCONSIN": "WI", "WYOMING": "WY",
    "PUERTO RICO": "PR", "GUAM": "GU",
}


# Software-engineering occupations (2018 SOC codes plus the 2010 codes used in older files):
# programmers, software developers, QA/testers, web developers.
SWE_SOCS = {"15-1251", "15-1252", "15-1253", "15-1254",
            "15-1131", "15-1132", "15-1133", "15-1134"}


def normalize_employer(name: str) -> str:
    s = str(name or "").lower()
    s = s.replace("&", " and ")
    s = re.sub(r"[^a-z0-9 ]+", " ", s)  # drop punctuation (., ,, -, etc.)
    s = re.sub(r"\s+", " ", s).strip()
    # Re-join dotted abbreviations split by punctuation removal: "u s" -> "us", "l l c" -> "llc".
    s = re.sub(r"\b(?:[a-z] )+[a-z]\b", lambda m: m.group(0).replace(" ", ""), s)
    s = re.sub(r"^the ", "", s)
    prev = None
    while prev != s:  # strip stacked suffixes, e.g. "foo inc llc"
        prev = s
        s = _SUFFIX_RE.sub("", s).strip()
    return s


# Prefix aliases: any normalized employer starting with the key (at a word boundary)
# maps to the levels.fyi slug. Only for distinctive names ("apple" would catch "apple moving").
PREFIX_ALIASES: list[tuple[str, str]] = [
    ("amazon", "amazon"), ("goldman sachs", "goldman-sachs"), ("morgan stanley", "morgan-stanley"),
    ("jpmorgan chase", "jpmorgan-chase"), ("deloitte", "deloitte"), ("ernst and young", "ey"),
    ("pricewaterhousecoopers", "pwc"), ("kpmg", "kpmg"), ("oracle", "oracle"),
    ("uber technologies", "uber"), ("uber freight", "uber"), ("tiktok", "tiktok"), ("bytedance", "bytedance"),
    ("wal mart", "walmart"), ("walmart", "walmart"), ("cisco systems", "cisco"),
    ("fmr", "fidelity-investments"), ("fidelity", "fidelity-investments"), ("citibank", "citi"), ("citigroup", "citi"),
    ("mckinsey and company", "mckinsey"), ("us bank national association", "us-bank"),
    ("at and t", "att"), ("charles schwab", "charles-schwab"), ("boston consulting group", "boston-consulting-group"),
    ("comcast", "comcast"), ("wells fargo", "wells-fargo"), ("cvs pharmacy", "cvs-health"),
    ("cvs rx services", "cvs-health"), ("caremark", "cvs-health"), ("aetna", "cvs-health"),
    ("cgi technologies", "cgi"), ("capgemini", "capgemini"), ("bank of america", "bank-of-america"),
    ("government employees insurance company", "geico"), ("geico", "geico"), ("paypal", "paypal"),
    ("nokia", "nokia"), ("nike", "nike"), ("lucid group", "lucid-motors"), ("lucid usa", "lucid-motors"),
    ("micron", "micron-technology"), ("qualcomm", "qualcomm"), ("intel corporation", "intel"),
    ("nvidia", "nvidia"), ("tesla", "tesla"), ("linkedin", "linkedin"), ("doordash", "doordash"),
    ("servicenow", "servicenow"), ("databricks", "databricks"), ("palo alto networks", "palo-alto-networks"),
    ("ibm", "ibm"), ("international business machines", "ibm"), ("google", "google"), ("meta platforms", "meta"),
    ("microsoft", "microsoft"), ("salesforce", "salesforce"), ("adobe", "adobe"), ("intuit", "intuit"),
    ("ebay", "ebay"), ("synopsys", "synopsys"), ("cummins", "cummins"), ("accenture", "accenture"),
    ("bloomberg", "bloomberg"), ("asml", "asml"), ("globallogic", "globallogic"),
]


def to_slug(normalized: str) -> str:
    if normalized in ALIAS_MAP:
        return ALIAS_MAP[normalized]
    for prefix, slug in PREFIX_ALIASES:
        if normalized == prefix or normalized.startswith(prefix + " "):
            return slug
    return re.sub(r"[^a-z0-9]+", "-", normalized).strip("-")


def normalize_state(v) -> str | None:
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return None
    s = str(v).strip().upper()
    if len(s) == 2:
        return s
    return US_STATES.get(s)


def infer_fy(path: Path) -> str:
    m = re.search(r"FY\s*_?(20\d{2})", path.name, re.I)
    if not m:
        sys.exit(f"Cannot infer fiscal year from '{path.name}'; pass --fy/--prior-fy.")
    return f"FY{m.group(1)}"


def pick_col(df: pd.DataFrame, key: str, required: bool = True) -> str | None:
    upper = {c.upper().strip(): c for c in df.columns}
    for cand in COL_CANDIDATES[key]:
        if cand in upper:
            return upper[cand]
    if required:
        sys.exit(f"Missing required column for '{key}'. Tried {COL_CANDIDATES[key]}; got {list(df.columns)[:20]}...")
    return None


def read_file(path: Path) -> pd.DataFrame:
    if path.suffix.lower() == ".csv":
        df = pd.read_csv(path, dtype=str, low_memory=False)
    else:
        # Only load the columns we need to keep memory down on 100k+ row files.
        head = pd.read_excel(path, nrows=0, engine="openpyxl")
        wanted = {c for c in head.columns if c.upper().strip() in {x for v in COL_CANDIDATES.values() for x in v}}
        df = pd.read_excel(path, dtype=str, engine="openpyxl", usecols=lambda c: c in wanted)
    emp, st, ws = pick_col(df, "employer"), pick_col(df, "status"), pick_col(df, "state", required=False)
    cn, rd = pick_col(df, "case", required=False), pick_col(df, "received", required=False)
    sc, stt = pick_col(df, "soc", required=False), pick_col(df, "soc_title", required=False)
    out = pd.DataFrame({
        "employer_raw": df[emp].fillna("").str.strip(),
        # DOL writes "Certified - Expired"; collapse spacing around hyphens/whitespace first.
        "status": df[st].fillna("").str.strip().str.lower()
                  .str.replace(r"\s*-\s*", "-", regex=True).str.replace(r"\s+", " ", regex=True)
                  .map(STATUS_MAP),
        "state": df[ws].map(normalize_state) if ws else None,
        "case": df[cn].fillna("").str.strip() if cn else "",
        "received": pd.to_datetime(df[rd], errors="coerce") if rd else pd.NaT,
        # Normalize "15-1252.00" / "15-1252" / "151252" to "15-1252".
        "soc": df[sc].fillna("").str.replace(r"[^0-9]", "", regex=True).str[:6]
               .map(lambda x: f"{x[:2]}-{x[2:]}" if len(x) == 6 else "") if sc else "",
        "soc_title": df[stt].fillna("").str.strip().str.title() if stt else "",
    })
    out = out[out["status"].notna() & (out["employer_raw"] != "")]
    out["norm"] = out["employer_raw"].map(normalize_employer)
    out["slug"] = out["norm"].map(to_slug)
    return out


def compute_activity(frames: dict[str, pd.DataFrame]) -> tuple[dict, dict]:
    """Filing-momentum signal based on when cases were *filed* (RECEIVED_DATE).

    Disclosure files only contain decided cases, so recent filing months are
    under-counted for every employer (pending cases are not published). Comparing
    each employer's *share* of all filings in the latest 12 months vs the prior
    12 months cancels that common backlog effect.
    """
    allc = pd.concat(frames.values(), ignore_index=True)
    allc = allc[allc["received"].notna()]
    has_case = allc["case"] != ""
    allc = pd.concat([allc[has_case].drop_duplicates("case", keep="first"), allc[~has_case]])
    allc["q"] = allc["received"].dt.to_period("Q")
    q_tot_all = allc.groupby("q").size()
    # A filing quarter is "complete enough" when DOL has decided >=50% of a typical
    # quarter's volume; later quarters are dominated by still-pending cases.
    typical = q_tot_all.sort_values().iloc[len(q_tot_all) // 2 :].median()
    complete = [q for q, n in q_tot_all.items() if n >= 0.5 * typical]
    last_q = max(complete)
    recent_qs = [last_q - i for i in range(4)]
    prior_qs = [last_q - i for i in range(4, 16)]  # 3-year baseline
    recent = allc[allc["q"].isin(recent_qs)]
    prior = allc[allc["q"].isin(prior_qs)]
    r_tot, p_tot = max(len(recent), 1), max(len(prior), 1)
    r_cnt, p_cnt = recent["slug"].value_counts(), prior["slug"].value_counts()
    last_seen = allc.groupby("slug")["received"].max()
    quarters = [last_q - i for i in range(15, -1, -1)]  # 16 quarters ending at last complete one
    qs = allc[allc["q"].isin(quarters)]
    q_cnt = qs.groupby(["slug", "q"]).size()
    q_tot = qs.groupby("q").size()
    cutoff = last_q.end_time

    # Occupation breadth: distinct SOC codes filed per year, recent vs baseline average.
    soc_r = recent[recent["soc"] != ""].groupby("slug")["soc"].nunique()
    base = prior[prior["soc"] != ""].copy()
    base["yr"] = base["q"].map(lambda q: (last_q - q).n // 4)  # 1..3 = years before recent
    soc_b = base.groupby(["slug", "yr"])["soc"].nunique().groupby("slug").mean()
    titles = recent[recent["soc_title"] != ""].groupby("slug")["soc_title"]

    act: dict[str, dict] = {}
    for slug in set(r_cnt.index) | set(p_cnt.index) | set(last_seen.index):
        r, pr = int(r_cnt.get(slug, 0)), int(p_cnt.get(slug, 0))
        if r + pr / 3 < 10:
            status, mom = "low", None
        else:
            mom = (r / r_tot) / (pr / p_tot) if pr else None
            if mom is None:
                status = "active"
            elif mom >= 0.6:
                status = "active"
            elif mom >= 0.25:
                status = "slowing"
            else:
                status = "paused"
        # Sudden-stop check: share over the last 2 complete quarters vs the 6 before.
        qv = [int(q_cnt.get((slug, q), 0)) / max(int(q_tot.get(q, 0)), 1) for q in quarters]
        last2, ref6 = sum(qv[-2:]) / 2, sum(qv[-8:-2]) / 6  # last 2 qtrs vs the 6 before
        recent_drop = status == "active" and ref6 > 0 and pr + r >= 20 and last2 / ref6 < 0.25
        if recent_drop:
            status = "slowing"
        # Selective filing: volume holds up but only for a much narrower set of roles.
        br, bb = int(soc_r.get(slug, 0)), float(soc_b.get(slug, 0))
        selective = status == "active" and bb >= 5 and r >= 20 and br / bb < 0.5
        if selective:
            status = "selective"
        top_roles = []
        if slug in titles.groups:
            vc = titles.get_group(slug).value_counts()
            top_roles = [[t, round(n / vc.sum(), 2)] for t, n in vc.head(3).items()]
        act[slug] = {
            "recent_drop": bool(recent_drop),
            "roles_recent": br, "roles_baseline": round(bb, 1), "top_roles": top_roles,
            "status": status,
            "momentum": round(mom, 2) if mom is not None else None,
            "recent_12m": r, "baseline_per_yr": round(pr / 3),
            "last_filed": last_seen[slug].strftime("%Y-%m") if slug in last_seen else None,
            # Raw filings per filing-quarter; client divides by quarter_totals for backlog-neutral shares.
            "quarterly": [int(q_cnt.get((slug, q), 0)) for q in quarters],
        }
    meta = {
        "filed_cutoff": cutoff.strftime("%Y-%m-%d"),
        "quarters": [str(q) for q in quarters],
        "quarter_totals": [int(q_tot.get(q, 0)) for q in quarters],
        "window": f"{recent_qs[-1]}–{recent_qs[0]} vs {prior_qs[-1]}–{prior_qs[0]}",
    }
    return act, meta


def aggregate(frames: dict[str, pd.DataFrame], latest_fy: str, top_n: int, extra: set[str] = frozenset()) -> dict:
    latest = frames[latest_fy]
    counts = latest.groupby(["slug", "status"]).size().unstack(fill_value=0)
    for col in STATUS_MAP.values():
        if col not in counts:
            counts[col] = 0
    counts["total"] = counts[list(set(STATUS_MAP.values()))].sum(axis=1)
    top = counts.sort_values("total", ascending=False).head(top_n)
    # Also keep historically big filers that have since stopped (e.g. a PERM pause),
    # so their page shows "paused" instead of "no data".
    missing = [s for s in extra if s not in top.index]
    counts = pd.concat([top, counts.reindex(missing).fillna(0)])
    allf = pd.concat(frames.values(), ignore_index=True)

    fys = sorted(frames)
    trend_counts = {fy: frames[fy].groupby(["slug", "status"]).size() for fy in fys}

    companies: dict[str, dict] = {}
    for slug, row in counts.iterrows():
        sub = latest[latest["slug"] == slug]
        if sub.empty:
            sub = allf[allf["slug"] == slug]
        ents = sub["employer_raw"].str.upper().value_counts().head(10).index.tolist()
        states = [s for s, _ in Counter(sub["state"].dropna()).most_common(4)]
        c, ce, d, w = (int(row[k]) for k in ("certified", "certified_expired", "denied", "withdrawn"))
        denom = c + ce + d + w
        trend = []
        for fy in fys:
            tc = trend_counts[fy]
            g = lambda k: int(tc.get((slug, k), 0))  # noqa: E731
            trend.append({
                "fy": fy,
                "certified": g("certified") + g("certified_expired"),
                "denied": g("denied"),
                "withdrawn": g("withdrawn"),
            })
        display = DISPLAY_NAMES.get(slug) or (ents[0].title() if ents else slug)
        companies[slug] = {
            "display_name": display,
            "legal_entities": ents,
            "latest_fy": latest_fy,
            "stats": {"certified": c, "certified_expired": ce, "denied": d, "withdrawn": w},
            "approval_rate": round((c + ce) / denom, 3) if denom else None,
            "trend": trend,
            "top_states": states,
        }
    return companies


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("input", type=Path, help="Latest DOL PERM disclosure file (.xlsx or .csv)")
    ap.add_argument("--fy", help="Fiscal year label for input, e.g. FY2026 (default: from filename)")
    ap.add_argument("--prior", type=Path, action="append", default=[], help="Prior-year file(s) for trend")
    ap.add_argument("--prior-fy", action="append", default=[], help="FY labels for --prior files, in order")
    ap.add_argument("--data-as-of", help='e.g. "FY2026 Q4 (through Sep 30, 2026)"')
    ap.add_argument("--role", choices=["swe", "all"], default="swe",
                    help="swe = only software-engineering SOC codes (default); all = every occupation")
    ap.add_argument("--top", type=int, default=5000, help="Keep top N employers by filings (default 5000)")
    ap.add_argument("-o", "--output", type=Path,
                    default=Path(__file__).resolve().parent.parent / "extension" / "data" / "perm_summary.json")
    args = ap.parse_args()

    latest_fy = args.fy or infer_fy(args.input)
    frames = {latest_fy: read_file(args.input)}
    for i, p in enumerate(args.prior):
        fy = args.prior_fy[i] if i < len(args.prior_fy) else infer_fy(p)
        frames[fy] = read_file(p)

    # Share of each employer's latest-FY PERM cases that are software roles (context for banks etc.).
    lf = frames[latest_fy]
    tot_all = lf.groupby("slug").size()
    swe_all = lf[lf["soc"].isin(SWE_SOCS)].groupby("slug").size()
    if args.role == "swe":
        frames = {fy: df[df["soc"].isin(SWE_SOCS)].copy() for fy, df in frames.items()}

    activity, act_meta = compute_activity(frames)
    extra = {s for s, a in activity.items() if a["baseline_per_yr"] >= 50}
    companies = aggregate(frames, latest_fy, args.top, extra)
    for slug, c in companies.items():
        c["activity"] = activity.get(slug, {"status": "low", "momentum": None, "recent_12m": 0,
                                            "baseline_per_yr": 0, "last_filed": None, "quarterly": []})
        c["all_roles_latest"] = int(tot_all.get(slug, 0))
        c["swe_share_latest"] = round(int(swe_all.get(slug, 0)) / int(tot_all[slug]), 3) if tot_all.get(slug) else None
    out = {
        "_meta": {
            "source": "DOL OFLC PERM Disclosure Data",
            "data_as_of": args.data_as_of or latest_fy,
            "companies_count": len(companies),
            "role": args.role,
            "swe_socs": sorted(SWE_SOCS) if args.role == "swe" else None,
            "activity": act_meta,
        },
        "companies": companies,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(out, separators=(",", ":"), ensure_ascii=False)
    args.output.write_text(payload)
    # Keep the GitHub Pages site (docs/) in sync with the extension data.
    site = Path(__file__).resolve().parent.parent / "docs" / "data" / "perm_summary.json"
    if site.parent.is_dir() and site.resolve() != args.output.resolve():
        site.write_text(payload)
    size_kb = args.output.stat().st_size / 1024
    print(f"Wrote {len(companies)} companies to {args.output} ({size_kb:.0f} KB)")


if __name__ == "__main__":
    main()
