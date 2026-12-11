"""Turn the raw downloads into one table with a row per zone and day.

Inputs : data/raw/bra/**.xml, data/raw/aineva/*.json, data/raw/weather/*.json
Outputs: data/processed/bulletins.parquet  (zone_id, date, danger, ...)
         data/processed/weather.parquet    (zone_id, date, daily weather)
         data/processed/dataset.parquet    (bulletins + weather features + lagged danger)

`date` is always the day the danger level is valid for. Only inputs that exist in both countries are
built, so that a model trained on France can be applied to Italy unchanged.
"""
from __future__ import annotations

import json
import sys
import xml.etree.ElementTree as ET

import numpy as np
import pandas as pd

from common import PROCESSED, RAW, season_of

LEVELS = {"low": 1, "moderate": 2, "considerable": 3, "high": 4, "very_high": 5}  # CAAML names
IT_REGIONS = ("IT-21", "IT-23")  # Piemonte, Valle d'Aosta
TENDENCY = {"decreasing": -1.0, "steady": 0.0, "increasing": 1.0}
N_NEIGHBOURS = 3


def _int(v: str | None) -> float:
    """Danger level 1-5 from an XML attribute; NaN when missing, empty or out of range."""
    try:
        n = int(v)
        return n if 1 <= n <= 5 else np.nan
    except (TypeError, ValueError):
        return np.nan


def parse_bra() -> pd.DataFrame:
    """One row per French massif and validity day: overall level, levels below/above the elevation
    threshold, and the sign of the change announced for the next day."""
    rows, bad = [], 0
    for path in (RAW / "bra").rglob("*.xml"):
        try:
            root = ET.parse(path).getroot()
            if root.tag != "BULLETINS_NEIGE_AVALANCHE":  # 2018-2023 files wrap it in <Bulletins>
                root = root.find("BULLETINS_NEIGE_AVALANCHE")
            risk = root.find("CARTOUCHERISQUE/RISQUE")
            code = int(root.get("ID"))
        except (ET.ParseError, AttributeError, TypeError, ValueError):
            bad += 1
            continue
        if risk is None or code > 23:  # no rating, or not an Alpine massif
            continue
        # RISQUE1/2: level below/above the elevation threshold, EVOLURISQUE1/2: level later in the day.
        # RISQUEMAXI is sometimes empty; the highest of the four is then the day's level.
        r1, r2 = _int(risk.get("RISQUE1")), _int(risk.get("RISQUE2"))
        e1, e2 = _int(risk.get("EVOLURISQUE1")), _int(risk.get("EVOLURISQUE2"))
        parts = [v for v in (r1, r2, e1, e2) if not np.isnan(v)]
        danger = _int(risk.get("RISQUEMAXI"))
        if np.isnan(danger) and parts:
            danger = max(parts)
        rows.append({
            "zone_id": f"FR-{code:02d}",
            "date": root.get("DATEVALIDITE", "")[:10],
            "issued": root.get("DATEDIFFUSION") or root.get("DATEBULLETIN"),
            "danger": danger,
            "danger_low_elev": r1,
            "danger_high_elev": r2 if not np.isnan(r2) else r1,
            # outlook for the day after the validity day (RISQUEMAXIJ2 exists only from 2023/24 on)
            "tendency": np.sign(_int(risk.get("RISQUEMAXIJ2")) - danger),
        })
    df = pd.DataFrame(rows)
    print(f"BRA: {len(df)} parsed files, {bad} unreadable")
    df = df.dropna(subset=["danger"])
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    df = df.dropna(subset=["date"])
    # A bulletin can be amended after publication: keep the last one issued for each zone and day.
    df = df.sort_values("issued").drop_duplicates(["zone_id", "date"], keep="last")
    return df.drop(columns="issued")


def parse_aineva() -> pd.DataFrame:
    """One row per Italian micro-region and day, from the CAAML v6 files.

    A CAAML bulletin can give a level per elevation band: the highest is the day's level (as in the
    French RISQUEMAXI), the lowest stands in for the level below the threshold.
    """
    rows = []
    for path in sorted((RAW / "aineva").glob("*.json")):
        day = path.stem
        for b in json.loads(path.read_text(encoding="utf-8")).get("bulletins", []):
            ratings = b.get("dangerRatings", [])
            values = [LEVELS[r["mainValue"]] for r in ratings if r.get("mainValue") in LEVELS]
            if not values:
                continue
            tend = [TENDENCY.get(t.get("tendencyType"), np.nan) for t in b.get("tendency", [])]
            for reg in b.get("regions", []):
                rid = reg["regionID"]
                if rid.startswith(IT_REGIONS):
                    rows.append({"zone_id": rid, "date": day, "danger": max(values),
                                 "danger_low_elev": min(values), "danger_high_elev": max(values),
                                 "tendency": tend[0] if tend else np.nan})
    df = pd.DataFrame(rows)
    df["date"] = pd.to_datetime(df["date"])
    # A zone can appear in a morning and an afternoon bulletin: keep the highest level of the day.
    df = df.groupby(["zone_id", "date"], as_index=False).max()
    print(f"AINEVA: {len(df)} zone-days")
    return df


