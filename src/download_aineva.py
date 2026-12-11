"""Download the Italian avalanche bulletins (AINEVA) and the micro-region boundaries.

Bulletins: https://bollettini.aineva.it/albina_files/<date>/<date>_AINEVA_it_CAAMLv6.json
Regions:   https://regions.avalanches.org/micro-regions/<region>_micro-regions.geojson.json

Files are saved unchanged under data/raw/aineva/. Existing files are skipped, so the script can be
re-run to pick up new days.
"""
from __future__ import annotations

import re
import sys
import time

from common import RAW, get, session

BASE = "https://bollettini.aineva.it/albina_files"
REGIONS = ("IT-21", "IT-23")  # Piemonte, Valle d'Aosta
OUT = RAW / "aineva"


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    s = session()

    for reg in REGIONS:
        dest = RAW / f"regions_{reg}.geojson"
        if not dest.exists():
            url = f"https://regions.avalanches.org/micro-regions/{reg}_micro-regions.geojson.json"
            dest.write_bytes(get(s, url).content)

    index = get(s, f"{BASE}/").text
    dates = sorted(set(re.findall(r'href="[^"]*?(\d{4}-\d{2}-\d{2})/"', index)))
    print(f"{len(dates)} days in the archive", flush=True)

    new = missing = 0
    for d in dates:
        dest = OUT / f"{d}.json"
        if dest.exists() and dest.stat().st_size > 0:
            continue
        r = get(s, f"{BASE}/{d}/{d}_AINEVA_it_CAAMLv6.json")
        # The server answers a missing file with HTTP 200 and an HTML page, so the status code alone
        # cannot be trusted: only bodies that look like JSON are kept.
        if r.status_code != 200 or not r.text.lstrip().startswith("{"):
            missing += 1
            continue
        dest.write_bytes(r.content)
        new += 1
        time.sleep(0.2)
    print(f"downloaded {new} new files, {missing} days without an AINEVA file")


if __name__ == "__main__":
    sys.exit(main())
