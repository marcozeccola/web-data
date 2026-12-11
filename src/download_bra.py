"""Download the French avalanche bulletins (BRA, Météo-France) for the Alpine massifs.

Source: https://files.data.gouv.fr/meteofrance/data/BULLETIN/BRA/  (Licence Ouverte 2.0)
Layout: <year>/<month>/<day>/xml/<Massif name>_<timestamp>.xml

Files are saved under data/raw/bra/<year>/<month>/<day>/, without the embedded chart images.
The archive also holds the Pyrenees and Corsica: only the 23 Alpine massifs are downloaded.
The script can be re-run: existing files are skipped.
"""
from __future__ import annotations

import json
import re
import sys
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import unquote

from common import RAW, WINTER_MONTHS, get, session

HOST = "https://files.data.gouv.fr"
BASE = f"{HOST}/meteofrance/data/BULLETIN/BRA"
MASSIFS_URL = (
    "https://static.data.gouv.fr/resources/archive-des-bulletins-avalanches/"
    "20260805-132200/donnees-expertisees-metadata-massifs-20240215.geojson"
)
OUT = RAW / "bra"
HREF = re.compile(r'href="([^"?]+)"')
# Older bulletins embed their charts as base64 images (about 200 KB per file); they carry no data we
# use, so they are stripped before saving.
IMAGES = re.compile(rb"<Content>[^<]*</Content>")


def norm(name: str) -> str:
    """Massif name as a comparable key: 'Haut-Var Haut-Verdon' -> 'HAUTVARHAUTVERDON'.

    The archive's file names changed style over the years (accents, hyphens, upper case).
    """
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return re.sub(r"[^A-Z]", "", s.upper())


def listing(s, url: str) -> list[str]:
    """Links in a directory index page, without the parent link; empty if the folder does not exist."""
    r = get(s, url)
    if r.status_code == 404:
        return []
    return [h for h in HREF.findall(r.text) if not h.startswith("..")]


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    s = session()

    massif_file = RAW / "massifs_fr.geojson"
    if not massif_file.exists():
        massif_file.write_bytes(get(s, MASSIFS_URL).content)
    feats = json.loads(massif_file.read_text(encoding="utf-8"))["features"]
    alpine = {norm(f["properties"]["title"]) for f in feats if f["properties"]["code"] <= 23}  # 1-23: Alps
    alpine.add("EMBRUNAISPARPAILLON")  # the boundary file spells it "Embrunnais", the bulletins "Embrunais"

    # 1. list every day folder of the winter months
    days: list[str] = []
    for year_url in listing(s, f"{BASE}/"):
        for month_url in listing(s, HOST + year_url):
            if int(month_url.rstrip("/").split("/")[-1]) in WINTER_MONTHS:
                days += listing(s, HOST + month_url)
    print(f"{len(days)} day folders", flush=True)

    # 2. list the xml files of each day, keep the Alpine massifs
    def day_files(day_url: str) -> tuple[list[str], set[str]]:
        files, skipped = [], set()
        for f in listing(s, f"{HOST}{day_url}xml/"):
            if not f.endswith(".xml"):
                continue
            name = unquote(f.rsplit("/", 1)[-1]).rsplit("_", 1)[0]
            if norm(name) in alpine:
                files.append(f)
            else:
                skipped.add(name)
        return files, skipped

    todo: list[str] = []
    skipped_names: set[str] = set()
    with ThreadPoolExecutor(6) as ex:
        for files, skipped in ex.map(day_files, days):
            todo += files
            skipped_names |= skipped
    print(f"{len(todo)} Alpine bulletin files", flush=True)
    # written out so that a massif missed by a new spelling can be spotted by eye
    (OUT / "_skipped_massif_names.txt").write_text("\n".join(sorted(skipped_names)), encoding="utf-8")

    # 3. download
    def fetch(path: str) -> int:
        parts = unquote(path).split("/")  # .../BRA/2024/02/10/xml/Name_ts.xml
        dest = OUT / parts[-5] / parts[-4] / parts[-3] / parts[-1]
        if dest.exists() and dest.stat().st_size > 0:
            return 0
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(IMAGES.sub(b"<Content/>", get(s, HOST + path).content))
        return 1

    done = 0
    with ThreadPoolExecutor(6) as ex:
        for i, n in enumerate(ex.map(fetch, todo), 1):
            done += n
            if i % 2000 == 0:
                print(f"{i}/{len(todo)}", flush=True)
    print(f"downloaded {done} new files, {len(todo) - done} already present")


if __name__ == "__main__":
    sys.exit(main())
