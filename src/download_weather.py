"""Download daily historical weather from Open-Meteo for every bulletin zone.

One point per zone (centre of the French massif or of the Italian micro-region). Open-Meteo is asked
for the weather at a fixed elevation of 2000 m rather than at the model grid's own elevation, so that
zones with very different terrain are described at the same height. One request per zone and winter
(1 October - 31 May; October gives the snowpack history before the first bulletins).

Output: data/raw/weather/<zone_id>_<first year of the season>.json and data/processed/zones.csv
The free API is rate limited, so requests are paced and the script backs off when it is told to.
Existing files are skipped, so it can be re-run until complete. An optional argument moves the
first Italian winter back (e.g. `python download_weather.py 2010`), for the snow model, which is
trained on Gulliver reports and needs no bulletins.
"""
from __future__ import annotations

import csv
import json
import sys
import time
from datetime import date

from common import PROCESSED, RAW, session

API = "https://archive-api.open-meteo.com/v1/archive"
REF_ELEVATION = 2000  # metres, typical ski touring elevation
DAILY = [
    "temperature_2m_max", "temperature_2m_min", "temperature_2m_mean",
    "precipitation_sum", "rain_sum", "snowfall_sum",
    "wind_speed_10m_max", "wind_gusts_10m_max", "wind_direction_10m_dominant",
    "shortwave_radiation_sum",
]
FR_FIRST_SEASON, IT_FIRST_SEASON, LAST_SEASON = 2016, 2024, 2025  # first calendar year of each winter
PAUSE = 5.0  # seconds between requests, to stay within the free API's per-minute limit
OUT = RAW / "weather"


def ring_centroid(ring: list[list[float]]) -> tuple[float, float, float]:
    """Area-weighted centroid of a polygon ring (shoelace formula). Returns lon, lat, |area|."""
    a = cx = cy = 0.0
    for (x0, y0, *_), (x1, y1, *_) in zip(ring, ring[1:]):
        cross = x0 * y1 - x1 * y0
        a += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    if a == 0:
        return ring[0][0], ring[0][1], 0.0
    return cx / (3 * a), cy / (3 * a), abs(a / 2)


def centroid(geometry: dict) -> tuple[float, float]:
    """Area-weighted centroid (lon, lat) of a GeoJSON Polygon or MultiPolygon, ignoring holes."""
    polys = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
    parts = [ring_centroid(p[0]) for p in polys]
    total = sum(p[2] for p in parts) or 1.0
    return sum(p[0] * p[2] for p in parts) / total, sum(p[1] * p[2] for p in parts) / total


def load_zones() -> list[dict]:
    """Bulletin zones with their weather point: French Alpine massifs, then Italian micro-regions."""
    zones = []
    fr = json.loads((RAW / "massifs_fr.geojson").read_text(encoding="utf-8"))
    for f in fr["features"]:
        p = f["properties"]
        if p["code"] <= 23:  # codes 1-23 are the Alps; the rest are the Pyrenees and Corsica
            zones.append({"zone_id": f"FR-{p['code']:02d}", "country": "FR", "name": p["title"],
                          "lon": p["lon_center"], "lat": p["lat_center"]})
    today = date.today().isoformat()
    for reg in ("IT-21", "IT-23"):
        it = json.loads((RAW / f"regions_{reg}.geojson").read_text(encoding="utf-8"))
        for f in it["features"]:
            p = f["properties"]
            if p.get("end_date") and p["end_date"] < today:
                continue  # superseded boundary: EAWS keeps old versions with an end date
            lon, lat = centroid(f["geometry"])
            zones.append({"zone_id": p["id"], "country": "IT", "name": p["id"],
                          "lon": round(lon, 5), "lat": round(lat, 5)})
    return zones


def fetch(s, zone: dict, year: int) -> dict:
    """Daily weather of one zone for one winter. Retries forever on network errors, 429 and 5xx."""
    params = {
        "latitude": zone["lat"], "longitude": zone["lon"], "elevation": REF_ELEVATION,
        "start_date": f"{year}-10-01", "end_date": f"{year + 1}-05-31",
        "daily": ",".join(DAILY), "timezone": "Europe/Rome",
    }
    wait = 60
    while True:
        try:
            r = s.get(API, params=params, timeout=90)
        except Exception as e:
            print(f"  network error ({e.__class__.__name__}), retry in {wait}s", flush=True)
            time.sleep(wait)
            continue
        if r.status_code == 200:
            return r.json()
        if r.status_code == 429 or r.status_code >= 500:
            reason = r.text[:120].replace("\n", " ")
            print(f"  {r.status_code}: {reason} -> waiting {wait}s", flush=True)
            time.sleep(wait)
            wait = min(wait * 2, 1800)
            continue
        r.raise_for_status()


def main(it_first: int = IT_FIRST_SEASON) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    PROCESSED.mkdir(parents=True, exist_ok=True)
    zones = load_zones()
    with open(PROCESSED / "zones.csv", "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(zones[0]))
        w.writeheader()
        w.writerows(zones)

    # Italian zones first: fewer requests, and they are needed by every experiment.
    jobs = [(z, y) for z in zones if z["country"] == "IT" for y in range(it_first, LAST_SEASON + 1)]
    jobs += [(z, y) for z in zones if z["country"] == "FR" for y in range(FR_FIRST_SEASON, LAST_SEASON + 1)]
    jobs = [(z, y) for z, y in jobs if not (OUT / f"{z['zone_id']}_{y}.json").exists()]
    print(f"{len(zones)} zones, {len(jobs)} requests to do", flush=True)

    s = session()
    for i, (z, y) in enumerate(jobs, 1):
        data = fetch(s, z, y)
        (OUT / f"{z['zone_id']}_{y}.json").write_text(json.dumps(data), encoding="utf-8")
        if i % 20 == 0:
            print(f"{i}/{len(jobs)}", flush=True)
        time.sleep(PAUSE)
    print("done")


if __name__ == "__main__":
    sys.exit(main(*map(int, sys.argv[1:2])))
