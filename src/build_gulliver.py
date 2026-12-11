"""Turn the Gulliver downloads into tables, and place every route in a bulletin zone.

Inputs : data/raw/gulliver/reports/*.json, data/raw/gulliver/routes/*.json, zone boundaries
Outputs: data/processed/gulliver_routes.parquet   one row per route, with zone_id when it falls
                                                  in one of our Italian zones or French massifs
         data/processed/gulliver_reports.parquet  one row per trip report, with the route's data

A route is placed in the zone that contains its coordinates (the starting point given on the
route page). The author is kept only as a pseudonymous hash, enough to count distinct people.
Report texts stay in data/, which is not published.
"""
from __future__ import annotations

import hashlib
import html
import json
import re
import sys

import numpy as np
import pandas as pd
from shapely.geometry import Point, shape
from shapely.strtree import STRtree

from common import PROCESSED, RAW, season_of

SRC = RAW / "gulliver"
TAG = re.compile(r"<[^>]+>")


def text(s: str | None) -> str:
    """Plain text from an HTML fragment."""
    return html.unescape(TAG.sub(" ", s or "")).replace("\xa0", " ").strip()


def number(s) -> float:
    """Float from a user-typed field, accepting a decimal comma; NaN when it is not a number."""
    try:
        return float(str(s).replace(",", ".").strip())
    except ValueError:
        return np.nan


def pages(folder: str):
    """Every item of every downloaded page of `folder`, in page order (duplicates possible)."""
    for path in sorted((SRC / folder).glob("page_*.json")):
        yield from json.loads(path.read_text(encoding="utf-8")).values()


def parse_routes() -> pd.DataFrame:
    """One row per route. Fields are user-entered and often missing, hence the defensive access."""
    rows = []
    for r in pages("routes"):
        meta = r.get("meta") or {}
        data = meta.get("data") or {}
        coords = ((meta.get("geo") or {}).get("coords") or {}).get("value") or {}

        def get(key: str):
            return (data.get(key) or {}).get("value")

        rows.append({
            "route_id": int(r["ID"]), "title": text(r.get("title")), "url": r.get("permalink"),
            "lat": number(coords.get("lat")), "lon": number(coords.get("lng")),
            "alt_start": number(get("alt_start")), "alt_top": number(get("alt_top")), "drop": number(get("drop")),
            "exposure": get("exposure") or None, "grade": get("grade_skimo") or None,
            "terrain": get("type_route") or None,
            "region": (r.get("region") or {}).get("name"), "district": r.get("district"), "city": r.get("city"),
        })
    return pd.DataFrame(rows).drop_duplicates("route_id")


def parse_reports(items=None) -> pd.DataFrame:
    """Reports from the downloaded pages, or from `items` (raw report dicts) when given.

    Pages overlap when new reports arrive during a crawl, so reports are de-duplicated by ID.
    The author's user ID is replaced by a short hash: enough to count people, not to identify them.
    """
    rows = []
    for c in pages("reports") if items is None else items:
        meta = c.get("meta") or {}

        def get(key: str) -> str | None:
            return ((meta.get(key) or {}).get("value") or "").strip() or None

        body = text(c.get("content"))
        rows.append({
            "report_id": int(c["ID"]), "route_id": int(c["comment_post_ID"]),
            "date": pd.Timestamp(c["comment_date"][:10]), "url": c.get("permalink"),
            "author": hashlib.sha1(str(c.get("user_id")).encode()).hexdigest()[:12],
            "rating": number(c.get("rating")),  # 1-5 stars, 0 = not given
            "snow_top": get("snow_top"), "snow_low": get("snow_low"), "snow_line": number(get("snow_alt")),
            "observations": get("obs"), "access": get("access"), "equipment": get("skimo_equip"),
            "title": text(c.get("comment_perso")), "text": body, "text_words": len(body.split()),
            "n_photos": len(c.get("media") or []),
        })
    df = pd.DataFrame(rows).drop_duplicates("report_id")
    df.loc[df.rating <= 0, "rating"] = np.nan
    return df


def zone_shapes() -> tuple[list, list[str]]:
    """Polygons and IDs of the bulletin zones listed in zones.csv."""
    zones = pd.read_csv(PROCESSED / "zones.csv")
    keep = set(zones.zone_id)
    geoms, ids = [], []
    for f in json.loads((RAW / "massifs_fr.geojson").read_text(encoding="utf-8"))["features"]:
        zid = f"FR-{int(f['properties']['code']):02d}"
        if zid in keep:
            geoms.append(shape(f["geometry"]))
            ids.append(zid)
    for reg in ("IT-21", "IT-23"):
        for f in json.loads((RAW / f"regions_{reg}.geojson").read_text(encoding="utf-8"))["features"]:
            if f["properties"]["id"] in keep:
                geoms.append(shape(f["geometry"]))
                ids.append(f["properties"]["id"])
    return geoms, ids


def assign_zones(routes: pd.DataFrame) -> pd.Series:
    """Zone containing each route's starting point, or None (outside our zones or no coordinates)."""
    geoms, ids = zone_shapes()
    tree = STRtree(geoms)
    out = []
    for lat, lon in zip(routes.lat, routes.lon):
        if np.isnan(lat) or np.isnan(lon):
            out.append(None)
            continue
        p = Point(lon, lat)
        # the tree only compares bounding boxes: confirm with the exact polygon
        hits = [ids[i] for i in tree.query(p) if geoms[i].contains(p)]
        out.append(hits[0] if hits else None)
    return pd.Series(out, index=routes.index)


def main() -> None:
    routes = parse_routes()
    routes["zone_id"] = assign_zones(routes)
    routes.to_parquet(PROCESSED / "gulliver_routes.parquet", index=False)

    reports = parse_reports()
    reports = reports.merge(routes.drop(columns=["url", "title"]), on="route_id", how="left")
    reports["season"] = reports.date.map(season_of)
    reports["country"] = reports.zone_id.str[:2]
    reports.to_parquet(PROCESSED / "gulliver_reports.parquet", index=False)

    print(f"routes: {len(routes)}, with coordinates {routes.lat.notna().sum()}, "
          f"in our zones {routes.zone_id.notna().sum()} "
          f"(IT {routes.zone_id.str.startswith('IT').sum()}, FR {routes.zone_id.str.startswith('FR').sum()})")
    print(f"reports: {len(reports)}, from {reports.date.min().date()} to {reports.date.max().date()}, "
          f"route found {reports.lat.notna().mean():.0%}")
    winter = reports[reports.date.dt.month.isin([11, 12, 1, 2, 3, 4, 5])]
    print(winter.groupby(["season", winter.country.fillna("other")]).size().unstack(fill_value=0))
    ours = reports[reports.country == "IT"]
    print("Italian zones, share of reports with each field filled:")
    print(ours[["rating", "snow_top", "snow_low", "snow_line", "observations"]].notna().mean().round(2).to_string())
    print(ours.snow_top.value_counts().head(12).to_string())


if __name__ == "__main__":
    sys.exit(main())
