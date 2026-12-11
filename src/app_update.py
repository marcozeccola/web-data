"""Live data and route scores for the web app ("where do I go ski touring today or tomorrow?").

Run with no arguments. Downloads what is new, scores every route for today, tomorrow and the day
after, and writes the static JSON files read by the web page. Re-runnable: downloads are cached.

Sources and caches (data/ is not in the repository):
  AINEVA bulletins       data/raw/aineva/<date>.json (same files as download_aineva.py); the last
                         days and the target days are re-checked at most once an hour
  Open-Meteo archive     data/raw/live/weather/archive_<today>.json   40 zone centres at 2000 m,
                         1 October -> yesterday, one request a day
  Open-Meteo forecast    data/raw/live/weather/forecast_<today>_<HH>.json  hourly, past 7 + next 4 days,
                         one request at most every FORECAST_TTL_H hours
  Gulliver               data/raw/gulliver/latest/<timestamp>_pNN.json  newest report pages, only until
                         known reports are reached, at most MAX_PAGES pages, one request every 5 s, at
                         most one round every GULLIVER_TTL_H hours (condition of the site's permission)
  EAWS zone names        data/raw/live/micro-regions_names_it.json

Models (models/): snow_model.joblib (train_snow.py), danger_live.joblib (train_app_danger.py).

Outputs in web/data/: meta.json, routes.json, day_0.json, day_1.json, day_2.json, zones.geojson,
observations.json. The format is documented in web/data/README.md.
"""
from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import joblib
import numpy as np
import pandas as pd
import requests
from shapely.geometry import mapping, shape

import scoring as sc
from build_dataset import IT_REGIONS, WEATHER_NAMES, parse_aineva, weather_features
from build_gulliver import parse_reports
from common import MODELS, PROCESSED, RAW, RESULTS, WEB, season_of, session
from download_aineva import BASE as AINEVA_BASE
from download_forecasts import HOURLY
from download_gulliver import ACTIVITY, BASE as GULLIVER_BASE, PAUSE as GULLIVER_PAUSE
from download_weather import DAILY, REF_ELEVATION
from train_horizon import RAW_WEATHER, apply_correction, hourly_to_daily, known_levels
from train_snow import FAMILIES, FAMILY, clean_routes, predict, route_features, snow_features

TZ = ZoneInfo("Europe/Rome")
DAY = pd.Timedelta(days=1)
N_DAYS = 3                 # today, tomorrow, the day after
# Minimum hours between two downloads of the same source; Gulliver's is part of its permission.
BULLETIN_TTL_H = 1.0
FORECAST_TTL_H = 3.0
GULLIVER_TTL_H = 2.0
MAX_PAGES = 5              # newest Gulliver pages read per round (30 reports each)
FULL_SEASONS = ["2024/25", "2025/26"]   # complete winters used for popularity
WEIGHTS = {"snow": 0.60, "weather": 0.25, "snow_cover": 0.15, "crowd": 0.0}  # hand-set defaults
DAYTIME = (8, 16)          # local hours used for the weather of the day (08:00-15:59)
LIVE = RAW / "live"
OUT = WEB / "data"
ARCHIVE_API = "https://archive-api.open-meteo.com/v1/archive"
FORECAST_API = "https://api.open-meteo.com/v1/forecast"
NAMES_URL = "https://regions.avalanches.org/micro-regions_names/it.json"
EXTRA_HOURLY = ["cloud_cover", "freezing_level_height"]  # for the weather of the day, not for the models
REGION_NAME = {"IT-21": "Piemonte", "IT-23": "Valle d'Aosta"}


def log(msg: str) -> None:
    """Print immediately, so progress is visible when run by app_serve.py."""
    print(msg, flush=True)


def fetch_json(s: requests.Session, url: str, params: dict | None = None, tries: int = 4):
    """GET JSON, backing off on 429 / 5xx / network errors (30, 60, 120 s). None if it keeps failing."""
    wait = 30
    for attempt in range(tries):
        try:
            r = s.get(url, params=params, timeout=120)
            if r.status_code == 200:
                return r.json()
            if r.status_code not in (429, 500, 502, 503, 504):
                log(f"  {url}: HTTP {r.status_code} {r.text[:150]!r}")
                return None
            log(f"  {url}: HTTP {r.status_code}, waiting {wait}s")
        except (requests.RequestException, ValueError) as e:
            log(f"  {url}: {e.__class__.__name__}, waiting {wait}s")
        if attempt < tries - 1:
            time.sleep(wait)
            wait *= 2
    return None


