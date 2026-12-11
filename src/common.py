"""Paths, HTTP helpers and the winter-season convention shared by every script."""
from __future__ import annotations

import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
PROCESSED = ROOT / "data" / "processed"
RESULTS = ROOT / "results"
MODELS = ROOT / "models"  # fitted models read by the web app; small enough to keep in the repository
WEB = ROOT / "web"

USER_AGENT = "avalanche-danger-student-project/0.1 (university coursework)"

# Months whose bulletins are downloaded (November to May).
WINTER_MONTHS = (11, 12, 1, 2, 3, 4, 5)


def session() -> requests.Session:
    """HTTP session that identifies the project to the servers we download from."""
    s = requests.Session()
    s.headers["User-Agent"] = USER_AGENT
    return s


def get(s: requests.Session, url: str, *, retries: int = 5, timeout: int = 60, **kw) -> requests.Response:
    """GET with exponential backoff on network errors, 429 and 5xx."""
    delay = 2.0
    for attempt in range(retries):
        try:
            r = s.get(url, timeout=timeout, **kw)
            if r.status_code == 429 or r.status_code >= 500:
                raise requests.HTTPError(f"{r.status_code} for {url}")
            return r
        except (requests.ConnectionError, requests.Timeout, requests.HTTPError):
            if attempt == retries - 1:
                raise
            time.sleep(delay)
            delay *= 2
    raise RuntimeError("unreachable")


def season_of(date) -> str:
    """Winter season label: 2024-12-10 and 2025-03-01 both give '2024/25'.

    The season starts in August, so an early autumn bulletin is never attached to the previous winter.
    """
    y = date.year if date.month >= 8 else date.year - 1
    return f"{y}/{str(y + 1)[2:]}"
