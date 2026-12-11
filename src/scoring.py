"""Scoring components of a route on a day, shared by app_update.py (live) and backtest_ranking.py.

  observation_estimate  snow quality from recent trip reports on the same / nearby / similar routes
  blend                 model value + observation value, weighted by how much the observations say
  bulletin parsing and route_danger   danger level the route touches, avalanche-problem "core zone"
  weather_score         0-1 quality of the day for a skier
  start_clusters / crowd_score        popularity of the route and of its starting point
  snow_cover_score      penalty for carrying the skis from the start up to the snow line

All weights and scales are hand-set constants (documented in web/data/README.md), not fitted.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

from train_snow import ASPECT_DEG

# CAAML allows "treeline" as an elevation bound; AINEVA uses it, so it needs a number to compare
# with route elevations. 2000 m is a typical treeline in the western Alps.
TREELINE = 2000
LEVELS = {"low": 1, "moderate": 2, "considerable": 3, "high": 4, "very_high": 5}
ASPECTS_EN = {"Nord": "N", "Nord-Est": "NE", "Est": "E", "Sud-Est": "SE", "Sud": "S", "Sud-Ovest": "SW",
              "Ovest": "W", "Nord-Ovest": "NW"}

# Observation blending: each recent report is weighted by recency, distance, aspect and elevation
# similarity, and by how little the weather has changed since (fresh snow, rain or warmth reset the
# surface, so an old report says little after them).
OBS_WINDOW = 10        # days of reports considered
OBS_TAU_DAYS = 4.0     # recency: weight exp(-age / tau)
OBS_TAU_KM = 6.0       # distance between starting points: exp(-d / tau), nothing beyond OBS_MAX_KM
OBS_MAX_KM = 30.0
OBS_TAU_ELEV = 600.0   # difference of top elevation: exp(-|dz| / tau)
SNOW_SCALE, RAIN_SCALE, PDD_SCALE = 15.0, 4.0, 10.0  # weather since the report: exp(-(S/15 + R/4 + PDD/10))
PRIOR_WEIGHT = 1.0     # the model counts as this many fully relevant observations
# A pair is "fully relevant" (weight 1) for a report on the same route, today, with no weather since.


def haversine_km(lat1, lon1, lat2, lon2) -> np.ndarray:
    """Great-circle distance in km; arguments broadcast like NumPy arrays."""
    lat1, lon1, lat2, lon2 = map(np.deg2rad, (lat1, lon1, lat2, lon2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 6371.0 * 2 * np.arcsin(np.sqrt(a))


def aspect_similarity(a: pd.Series, b: pd.Series) -> np.ndarray:
    """1 same aspect, 0.5 at 90 degrees, 0 opposite; 0.6 when either has no single aspect (Varie/Tutte)."""
    da, db = a.map(ASPECT_DEG).to_numpy(float), b.map(ASPECT_DEG).to_numpy(float)
    sim = (1 + np.cos(np.deg2rad(da - db))) / 2
    return np.where(np.isnan(sim), 0.6, sim)


def cumulative_weather(daily: pd.DataFrame) -> pd.DataFrame:
    """Running sums of snow, rain and positive degree-days per zone (from weather_features columns)."""
    d = daily[["zone_id", "date", "snow", "rain_alt", "pdd"]].sort_values(["zone_id", "date"]).copy()
    g = d.groupby("zone_id")
    for c in ("snow", "rain_alt", "pdd"):
        d[c] = g[c].cumsum()
    return d.set_index(["zone_id", "date"])


def observation_estimate(targets: pd.DataFrame, day: pd.Timestamp, until: pd.Timestamp, reports: pd.DataFrame,
                         cum: pd.DataFrame, type_rating: dict) -> pd.DataFrame:
    """Snow quality suggested by reports dated within OBS_WINDOW days before `day` and not after `until`.

    targets: key, route_id, lat, lon, alt_top, exposure.  reports: report_id, route_id, zone_id, date,
    lat, lon, alt_top, exposure, rating, snow_top.  cum: cumulative_weather.
    Returns per key: obs_value (1-5), obs_weight (sum of weights), obs_n, obs_age (newest, days), obs_ids."""
    r = reports[(reports.date <= until) & (reports.date > day - pd.Timedelta(days=OBS_WINDOW + 1))].copy()
    r["value"] = r.rating.fillna(r.snow_top.map(type_rating))
    r = r[r.value.notna()]
    empty = pd.DataFrame({"key": targets.key, "obs_value": np.nan, "obs_weight": 0.0, "obs_n": 0,
                          "obs_age": np.nan, "obs_ids": [[] for _ in range(len(targets))]})
    if r.empty or targets.empty:
        return empty
    # weather between the report and the target day, in the report's zone
    end = cum.reindex(pd.MultiIndex.from_arrays([r.zone_id, pd.DatetimeIndex([day] * len(r))])).to_numpy()
    start = cum.reindex(pd.MultiIndex.from_arrays([r.zone_id, r.date])).to_numpy()
    since = np.nan_to_num(end - start, nan=0.0).clip(min=0)
    r["w_wx"] = np.exp(-(since[:, 0] / SNOW_SCALE + since[:, 1] / RAIN_SCALE + since[:, 2] / PDD_SCALE))
    r["age"] = (day - r.date).dt.days

    t = targets[["key", "route_id", "lat", "lon", "alt_top", "exposure"]]
    p = t.merge(r[["report_id", "route_id", "lat", "lon", "alt_top", "exposure", "value", "w_wx", "age"]],
                how="cross", suffixes=("", "_r"))
    dist = haversine_km(p.lat, p.lon, p.lat_r, p.lon_r)
    same = p.route_id.to_numpy() == p.route_id_r.to_numpy()
    w_dist = np.where(same, 1.0, np.where(dist <= OBS_MAX_KM, np.exp(-dist / OBS_TAU_KM), 0.0))
    w_asp = np.where(same, 1.0, 0.1 + 0.9 * aspect_similarity(p.exposure, p.exposure_r))
    w_elev = np.where(same, 1.0, np.exp(-np.abs(p.alt_top - p.alt_top_r) / OBS_TAU_ELEV))
    p["w"] = np.exp(-p.age / OBS_TAU_DAYS) * w_dist * w_asp * w_elev * p.w_wx
    p = p[p.w > 0.01]  # negligible contributions would only inflate obs_n
    if p.empty:
        return empty
    p["wv"] = p.w * p.value
    p = p.sort_values("w", ascending=False)
    g = p.groupby("key", sort=False)
    out = pd.DataFrame({"obs_weight": g.w.sum(), "obs_n": g.w.size(), "obs_age": g.age.min(),
                        "obs_ids": g.report_id.agg(lambda s: [int(v) for v in s.iloc[:3]])})
    out["obs_value"] = g.wv.sum() / out.obs_weight
    out = empty[["key"]].merge(out.reset_index(), on="key", how="left")
    out["obs_weight"] = out.obs_weight.fillna(0.0)
    out["obs_n"] = out.obs_n.fillna(0).astype(int)
    out["obs_ids"] = [v if isinstance(v, list) else [] for v in out.obs_ids]
    return out


def blend(model: np.ndarray, obs_value: np.ndarray, obs_weight: np.ndarray) -> np.ndarray:
    """Weighted mean of the model value (weight PRIOR_WEIGHT) and the observation value (obs_weight),
    clipped to 1-5. With no observations it returns the model value."""
    w = np.nan_to_num(obs_weight)
    return np.clip((PRIOR_WEIGHT * model + w * np.nan_to_num(obs_value)) / (PRIOR_WEIGHT + w), 1, 5)


def confidence(obs_weight: np.ndarray) -> np.ndarray:
    """Label of how much the snow value rests on observations: high, medium or low (model only)."""
    return np.where(obs_weight >= 1.5, "high", np.where(obs_weight >= 0.4, "medium", "low"))


# ---------------------------------------------------------------- avalanche bulletin

def _elev(e: dict | None) -> tuple[float | None, float | None]:
    """Lower and upper bound in metres of a CAAML elevation object; None for an open bound."""
    def metres(bound) -> float | None:
        if bound is None:
            return None
        return float(TREELINE) if str(bound).lower() == "treeline" else float(bound)
    e = e or {}
    return metres(e.get("lowerBound")), metres(e.get("upperBound"))


# CAAML validTimePeriod: a bulletin can rate the morning and the afternoon separately (typically
# for wet snow in spring).
PERIOD = {"all_day": "all", "earlier": "am", "later": "pm"}


def parse_bulletin(path: Path, prefixes: tuple[str, ...]) -> dict:
    """CAAML v6 file -> {zone_id: {bands, problems, published, tendency, bulletin_id}}.

    bands: [lower m or None, upper m or None, level, "all"/"am"/"pm"];
    problems: {type, aspects, lo, hi, period}.
    A zone in several bulletins of the same day gets the union of their bands and problems.
    """
    out: dict = {}
    for b in json.loads(path.read_text(encoding="utf-8")).get("bulletins", []):
        bands = []
        for r in b.get("dangerRatings", []):
            if r.get("mainValue") in LEVELS:
                lo, hi = _elev(r.get("elevation"))
                bands.append([lo, hi, LEVELS[r["mainValue"]], PERIOD.get(r.get("validTimePeriod"), "all")])
        if not bands:
            continue
        probs = []
        for p in b.get("avalancheProblems", []):
            lo, hi = _elev(p.get("elevation"))
            probs.append({"type": p.get("problemType"), "aspects": list(p.get("aspects") or []), "lo": lo, "hi": hi,
                          "period": PERIOD.get(p.get("validTimePeriod"), "all")})
        tend = [t.get("tendencyType") for t in b.get("tendency", []) if t.get("tendencyType")]
        for reg in b.get("regions", []):
            z = reg.get("regionID", "")
            if not z.startswith(prefixes):
                continue
            e = out.setdefault(z, {"bands": [], "problems": [], "published": b.get("publicationTime"),
                                   "tendency": tend[0] if tend else None, "bulletin_id": b.get("bulletinID")})
            e["bands"] += bands
            e["problems"] += probs
    return out


def _touches(lo: float | None, hi: float | None, a0: np.ndarray, a1: np.ndarray) -> np.ndarray:
    """Does the elevation interval [lo, hi] (None = open) intersect each route's [a0, a1]?"""
    ok = np.ones(len(a0), bool)
    if lo is not None:
        ok &= a1 >= lo
    if hi is not None:
        ok &= a0 <= hi
    return ok


