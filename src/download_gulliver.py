"""Download ski touring trip reports and routes from Gulliver (gulliver.it), with the site's permission.

Gulliver allowed us to download its reports on condition that we do not overload the site, so:
  - one request at a time, PAUSE seconds between requests, longer waits on errors;
  - we use the site's own JSON endpoints (the ones its mobile app uses), which are much lighter
    than the web pages: about 30 items and 150-250 kB per request;
  - pages already downloaded are never requested again, so the script can be stopped and re-run.

Endpoints (newest first, 30 items per page):
  /wp-json/gulliver/mobile/commentglobal?activity=sci-alpinismo&page=N   trip reports
  /wp-json/gulliver/mobile/routeglobal?activity=sci-alpinismo&page=N     routes, with coordinates

Reports are fetched back to START (the first Italian winter with open bulletins), or to the date
given as argument (e.g. `python download_gulliver.py 2010-10-01`: older winters are only used by the
snow model, which needs no bulletins); routes are fetched completely, since an old route can have
recent reports.

Output: data/raw/gulliver/reports/page_NNNN.json, data/raw/gulliver/routes/page_NNNN.json
New reports push older ones to later pages while the script runs, so pages can overlap: reports
are de-duplicated by ID when parsed (build_gulliver.py). Report texts are not republished.
"""
from __future__ import annotations

import json
import sys
import time

from common import RAW, session

BASE = "https://www.gulliver.it/wp-json/gulliver/mobile/"
ACTIVITY = "sci-alpinismo"
START = "2024-10-01"
PAUSE = 5.0  # seconds between requests
OUT = RAW / "gulliver"


def fetch(s, endpoint: str, page: int) -> dict:
    """One page of an endpoint, as a dict keyed by item ID. Waits and retries on 429, 5xx, network errors."""
    url = f"{BASE}{endpoint}"
    wait = 60
    while True:
        try:
            r = s.get(url, params={"activity": ACTIVITY, "page": page}, timeout=120)
        except Exception as e:
            print(f"  network error ({e.__class__.__name__}), retry in {wait}s", flush=True)
        else:
            if r.status_code == 200:
                data = r.json()
                # PHP serialises an empty page as [] instead of {}
                return data if isinstance(data, dict) else {}
            if r.status_code not in (429, 500, 502, 503, 504):
                r.raise_for_status()
            print(f"  HTTP {r.status_code}, waiting {wait}s", flush=True)
        time.sleep(wait)
        wait = min(wait * 2, 1800)


def crawl(s, endpoint: str, folder: str, stop) -> None:
    """Walk pages 1, 2, ... until `stop(items)` is true. Pages on disk are read, not requested."""
    out = OUT / folder
    out.mkdir(parents=True, exist_ok=True)
    page, n_requests = 1, 0
    while True:
        path = out / f"page_{page:04d}.json"
        if path.exists():
            items = json.loads(path.read_text(encoding="utf-8"))
        else:
            items = fetch(s, endpoint, page)
            path.write_text(json.dumps(items, ensure_ascii=False), encoding="utf-8")
            n_requests += 1
            if n_requests % 20 == 0:
                last = list(items.values())[-1] if items else {}
                print(f"  {folder}: page {page} {last.get('comment_date', '')[:10]}", flush=True)
            time.sleep(PAUSE)
        if stop(list(items.values())):
            print(f"{folder}: stopped at page {page} ({n_requests} new requests)", flush=True)
            return
        page += 1


def main(start: str = START) -> None:
    s = session()
    # Reports are listed newest first: stop at the first page that reaches back before `start`.
    crawl(s, "commentglobal", "reports",
          lambda items: not items or min(i["comment_date"] for i in items)[:10] < start)
    # Routes: all of them, since an old route can have recent reports.
    crawl(s, "routeglobal", "routes", lambda items: not items)
    print("done")


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:2]))