# Open-Meteo daily variable names -> our column names
WEATHER_NAMES = {
    "temperature_2m_max": "t_max", "temperature_2m_min": "t_min", "temperature_2m_mean": "t_mean",
    "precipitation_sum": "precip", "rain_sum": "rain", "snowfall_sum": "snowfall_model",
    "wind_speed_10m_max": "wind_max", "wind_gusts_10m_max": "gust_max",
    "wind_direction_10m_dominant": "wind_dir", "shortwave_radiation_sum": "radiation",
}


def load_weather() -> pd.DataFrame:
    """All downloaded daily weather, one row per zone and day, with our column names."""
    frames = []
    for path in (RAW / "weather").glob("*.json"):
        zone_id = path.stem.rsplit("_", 1)[0]
        daily = json.loads(path.read_text(encoding="utf-8"))["daily"]
        f = pd.DataFrame(daily).rename(columns={"time": "date"})
        f["zone_id"] = zone_id
        frames.append(f)
    w = pd.concat(frames, ignore_index=True)
    w["date"] = pd.to_datetime(w["date"])
    w = w.rename(columns=WEATHER_NAMES)
    return w.sort_values(["zone_id", "date"]).reset_index(drop=True)


def weather_features(w: pd.DataFrame) -> pd.DataFrame:
    """Features describing the weather up to and including each day, per zone and winter.

    Rolling windows restart every winter and never look past the row's own date, so a feature never
    contains information from after the day it describes.
    """
    w = w.copy()
    w["season"] = w["date"].map(season_of)
    # Precipitation counted as snow (mm of water) when the daily mean at 2000 m is at most 1 C.
    # Unlike the API's `snowfall_sum`, this split follows any change made to the temperatures: the
    # forecast bias correction (train_horizon.py) and the elevation shift (train_snow.py).
    w["snow"] = np.where(w["t_mean"] <= 1.0, w["precip"], 0.0)
    w["rain_alt"] = w["precip"] - w["snow"]
    w["pdd"] = w["t_mean"].clip(lower=0)  # positive degree-days
    w["freeze_thaw"] = ((w["t_max"] > 0) & (w["t_min"] < 0)).astype(int)
    rad = np.deg2rad(w["wind_dir"])
    w["wind_dir_sin"], w["wind_dir_cos"] = np.sin(rad), np.cos(rad)

    g = w.groupby(["zone_id", "season"], sort=False)

    def roll(col: str, n: int, how: str) -> pd.Series:
        """Rolling `how` over the last n days, including the current one, within each zone and winter."""
        return g[col].transform(lambda s: getattr(s.rolling(n, min_periods=1), how)())

    for n in (3, 7):
        w[f"snow_{n}d"] = roll("snow", n, "sum")
        w[f"rain_{n}d"] = roll("rain_alt", n, "sum")
        w[f"t_mean_{n}d"] = roll("t_mean", n, "mean")
        w[f"pdd_{n}d"] = roll("pdd", n, "sum")
    w["wind_max_3d"] = roll("wind_max", 3, "max")
    w["gust_max_3d"] = roll("gust_max", 3, "max")
    w["radiation_3d"] = roll("radiation", 3, "mean")
    w["snow_season"] = g["snow"].cumsum()
    # wind transport proxy: fresh snow available to be moved, times how hard the wind blew
    w["drift"] = w["snow"] * w["gust_max"]
    w["drift_3d"] = w["snow_3d"] * w["gust_max_3d"]
    # longer memory, as a rough indication of how the snowpack was built
    w["snow_14d"] = roll("snow", 14, "sum")
    w["snow_30d"] = roll("snow", 30, "sum")
    w["t_mean_14d"] = roll("t_mean", 14, "mean")
    # cold clear nights build faceted weak layers in a shallow snowpack
    w["cold_dry"] = ((w["t_min"] < -8) & (w["precip"] < 1)).astype(int)
    w["cold_dry_21d"] = roll("cold_dry", 21, "sum")
    w["t_change_3d"] = w["t_mean"] - g["t_mean"].shift(3)
    for col in ("snow", "t_mean", "wind_max", "rain_alt"):
        w[f"{col}_lag1"] = g[col].shift(1)

    def days_since(s: pd.Series) -> pd.Series:
        """Days since the last day with at least 5 mm of snow (NaN before the first one)."""
        last = pd.Series(np.where(s >= 5, np.arange(len(s)), np.nan), index=s.index).ffill()
        return pd.Series(np.arange(len(s)), index=s.index) - last

    w["days_since_snow"] = g["snow"].transform(days_since)
    # day 0 is 1 November; October days are negative
    start_year = w["date"].dt.year.where(w["date"].dt.month >= 8, w["date"].dt.year - 1)
    w["day_of_season"] = (w["date"] - pd.to_datetime(start_year.astype(str) + "-11-01")).dt.days
    return w.drop(columns=["wind_dir", "cold_dry"])


