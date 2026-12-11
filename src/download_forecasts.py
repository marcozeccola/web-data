"""Download the weather *forecasts* that were available at the time, for the Italian zones.

The training data use observed weather. To test predictions 2-3 days ahead in realistic conditions,
the model must instead be fed the forecast that existed when the prediction would have been made.
Open-Meteo's Previous Runs API keeps, for every hour, the value forecast N days earlier
(`<variable>_previous_dayN`). We download leads 1 to 4 days for the 40 Italian zones, same point
and reference elevation as download_weather.py. train_horizon.py aggregates the hourly values to
the same daily variables as the archive.

Two winters: 2025/26 is the test winter; 2024/25 is used only to measure, and then remove, the
systematic difference between forecasts and the archive weather the models are trained on.

Output: data/raw/forecast/<zone_id>_<first year of the season>_lead<N>.json (hourly, as returned)
Existing files are skipped, so it can be re-run until complete.
"""
from __future__ import annotations

import csv
import json
import sys
import time

from common import PROCESSED, RAW, session
from download_weather import REF_ELEVATION

API = "https://previous-runs-api.open-meteo.com/v1/forecast"
SEASONS = {2024: ("2024-10-20", "2025-05-31"), 2025: ("2025-10-20", "2026-05-31")}
LEADS = (1, 2, 3, 4)
# Hourly counterparts of download_weather.DAILY (the API has no daily values for previous runs).
HOURLY = ["temperature_2m", "precipitation", "rain", "snowfall", "wind_speed_10m",
          "wind_gusts_10m", "wind_direction_10m", "shortwave_radiation"]
PAUSE = 5.0  # seconds between requests
OUT = RAW / "forecast"


def fetch(s, zone: dict, year: int, lead: int) -> dict:
    """Hourly forecast issued `lead` days ahead, for one zone and winter. Retries on 429, 5xx, network errors."""
    params = {
        "latitude": zone["lat"], "longitude": zone["lon"], "elevation": REF_ELEVATION,
        "start_date": SEASONS[year][0], "end_date": SEASONS[year][1], "timezone": "Europe/Rome",
        "hourly": ",".join(f"{v}_previous_day{lead}" for v in HOURLY),
    }
    wait = 60
    while True:
        try:
            r = s.get(API, params=params, timeout=120)
        except Exception as e:
            print(f"  network error ({e.__class__.__name__}), retry in {wait}s", flush=True)
            time.sleep(wait)
            continue
        if r.status_code == 200:
            return r.json()
        if r.status_code == 429 or r.status_code >= 500:
            print(f"  {r.status_code}: {r.text[:120]!r} -> waiting {wait}s", flush=True)
            time.sleep(wait)
            wait = min(wait * 2, 1800)
            continue
        r.raise_for_status()


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    with open(PROCESSED / "zones.csv", encoding="utf-8") as fh:
        zones = [z for z in csv.DictReader(fh) if z["country"] == "IT"]
    jobs = [(z, y, n) for y in sorted(SEASONS, reverse=True) for z in zones for n in LEADS
            if not (OUT / f"{z['zone_id']}_{y}_lead{n}.json").exists()]
    # Optional "<part> <parts>" arguments split the work between copies run in parallel; each copy
    # takes every parts-th job, so they never request the same file.
    if len(sys.argv) == 3:
        part, parts = map(int, sys.argv[1:])
        jobs = jobs[part::parts]
    print(f"{len(zones)} zones, {len(jobs)} requests to do", flush=True)
    s = session()
    for i, (z, y, n) in enumerate(jobs, 1):
        data = fetch(s, z, y, n)
        (OUT / f"{z['zone_id']}_{y}_lead{n}.json").write_text(json.dumps(data), encoding="utf-8")
        if i % 10 == 0:
            print(f"{i}/{len(jobs)}", flush=True)
        time.sleep(PAUSE)
    print("done")


if __name__ == "__main__":
    sys.exit(main())