def route_danger(routes: pd.DataFrame, zone_info: dict) -> pd.DataFrame:
    """Danger seen by each route, from the bulletin of its zone.

    routes: route_id, zone_id, alt_start, alt_top, exposure. zone_info: zone -> {bands, problems}.
    Returns per route: level (max over the bands its elevation span touches), core (aspect and
    elevation inside a problem), the problem types touching its elevation span, and the subset whose
    aspects match too. A route with several aspects (Varie/Tutte) is treated as matching any aspect,
    the cautious choice.
    """
    out = []
    for z, g in routes.groupby("zone_id", sort=False):
        info = zone_info.get(z)
        a0, a1 = g.alt_start.to_numpy(float), g.alt_top.to_numpy(float)
        if not info:
            out.append(pd.DataFrame({"route_id": g.route_id, "level": np.nan, "core": False,
                                     "problems": [[] for _ in range(len(g))],
                                     "core_problems": [[] for _ in range(len(g))]}))
            continue
        level = np.zeros(len(g))
        for lo, hi, lvl, _ in info["bands"]:
            level = np.where(_touches(lo, hi, a0, a1), np.maximum(level, lvl), level)
        asp = g.exposure.map(ASPECTS_EN)
        no_single = g.exposure.isin(["Varie", "Tutte"]).to_numpy()
        probs = [[] for _ in range(len(g))]
        core = [[] for _ in range(len(g))]
        for p in info["problems"]:
            elev_ok = _touches(p["lo"], p["hi"], a0, a1)
            # a problem without aspects applies to all of them
            asp_ok = no_single | asp.isin(p["aspects"]).to_numpy() if p["aspects"] else np.ones(len(g), bool)
            for i in np.flatnonzero(elev_ok):
                if p["type"] not in probs[i]:
                    probs[i].append(p["type"])
                if asp_ok[i] and p["type"] not in core[i]:
                    core[i].append(p["type"])
        out.append(pd.DataFrame({"route_id": g.route_id.to_numpy(), "level": np.where(level > 0, level, np.nan),
                                 "core": [bool(c) for c in core], "problems": probs, "core_problems": core}))
    return pd.concat(out, ignore_index=True)