def neighbour_mean(wide: pd.DataFrame) -> pd.Series:
    """Mean, per zone and date, of the N_NEIGHBOURS nearest zones of the same country.

    wide: a date x zone_id table of levels. Neighbours are restricted to the same country because the
    French and Italian services rate the same conditions differently. Distances are between the
    weather points in zones.csv, on an equirectangular projection (fine at this scale).
    Returns a Series indexed by (zone_id, date).
    """
    zones = pd.read_csv(PROCESSED / "zones.csv").set_index("zone_id")
    neigh = {}
    for z, row in zones.iterrows():
        same = zones[(zones.country == row.country) & (zones.index != z)]
        dist = (same.lat - row.lat) ** 2 + ((same.lon - row.lon) * np.cos(np.deg2rad(row.lat))) ** 2
        near = [n for n in dist.nsmallest(N_NEIGHBOURS).index if n in wide.columns]
        if z in wide.columns and near:
            neigh[z] = wide[near].mean(axis=1)
    return pd.concat(neigh, names=["zone_id"])


def danger_lags(b: pd.DataFrame) -> pd.DataFrame:
    """Information from the bulletins published before each day.

    Lags are looked up by calendar date, not by row position, so a gap in the bulletins (e.g. no
    bulletin on a day) gives a missing value instead of silently using an older level.
    """
    b = b.sort_values(["zone_id", "date"]).copy()
    idx = b.set_index(["zone_id", "date"])["danger"]
    for k in (1, 2, 3):
        prev = pd.MultiIndex.from_arrays([b["zone_id"], b["date"] - pd.Timedelta(days=k)])
        b[f"danger_lag{k}"] = idx.reindex(prev).to_numpy()
    b["danger_mean_3d"] = b[["danger_lag1", "danger_lag2", "danger_lag3"]].mean(axis=1)
    b["danger_trend"] = b["danger_lag1"] - b["danger_lag3"]

    # what the forecaster announced for this day in the bulletin of the day before
    prev = pd.MultiIndex.from_arrays([b["zone_id"], b["date"] - pd.Timedelta(days=1)])
    b["tendency_prev"] = b.set_index(["zone_id", "date"])["tendency"].reindex(prev).to_numpy()

    # mean level, the day before, in the nearest zones
    wide = b.pivot(index="date", columns="zone_id", values="danger_lag1")
    neigh = neighbour_mean(wide).rename("neigh_lag1").reset_index()
    b = b.merge(neigh, on=["zone_id", "date"], how="left")
    b["neigh_diff"] = b["neigh_lag1"] - b["danger_lag1"]
    return b.drop(columns="tendency")


def main() -> None:
    PROCESSED.mkdir(parents=True, exist_ok=True)
    fr, it = parse_bra(), parse_aineva()
    fr["country"], it["country"] = "FR", "IT"
    bulletins = pd.concat([fr, it], ignore_index=True)
    bulletins["danger"] = bulletins["danger"].astype(int)
    bulletins.to_parquet(PROCESSED / "bulletins.parquet", index=False)

    weather = load_weather()
    weather.to_parquet(PROCESSED / "weather.parquet", index=False)

    data = danger_lags(bulletins).merge(weather_features(weather), on=["zone_id", "date"], how="left")
    # Bulletin days without weather: June bulletins (weather stops on 31 May) and any winter
    # whose weather has not been downloaded yet.
    missing = data["t_mean"].isna().sum()
    data = data.dropna(subset=["t_mean"])
    data.to_parquet(PROCESSED / "dataset.parquet", index=False)

    print(f"dataset: {len(data)} rows ({missing} bulletin rows dropped for missing weather)")
    summary = data.groupby(["country", "season"]).agg(
        rows=("danger", "size"), zones=("zone_id", "nunique"), mean_danger=("danger", "mean"))
    print(summary.round(2))
    print(data.groupby("country")["danger"].value_counts(normalize=True).unstack().round(3))


if __name__ == "__main__":
    sys.exit(main())