def age_hours(path) -> float:
    """Hours since the file was last written."""
    return (time.time() - path.stat().st_mtime) / 3600


def r1(v, nd=1):
    """Round for JSON; NaN -> None."""
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return None
    return round(float(v), nd) if nd else int(round(float(v)))


# ---------------------------------------------------------------- bulletins

def update_bulletins(s, today: pd.Timestamp) -> dict:
    """Download the AINEVA files of the last 7 days and of the target days.

    Files of yesterday onwards are re-checked every BULLETIN_TTL_H hours, since a bulletin can be
    published late or amended; older files are final and never requested again.
    """
    folder = RAW / "aineva"
    folder.mkdir(parents=True, exist_ok=True)
    status = {"requested": 0, "new_or_updated": 0, "errors": 0}
    for k in range(-7, N_DAYS):
        d = (today + k * DAY).strftime("%Y-%m-%d")
        path = folder / f"{d}.json"
        recent = k >= -1
        if path.exists() and path.stat().st_size > 0 and (not recent or age_hours(path) < BULLETIN_TTL_H):
            continue
        status["requested"] += 1
        try:
            r = s.get(f"{AINEVA_BASE}/{d}/{d}_AINEVA_it_CAAMLv6.json", timeout=60)
        except requests.RequestException:
            status["errors"] += 1
            continue
        # The server answers a missing file with HTTP 200 and an HTML page: keep JSON bodies only.
        if r.status_code == 200 and r.text.lstrip().startswith("{"):
            if not path.exists() or path.read_bytes() != r.content:
                status["new_or_updated"] += 1
            path.write_bytes(r.content)
        time.sleep(0.2)
    return status


def danger_table(zones: pd.DataFrame, days: list[pd.Timestamp], feat: pd.DataFrame, models: dict) -> tuple[dict, dict]:
    """Per day and zone: the official bands and problems, or a model estimate when the bulletin for
    that day is not out. Returns (by_day, freshness).

    The estimate uses the horizon model for h = days since the zone's last bulletin (1-3), else the
    weather-only nowcast. It is never below the last published level: the model is a fallback, not a
    reason to announce a lower danger than the forecasters did.
    """
    levels = parse_aineva().assign(country="IT")
    levels = levels[levels.zone_id.isin(zones.zone_id)]
    known = known_levels(levels).set_index(["zone_id", "X"])
    files = {d: RAW / "aineva" / f"{d:%Y-%m-%d}.json" for d in pd.date_range(days[0] - 7 * DAY, days[-1])}
    parsed = {d: sc.parse_bulletin(p, IT_REGIONS) for d, p in files.items() if p.exists()}
    feat = feat.set_index(["zone_id", "date"])
    by_day = {}
    for t in days:
        out = {}
        for z in zones.zone_id:
            info = parsed.get(t, {}).get(z)
            if info:
                out[z] = {"max": int(max(b[2] for b in info["bands"])), "bands": info["bands"],
                          "problems": info["problems"], "estimated": False, "method": "official",
                          "source_date": f"{t:%Y-%m-%d}", "published": info["published"],
                          "tendency": info["tendency"]}
                continue
            # last bulletin of the zone in the 7 days before t
            past = levels[(levels.zone_id == z) & (levels.date < t) & (levels.date >= t - 7 * DAY)]
            last = past.loc[past.date.idxmax()] if len(past) else None
            h = (t - last.date).days if last is not None else None
            if (z, t) not in feat.index:
                out[z] = None
                continue
            w = feat.loc[[(z, t)]]
            if h is not None and h in models["horizon"]:
                k = known.loc[[(z, last.date)]]
                x = pd.concat([k[models["known"]].reset_index(drop=True), w[models["weather"]].reset_index(drop=True)],
                              axis=1)
                m, method = models["horizon"][h], "horizon"
            else:
                x, m, method = w[models["weather"]], models["nowcast"], "weather_only"
            proba = m.predict_proba(x)[0]
            pred = int(m.classes_[proba.argmax()])
            full = np.zeros(5)  # probabilities of levels 1-5, also those the model never saw
            full[np.asarray(m.classes_, int) - 1] = proba
            e = {"estimated": True, "method": method, "proba": [round(float(p), 3) for p in full],
                 "model_level": pred, "horizon": h}
            if last is not None:
                lvl_last = int(last.danger)
                lvl = max(pred, lvl_last)  # never below the last published level
                src = parsed.get(last.date, {}).get(z)
                # keep the elevation bands of the last bulletin, raised by the estimated change
                shift = lvl - lvl_last
                bands = [[lo, hi, int(min(5, v + shift)), per] for lo, hi, v, per in src["bands"]] if src \
                    else [[None, None, lvl, "all"]]
                e.update({"max": lvl, "bands": bands, "problems": src["problems"] if src else [],
                          "problems_from": f"{last.date:%Y-%m-%d}", "source_date": f"{last.date:%Y-%m-%d}",
                          "last_official": {"date": f"{last.date:%Y-%m-%d}", "max": lvl_last},
                          "tendency": src["tendency"] if src else None})
            else:
                e.update({"max": pred, "bands": [[None, None, pred, "all"]], "problems": [], "problems_from": None,
                          "source_date": None, "last_official": None, "tendency": None})
            out[z] = e
        by_day[t] = out
    pub = [i["published"] for d in parsed.values() for i in d.values() if i.get("published")]
    fresh = {"latest_bulletin_day": f"{max(parsed):%Y-%m-%d}" if parsed else None,
             "latest_publication": max(pub) if pub else None,
             "zones_with_bulletin_today": len(parsed.get(days[0], {}))}
    return by_day, fresh