# ---------------------------------------------------------------- weather of the day

def weather_score(cloud: np.ndarray, gust: np.ndarray, precip: np.ndarray, temp: np.ndarray) -> np.ndarray:
    """0-1 from daytime (08-16) values at 2000 m: mean cloud cover %, max gust km/h, precipitation mm,
    mean temperature C. Weights: sun 0.35, wind 0.25, dry 0.30, temperature 0.10.

    Each part is 1 when the condition is harmless and falls linearly: gusts from 20 to 80 km/h,
    precipitation from 0 to 8 mm, temperature outside -10..+5 C down to 0 at -25 and +15 C.
    """
    sun = 1 - np.clip(cloud, 0, 100) / 100
    wind = np.clip(1 - (gust - 20) / 60, 0, 1)
    dry = np.clip(1 - precip / 8, 0, 1)
    temp_ok = np.where(temp < -10, np.clip(1 - (-10 - temp) / 15, 0, 1),
                       np.where(temp > 5, np.clip(1 - (temp - 5) / 10, 0, 1), 1.0))
    return 0.35 * sun + 0.25 * wind + 0.30 * dry + 0.10 * temp_ok


# ---------------------------------------------------------------- snow cover

def snow_cover_score(snow_line: np.ndarray, alt_start: np.ndarray,
                     alt_top: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Portage (metres to walk up before skinning) and a 0-1 score: 1 with no portage, 0 from 600 m,
    0 also when the snow line is within 200 m of the top."""
    portage = np.clip(snow_line - alt_start, 0, None)
    score = np.clip(1 - portage / 600, 0, 1)
    score = np.where(snow_line >= alt_top - 200, 0.0, score)
    return portage, score


# ---------------------------------------------------------------- crowd

CLUSTER_KM = 0.3  # routes starting within 300 m share a car park
# Weekend share of a cluster, shrunk towards the overall share (57% of reports are on Sat/Sun) with
# the weight of 5 reports, so that a cluster with two reports does not get 0% or 100%.
WEEKEND_PRIOR, WEEKEND_PRIOR_N = 0.57, 5.0


def start_clusters(routes: pd.DataFrame) -> np.ndarray:
    """Cluster label per route: routes whose starting points are within CLUSTER_KM of each other,
    directly or through a chain of routes, share a label (single linkage, via union-find)."""
    lat, lon = routes.lat.to_numpy(), routes.lon.to_numpy()
    parent = np.arange(len(routes))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for i in range(len(routes)):
        d = haversine_km(lat[i], lon[i], lat[i + 1:], lon[i + 1:])
        for j in np.flatnonzero(d <= CLUSTER_KM) + i + 1:
            a, b = find(i), find(j)
            if a != b:
                parent[b] = a
    roots = np.array([find(i) for i in range(len(routes))])
    return pd.factorize(roots)[0]


def crowd_stats(routes: pd.DataFrame, reports: pd.DataFrame, today: pd.Timestamp, seasons: list[str]) -> pd.DataFrame:
    """Raw popularity counts per route. routes: route_id, cluster. reports: route_id, date, season."""
    full = reports[reports.season.isin(seasons)]
    n_route = full.groupby("route_id").size()
    we = full[full.date.dt.dayofweek >= 5].groupby("route_id").size()
    recent = reports[(reports.date > today - pd.Timedelta(days=7)) & (reports.date <= today)].groupby("route_id").size()
    s = routes[["route_id", "cluster"]].copy()
    s["n"] = s.route_id.map(n_route).fillna(0)
    s["n_we"] = s.route_id.map(we).fillna(0)
    s["recent"] = s.route_id.map(recent).fillna(0)
    g = s.groupby("cluster")
    s["rps"] = s.n / len(seasons)
    s["cluster_rps"] = g.n.transform("sum") / len(seasons)
    s["cluster_recent"] = g.recent.transform("sum")
    s["cluster_size"] = g.route_id.transform("size")
    n_c, we_c = g.n.transform("sum"), g.n_we.transform("sum")
    s["weekend_share"] = (we_c + WEEKEND_PRIOR * WEEKEND_PRIOR_N) / (n_c + WEEKEND_PRIOR_N)
    s["base"] = 0.6 * s.rps + 0.4 * s.cluster_rps  # reports per season, route and car park
    return s


def crowd_score(stats: pd.DataFrame, day: pd.Timestamp, ref: float) -> np.ndarray:
    """0-1 expected crowding on `day`: seasonal popularity scaled by the share of reports that fall on
    that kind of day (weekend or weekday), plus reports of the last 7 days."""
    ws = stats.weekend_share.to_numpy()
    factor = ws / (2 / 7) if day.dayofweek >= 5 else (1 - ws) / (5 / 7)
    activity = stats.base.to_numpy() * factor + 10 * stats.recent.to_numpy() + 4 * (
        stats.cluster_recent.to_numpy() - stats.recent.to_numpy())
    return 1 - np.exp(-activity / ref)
