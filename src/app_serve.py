"""Serve the web app (web/) locally, refreshing the data first when it is missing or old.

Usage: python src/app_serve.py [--port 8000] [--no-update | --force-update] [--max-age-hours 3]

The update (app_update.py) runs before the server starts when web/data/meta.json is missing or older
than --max-age-hours. Standard library only.
"""
from __future__ import annotations

import argparse
import functools
import http.server
import os
import subprocess
import sys
import time

from common import WEB


class Server(http.server.ThreadingHTTPServer):
    # On Windows SO_REUSEADDR lets a second server bind a port that is already in use, so a stale
    # server would silently keep answering. Leave it off there, so binding fails with a clear error.
    allow_reuse_address = os.name != "nt"


class Handler(http.server.SimpleHTTPRequestHandler):
    # Without this header browsers guess how long to keep each file, and after an edit they can mix
    # a new index.html with old scripts. "no-cache" makes them ask the server every time.
    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--max-age-hours", type=float, default=3.0)
    group = ap.add_mutually_exclusive_group()
    group.add_argument("--no-update", action="store_true", help="never run the update")
    group.add_argument("--force-update", action="store_true", help="always run the update first")
    args = ap.parse_args()

    meta = WEB / "data" / "meta.json"
    age = (time.time() - meta.stat().st_mtime) / 3600 if meta.exists() else None
    if args.force_update or (not args.no_update and (age is None or age > args.max_age_hours)):
        why = "forced" if args.force_update else ("no data yet" if age is None else f"data {age:.1f} h old")
        print(f"running app_update.py ({why}) ...", flush=True)
        done = subprocess.run([sys.executable, str(WEB.parent / "src" / "app_update.py")])
        if done.returncode != 0 and not meta.exists():
            sys.exit("update failed and there is no data to serve")
        if done.returncode != 0:
            print("update failed: serving the previous data", flush=True)
    WEB.mkdir(exist_ok=True)
    handler = functools.partial(Handler, directory=str(WEB))
    try:
        httpd = Server(("127.0.0.1", args.port), handler)
    except OSError as e:
        sys.exit(f"cannot listen on port {args.port} ({e}); choose another with --port")
    with httpd:
        print(f"serving {WEB} at http://127.0.0.1:{args.port}/  (Ctrl+C to stop)", flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    sys.exit(main())