# ---------------------------------------------------------------- weather

def zone_params(zones: pd.DataFrame) -> dict:
    """Open-Meteo parameters asking for every zone in one request, at the reference elevation."""
    return {"latitude": ",".join(map(str, zones.lat)), "longitude": ",".join(map(str, zones.lon)),
            "elevation": ",".join([str(REF_ELEVATION)] * len(zones)), "timezone": "Europe/Rome"}


def get_weather(s, zones: pd.DataFrame, today: pd.Timestamp) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    """Model inputs and the weather of the day.

    Returns: daily series per zone from 1 October (archive up to yesterday, then the bias-corrected
    forecast for the days the archive does not cover yet), the weather of each target day for the
    page, and freshness information.
    """
    folder = LIVE / "weather"
    folder.mkdir(parents=True, exist_ok=True)
    fresh = {}
    start = pd.Timestamp(f"{today.year if today.month >= 8 else today.year - 1}-10-01")

    arch_path = folder / f"archive_{today:%Y-%m-%d}.json"
    arch = json.loads(arch_path.read_text(encoding="utf-8")) if arch_path.exists() else None
    if arch is None and today - DAY >= start:
        arch = fetch_json(s, ARCHIVE_API, {**zone_params(zones), "start_date": f"{start:%Y-%m-%d}",
                                           "end_date": f"{today - DAY:%Y-%m-%d}", "daily": ",".join(DAILY)})
        if arch is not None:
            arch = arch if isinstance(arch, list) else [arch]
            arch_path.write_text(json.dumps(arch), encoding="utf-8")
        time.sleep(2)
    frames = []
    for z, a in zip(zones.zone_id, arch or []):
        f = pd.DataFrame(a["daily"]).rename(columns={"time": "date"}).rename(columns=WEATHER_NAMES)
        frames.append(f.assign(zone_id=z))
    if frames:
        archive = pd.concat(frames, ignore_index=True)
    else:
        archive = pd.DataFrame(columns=["zone_id", "date"] + RAW_WEATHER)
    archive["date"] = pd.to_datetime(archive.date)
    archive = archive.dropna(subset=RAW_WEATHER)
    fresh["archive_until"] = f"{archive.date.max():%Y-%m-%d}" if len(archive) else None
    fresh["archive_ok"] = arch is not None

    cached = sorted(folder.glob(f"forecast_{today:%Y-%m-%d}_*.json"))
    fc_raw = None
    if cached and age_hours(cached[-1]) < FORECAST_TTL_H:
        fc_raw, fc_path = json.loads(cached[-1].read_text(encoding="utf-8")), cached[-1]
    else:
        fc_raw = fetch_json(s, FORECAST_API, {**zone_params(zones), "hourly": ",".join(HOURLY + EXTRA_HOURLY),
                                              "daily": "sunshine_duration,daylight_duration",
                                              "past_days": 7, "forecast_days": N_DAYS + 1})
        if fc_raw is not None:
            fc_raw = fc_raw if isinstance(fc_raw, list) else [fc_raw]
            fc_path = folder / f"forecast_{today:%Y-%m-%d}_{datetime.now(TZ):%H}.json"
            fc_path.write_text(json.dumps(fc_raw), encoding="utf-8")
        elif cached:  # fall back on an older forecast of today
            fc_raw, fc_path = json.loads(cached[-1].read_text(encoding="utf-8")), cached[-1]
    if fc_raw is None:
        raise SystemExit("no weather forecast available (Open-Meteo unreachable and nothing cached today)")
    fetched = datetime.fromtimestamp(fc_path.stat().st_mtime, timezone.utc)
    fresh["forecast_fetched"] = fetched.isoformat(timespec="minutes")

    corr = pd.read_csv(RESULTS / "horizon_bias_correction.csv")
    daily, hourly = [], []
    for z, f in zip(zones.zone_id, fc_raw):
        h = pd.DataFrame(f["hourly"])
        d = hourly_to_daily(h).assign(zone_id=z)
        sun = pd.DataFrame(f["daily"]).rename(columns={"time": "date"})
        sun["date"] = pd.to_datetime(sun.date)
        daily.append(d.merge(sun, on="date", how="left"))
        hourly.append(h.assign(zone_id=z))
    fc = pd.concat(daily, ignore_index=True)
    # Lead time = days after today. Past days and today use the 1-day correction, the closest measured.
    fc["lead"] = ((fc.date - today).dt.days).clip(1, 4)
    fc_corr = apply_correction(fc[["zone_id", "date", "lead"] + RAW_WEATHER], corr)
    have = set(zip(archive.zone_id, archive.date))
    gap = fc_corr[[(z, d) not in have for z, d in zip(fc_corr.zone_id, fc_corr.date)]]
    series = pd.concat([archive[["zone_id", "date"] + RAW_WEATHER].assign(source="archive"),
                        gap[["zone_id", "date"] + RAW_WEATHER].assign(source="forecast")], ignore_index=True)
    series = series[series.date >= start].sort_values(["zone_id", "date"]).reset_index(drop=True)
    fresh["forecast_days_used"] = sorted({f"{d:%Y-%m-%d}" for d in gap.date})

    hourly = pd.concat(hourly, ignore_index=True)
    hourly["dt"] = pd.to_datetime(hourly.time)
    hourly["date"] = hourly.dt.dt.normalize()
    return series, fc[["zone_id", "date", "sunshine_duration", "daylight_duration"]].merge(
        day_weather(hourly), on=["zone_id", "date"], how="right"), fresh


