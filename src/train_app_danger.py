"""Danger models used live by the web app, for days without an official bulletin yet.

  horizon h = 1, 2, 3  the model of the third experiment (train_horizon.py: KNOWN + WEATHER inputs,
                       same make_model), here trained on every available winter, France and Italy.
                       Its test scores are those of train_horizon.py.
                       Input: levels known up to the last bulletin X, weather up to X + h
                       (observed, then the bias-corrected forecast). Target: level of X + h.
  nowcast              weather-only model (as in the first experiment) for zones that have published
                       no bulletin recently, e.g. Piemonte at the start of the season. Much weaker
                       (accuracy about 0.6 in Italy): the app labels it as a rough estimate.

Inputs : data/processed/bulletins.parquet, weather.parquet, zones.csv
Output : models/danger_live.joblib
"""
from __future__ import annotations

import sys

import joblib
import pandas as pd

from build_dataset import weather_features
from common import MODELS, PROCESSED
from train_horizon import DAY, HORIZONS, KNOWN, WEATHER, known_levels, make_model


def main() -> None:
    MODELS.mkdir(exist_ok=True)
    b = pd.read_parquet(PROCESSED / "bulletins.parquet")
    feat = weather_features(pd.read_parquet(PROCESSED / "weather.parquet"))[["zone_id", "date"] + WEATHER]
    known = known_levels(b)
    target = b[["zone_id", "date", "danger"]].merge(feat, on=["zone_id", "date"], how="inner")

    out = {"known": KNOWN, "weather": WEATHER, "horizon": {}, "trained_until": str(b.date.max().date()),
           "n_rows": {}}
    for h in HORIZONS:
        t = target.assign(X=target.date - h * DAY).merge(known, on=["zone_id", "X"], how="inner")
        t = t[t.lvl_0.notna()]
        out["horizon"][h] = make_model().fit(t[KNOWN + WEATHER], t.danger)
        out["n_rows"][f"horizon_{h}"] = len(t)
        print(f"horizon {h}: {len(t)} zone-days", flush=True)
    out["nowcast"] = make_model().fit(target[WEATHER], target.danger)
    out["n_rows"]["nowcast"] = len(target)
    print(f"nowcast (weather only): {len(target)} zone-days")
    joblib.dump(out, MODELS / "danger_live.joblib", compress=3)
    print(f"saved {MODELS / 'danger_live.joblib'}")


if __name__ == "__main__":
    sys.exit(main())