def day_weather(h: pd.DataFrame) -> pd.DataFrame:
    """What a skier wants to know about the day, 08:00-16:00 local time, uncorrected forecast at 2000 m."""
    d = h[(h.dt.dt.hour >= DAYTIME[0]) & (h.dt.dt.hour < DAYTIME[1])]
    g = d.groupby(["zone_id", "date"])
    return pd.DataFrame({"cloud": g.cloud_cover.mean(), "gust": g.wind_gusts_10m.max(), "wind": g.wind_speed_10m.mean(),
                         "precip": g.precipitation.sum(), "snowfall": g.snowfall.sum(), "t": g.temperature_2m.mean(),
                         "t_min": g.temperature_2m.min(), "t_max": g.temperature_2m.max(),
                         "fzl": g.freezing_level_height.mean()}).reset_index()


# ---------------------------------------------------------------- Gulliver reports

def latest_reports(s) -> tuple[pd.DataFrame, dict]:
    """Reports on disk plus the newest pages of the site. Report texts and titles are dropped.

    To respect Gulliver's conditions, a round runs at most every GULLIVER_TTL_H hours, reads pages one
    at a time GULLIVER_PAUSE seconds apart, and stops at the first page with a known report or after
    MAX_PAGES pages.
    """
    drop = ["text", "title", "text_words"]
    base = pd.read_parquet(PROCESSED / "gulliver_reports.parquet").drop(columns=drop)
    known = set(base.report_id)
    folder = RAW / "gulliver" / "latest"
    folder.mkdir(parents=True, exist_ok=True)
    files = sorted(folder.glob("*_p*.json"))
    items = []
    for f in files:
        items += list(json.loads(f.read_text(encoding="utf-8")).values())
    known |= {int(i["ID"]) for i in items}
    status = {"pages_requested": 0, "status": "cached"}
    last = max((f.stat().st_mtime for f in files), default=0)
    if (time.time() - last) / 3600 >= GULLIVER_TTL_H:
        stamp = datetime.now(TZ).strftime("%Y%m%dT%H%M")
        status["status"] = "ok"
        for page in range(1, MAX_PAGES + 1):
            if page > 1:
                time.sleep(GULLIVER_PAUSE)
            data = None
            for attempt in range(2):  # one retry after a long pause, then give up for this run
                try:
                    r = s.get(f"{GULLIVER_BASE}commentglobal", params={"activity": ACTIVITY, "page": page}, timeout=120)
                    if r.status_code == 200:
                        data = r.json()
                        data = data if isinstance(data, dict) else {}
                        break
                    log(f"  gulliver page {page}: HTTP {r.status_code}")
                except (requests.RequestException, ValueError) as e:
                    log(f"  gulliver page {page}: {e.__class__.__name__}")
                if attempt == 0:
                    time.sleep(60)
            status["pages_requested"] += 1
            if data is None:
                status["status"] = "error"
                break
            (folder / f"{stamp}_p{page:02d}.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            page_items = list(data.values())
            items += page_items
            if not page_items or any(int(i["ID"]) in known for i in page_items):
                break
            known |= {int(i["ID"]) for i in page_items}
        else:
            status["status"] = "stopped at the page limit"
    last_fetch = max((f.stat().st_mtime for f in folder.glob("*_p*.json")), default=0)
    status["last_fetch"] = datetime.fromtimestamp(last_fetch, timezone.utc).isoformat(timespec="minutes")
    new = parse_reports(items).drop(columns=drop) if items else base.iloc[:0]
    new = new[~new.report_id.isin(base.report_id)]
    status["new_reports"] = int(len(new))
    routes = pd.read_parquet(PROCESSED / "gulliver_routes.parquet").drop(columns=["url", "title"])
    new = new.merge(routes, on="route_id", how="left")
    new["season"] = new.date.map(season_of)
    new["country"] = new.zone_id.str[:2]
    rep = pd.concat([base, new[base.columns]], ignore_index=True).drop_duplicates("report_id", keep="last")
    rep = rep[rep.zone_id.fillna("").str.startswith(IT_REGIONS)]
    status["latest_report_date"] = f"{rep.date.max():%Y-%m-%d}"
    return rep.reset_index(drop=True), status


# ---------------------------------------------------------------- snow line

def snow_lines(zones: pd.DataFrame, reports: pd.DataFrame, today: pd.Timestamp) -> pd.DataFrame:
    """Snow line per zone: recent reports in the zone, else in zones within 35 km, else the median of
    all reports of the same month in earlier winters."""
    r = reports[(reports.date <= today) & (reports.date > today - sc.OBS_WINDOW * DAY) & reports.snow_line.notna()]
    r = r.assign(w=np.exp(-(today - r.date).dt.days / sc.OBS_TAU_DAYS))
    month = reports[(reports.date.dt.month == today.month) & (reports.date < today - 60 * DAY)].snow_line.median()
    rows = []
    for _, z in zones.iterrows():
        mine = r[r.zone_id == z.zone_id]
        source = "zone_reports"
        if mine.empty:
            near = zones[sc.haversine_km(z.lat, z.lon, zones.lat, zones.lon) <= 35].zone_id
            mine, source = r[r.zone_id.isin(near)], "nearby_reports"
        if mine.empty:
            rows.append({"zone_id": z.zone_id, "snow_line": month, "sl_source": "monthly_median", "sl_n": 0})
        else:
            rows.append({"zone_id": z.zone_id, "snow_line": float(np.average(mine.snow_line, weights=mine.w)),
                         "sl_source": source, "sl_n": int(len(mine))})
    return pd.DataFrame(rows)


# ---------------------------------------------------------------- outputs

def zone_names(s) -> tuple[dict, str]:
    """Italian names of the EAWS micro-regions (cached for 30 days) and a note on their source."""
    path = LIVE / "micro-regions_names_it.json"
    if not path.exists() or age_hours(path) > 24 * 30:
        data = fetch_json(s, NAMES_URL, tries=2)
        if isinstance(data, dict):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8")), "EAWS micro-region names"
    return {}, "unavailable: zone ids used as names"


def zone_geojson(zones: pd.DataFrame, names: dict, by_day: dict, days: list) -> dict:
    """Zone polygons for the map, simplified and rounded to keep the file small, with each day's level."""
    keep = set(zones.zone_id)
    feats = []
    for reg in ("IT-21", "IT-23"):
        for f in json.loads((RAW / f"regions_{reg}.geojson").read_text(encoding="utf-8"))["features"]:
            p = f["properties"]
            if p["id"] not in keep or (p.get("end_date") and p["end_date"] < f"{days[0]:%Y-%m-%d}"):
                continue
            g = shape(f["geometry"]).simplify(0.004, preserve_topology=True)
            geo = json.loads(json.dumps(mapping(g)), parse_float=lambda v: round(float(v), 4))
            d = [by_day[t].get(p["id"]) for t in days]
            feats.append({"type": "Feature", "geometry": geo, "properties": {
                "id": p["id"], "name": names.get(p["id"], p["id"]), "region": REGION_NAME[reg],
                "danger": [x["max"] if x else None for x in d],
                "estimated": [x["estimated"] if x else None for x in d]}})
    return {"type": "FeatureCollection", "features": feats}


def plain(v):
    """Recursively turn numpy scalars into Python ones and NaN into None, so the JSON is strict."""
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [plain(x) for x in v]
    if v is pd.NA or v is pd.NaT:
        return None
    if isinstance(v, (bool, np.bool_)):
        return bool(v)
    if isinstance(v, (int, np.integer)):
        return int(v)
    if isinstance(v, (float, np.floating)):
        return None if np.isnan(v) else float(v)
    return v


def write_json(name: str, obj) -> int:
    """Write compact, strict JSON to web/data/ and return its size in bytes."""
    path = OUT / name
    text = json.dumps(plain(obj), ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    path.write_text(text, encoding="utf-8")
    return len(text.encode("utf-8"))


# ---------------------------------------------------------------- main

def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    s = session()
    now = datetime.now(TZ)
    today = pd.Timestamp(now.date())
    days = [today + k * DAY for k in range(N_DAYS)]
    log(f"update for {today:%Y-%m-%d} ({now:%H:%M} Europe/Rome)")

    snow_model = joblib.load(MODELS / "snow_model.joblib")
    danger_models = joblib.load(MODELS / "danger_live.joblib")
    zones = pd.read_csv(PROCESSED / "zones.csv")
    zones = zones[zones.country == "IT"].reset_index(drop=True)
    names, names_source = zone_names(s)

    log("bulletins ...")
    b_status = update_bulletins(s, today)
    log("weather ...")
    series, wx_day, wx_fresh = get_weather(s, zones, today)
    feat = weather_features(series.drop(columns="source"))
    danger, b_fresh = danger_table(zones, days, feat, danger_models)
    log("gulliver ...")
    reports, g_status = latest_reports(s)
    log(f"  {g_status}")

    routes = clean_routes(pd.read_parquet(PROCESSED / "gulliver_routes.parquet"))
    routes["cluster"] = sc.start_clusters(routes)
    rf = route_features(routes)
    rep = reports.drop(columns=["lat", "lon", "alt_top", "exposure", "zone_id"], errors="ignore").merge(
        routes[["route_id", "lat", "lon", "alt_top", "exposure", "zone_id"]], on="route_id", how="inner")

    # snow model for every route and target day
    rows = pd.concat([rf.assign(date=t) for t in days], ignore_index=True)
    x = snow_features(rows, series.drop(columns="source"), feat)
    p = predict(snow_model, x, snow_model["method"])
    x["snow_model"] = p["score"]
    x["type"] = np.array(FAMILIES)[p["proba"].argmax(axis=1)]
    x["type_p"] = p["proba"].max(axis=1)

    cum = sc.cumulative_weather(feat)
    sl = snow_lines(zones, reports, today)
    stats = sc.crowd_stats(routes, reports, today, FULL_SEASONS)
    # crowd_score is 1 - exp(-activity / ref): the 90th percentile of popularity scores 1 - exp(-2.3) = 0.9
    ref = float(stats.base[stats.base > 0].quantile(0.9)) / 2.3

    meta_days, sizes = [], {}
    for k, t in enumerate(days):
        d = x[x.date == t].merge(routes[["route_id", "lat", "lon", "exposure"]], on="route_id")
        d["key"] = d.route_id
        obs = sc.observation_estimate(d, t, today, rep, cum, snow_model["type_rating"])
        d = d.merge(obs, on="key", how="left")
        d["snow"] = sc.blend(d.snow_model.to_numpy(), d.obs_value.to_numpy(), d.obs_weight.to_numpy())
        d["conf"] = sc.confidence(d.obs_weight.to_numpy())
        d = d.merge(sc.route_danger(d, danger[t]), on="route_id", how="left")
        wd = wx_day[wx_day.date == t].copy()
        wd["score"] = sc.weather_score(wd.cloud.to_numpy(), wd.gust.to_numpy(), wd.precip.to_numpy(), wd.t.to_numpy())
        d = d.merge(wd[["zone_id", "score"]].rename(columns={"score": "weather"}), on="zone_id", how="left")
        d = d.merge(sl, on="zone_id", how="left")
        d["portage"], d["cover"] = sc.snow_cover_score(d.snow_line.to_numpy(), d.alt_start.to_numpy(),
                                                       d.alt_top.to_numpy())
        d = d.merge(stats[["route_id"]].assign(crowd=sc.crowd_score(stats, t, ref)), on="route_id", how="left")
        d["score"] = (WEIGHTS["snow"] * (d.snow - 1) / 4 + WEIGHTS["weather"] * d.weather.fillna(0.5)
                      + WEIGHTS["snow_cover"] * d.cover)
        d = d.sort_values("score", ascending=False)

        cols = ["id", "score", "danger", "core", "problems", "core_problems", "snow", "snow_model", "snow_obs",
                "obs_n", "obs_age", "obs_weight", "conf", "type", "type_p", "obs_ids", "weather", "portage",
                "cover", "crowd"]
        out_rows = [[int(r.route_id), r1(r.score, 3), r1(r.level, 0), bool(r.core), r.problems, r.core_problems,
                     r1(r.snow, 2), r1(r.snow_model, 2), r1(r.obs_value, 2), int(r.obs_n), r1(r.obs_age, 0),
                     r1(r.obs_weight, 2), r.conf, r.type, r1(r.type_p, 2), r.obs_ids, r1(r.weather, 2),
                     r1(r.portage, 0), r1(r.cover, 2), r1(r.crowd, 2)] for r in d.itertuples()]
        zone_out = {}
        for z in zones.zone_id:
            w = wd[wd.zone_id == z]
            w = w.iloc[0] if len(w) else None
            src = series[(series.zone_id == z) & (series.date == t)].source
            s_line = sl[sl.zone_id == z].iloc[0]
            zone_out[z] = {
                "name": names.get(z, z),
                "danger": danger[t].get(z),
                "weather": None if w is None else {
                    "score": r1(w.score, 2), "cloud": r1(w.cloud, 0), "sun_h": r1(w.sunshine_duration / 3600, 1),
                    "day_h": r1(w.daylight_duration / 3600, 1), "gust": r1(w.gust, 0), "wind": r1(w.wind, 0),
                    "precip": r1(w.precip, 1), "snowfall": r1(w.snowfall, 1), "t": r1(w.t, 1),
                    "t_min": r1(w.t_min, 1), "t_max": r1(w.t_max, 1), "fzl": r1(w.fzl, 0),
                    "model_input": src.iloc[0] if len(src) else None},
                "snow_line": {"m": r1(s_line.snow_line, 0), "source": s_line.sl_source, "n": int(s_line.sl_n)},
            }
        est = [z for z, v in danger[t].items() if v and v["estimated"]]
        off = [z for z, v in danger[t].items() if v and not v["estimated"]]
        miss = [z for z, v in danger[t].items() if not v]
        day_obj = {"date": f"{t:%Y-%m-%d}", "offset": k, "weekday": t.day_name()[:3], "is_weekend": t.dayofweek >= 5,
                   "zones": zone_out, "cols": cols, "rows": out_rows}
        fname = f"day_{k}.json"
        sizes[fname] = write_json(fname, day_obj)
        methods = pd.Series([danger[t][z]["method"] for z in est]).value_counts().to_dict()
        meta_days.append({"offset": k, "date": f"{t:%Y-%m-%d}", "weekday": t.day_name()[:3],
                          "is_weekend": t.dayofweek >= 5, "file": fname, "official_zones": len(off),
                          "estimated_zones": len(est), "missing_zones": len(miss),
                          "estimated_methods": methods})
        log(f"{t:%Y-%m-%d}: {len(off)} zones official, {len(est)} estimated, {len(miss)} missing")

    # static route information
    st = routes.merge(stats.drop(columns=["cluster"]), on="route_id")
    route_cols = ["id", "title", "slug", "lat", "lon", "zone", "alt_start", "alt_top", "drop", "exposure", "grade",
                  "terrain", "district", "city", "cluster", "cluster_size", "rps", "cluster_rps", "weekend_share",
                  "recent_7d", "cluster_recent_7d", "n_reports"]
    prefix = "https://www.gulliver.it/itinerari/"
    route_rows = [[int(r.route_id), r.title, (r.url or "").replace(prefix, "").strip("/"), round(r.lat, 5),
                   round(r.lon, 5), r.zone_id, int(r.alt_start), int(r.alt_top), int(r.drop), r.exposure, r.grade,
                   r.terrain, r.district, r.city, int(r.cluster), int(r.cluster_size), r1(r.rps, 1),
                   r1(r.cluster_rps, 1), r1(r.weekend_share, 2), int(r.recent), int(r.cluster_recent), int(r.n)]
                  for r in st.itertuples()]
    sizes["routes.json"] = write_json("routes.json", {"url_prefix": prefix, "cols": route_cols, "rows": route_rows})

    # recent observations: structured fields and links only, never texts or titles
    recent = reports[(reports.date > today - 14 * DAY) & (reports.date <= today)].sort_values("date", ascending=False)
    obs_rows = [{"id": int(r.report_id), "route_id": int(r.route_id), "zone": r.zone_id, "date": f"{r.date:%Y-%m-%d}",
                 "snow_top": r.snow_top, "snow_low": r.snow_low, "family": FAMILY.get(r.snow_top),
                 "rating": r1(r.rating, 0), "snow_line": r1(r.snow_line, 0), "avalanche_obs": r.observations,
                 "url": r.url} for r in recent.itertuples()]
    sizes["observations.json"] = write_json("observations.json", {"days": 14, "reports": obs_rows})
    sizes["zones.geojson"] = write_json("zones.geojson", zone_geojson(zones, names, danger, days))

    ranking = RESULTS / "ranking_metrics.csv"
    meta = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "today": f"{today:%Y-%m-%d}", "timezone": "Europe/Rome", "days": meta_days,
        "sources": {
            "bulletins": {**b_fresh, **b_status},
            "weather": {**wx_fresh, "reference_elevation_m": REF_ELEVATION},
            "gulliver": g_status,
            "zone_names": names_source,
        },
        "weights": WEIGHTS,
        "models": {
            "snow": {"method": snow_model["method"], "trained_on": snow_model["seasons"],
                     "n_reports": snow_model["n_reports"], "test_2025_26": snow_model["test_metrics"]},
            "danger": {"horizon_test_2025_26": pd.read_csv(RESULTS / "horizon_metrics.csv").query(
                           "method in ['model, real forecast', 'last published level']")[
                           ["horizon", "method", "accuracy", "mae"]].round(3).to_dict("records"),
                       "trained_until": danger_models["trained_until"]},
            "ranking_backtest": pd.read_csv(ranking).round(3).to_dict("records") if ranking.exists() else None,
        },
        "families": FAMILIES,
        "sizes_bytes": sizes,
    }
    write_json("meta.json", meta)
    log(f"wrote {OUT}: " + ", ".join(f"{k} {v / 1024:.0f} kB" for k, v in sizes.items()))


if __name__ == "__main__":
    sys.exit(main())
