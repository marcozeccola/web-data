"""Third experiment: predict the danger level 1, 2 and 3 days beyond the last published bulletin.

Why: the official bulletin already gives the level for tomorrow, so predicting it is of little
practical use. Nobody publishes a level for the days after; that is where a model can add something.

Timeline. Bulletin zones issue, in the afternoon of day D, the bulletin valid for D+1 (call it X).
At that moment we know: the levels up to X, the forecaster's tendency for X+1, the observed weather
up to D, and the weather forecast for the following days. We predict the level of X+h, h = 1, 2, 3,
that is 2, 3 and 4 days after the day the prediction is made.
  h = 1  the bulletin gives a tendency (down / same / up) for this day, but no level
  h = 2, 3  no official information at all

Weather scenarios for the days after D:
  no forecast       the model only sees the weather up to D (trained the same way)
  real forecast     the forecast Open-Meteo issued on D (download_forecasts.py), fed to a model
                    trained on observed weather: what would have happened in real use. Forecast
                    and archive weather differ systematically (forecasts about 2 C warmer at
                    2000 m, weaker gusts), so the forecasts are corrected per zone and lead time
                    with offsets and ratios measured on winter 2024/25 and applied to 2025/26.
                    The uncorrected version is also evaluated.
  perfect forecast  the observed weather up to the target day: upper bound
Baselines: the last published level (persistence) and the last level moved by the announced tendency.

Training: French winters up to 2024/25 + Italian winter 2024/25. Test: Italian winter 2025/26.
Same fixed hyper-parameters as train_danger.py, no tuning.

Outputs in results/: horizon_metrics.csv, horizon_predictions.parquet, horizon_forecast_check.csv,
             horizon_bias_correction.csv
"""
from __future__ import annotations

import json
import sys

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import accuracy_score, f1_score

from build_dataset import neighbour_mean, weather_features
from common import PROCESSED, RAW, RESULTS, season_of

TEST_SEASON = "2025/26"
TEST_YEAR = 2025
HORIZONS = (1, 2, 3)
DAY = pd.Timedelta(days=1)
# Inputs known when the bulletin for X is out (see known_levels).
KNOWN = ["lvl_0", "lvl_1", "lvl_2", "lvl_mean", "lvl_trend", "tend_0", "neigh_0", "neigh_diff"]
# Daily weather columns as downloaded, before weather_features.
RAW_WEATHER = ["t_max", "t_min", "t_mean", "precip", "rain", "snowfall_model", "wind_max", "gust_max",
               "wind_dir", "radiation"]
# Same weather inputs as the first experiment (train_danger.py).
WEATHER = ["t_max", "t_min", "t_mean", "precip", "rain", "snowfall_model", "wind_max", "gust_max", "radiation",
           "snow", "rain_alt", "pdd", "freeze_thaw", "wind_dir_sin", "wind_dir_cos", "snow_3d", "rain_3d",
           "t_mean_3d", "pdd_3d", "snow_7d", "rain_7d", "t_mean_7d", "pdd_7d", "wind_max_3d", "gust_max_3d",
           "radiation_3d", "snow_season", "t_change_3d", "snow_lag1", "t_mean_lag1", "wind_max_lag1",
           "rain_alt_lag1", "days_since_snow", "day_of_season"]


def make_model() -> HistGradientBoostingClassifier:
    """Same fixed, untuned settings as train_danger.make_model."""
    return HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=31,
                                          l2_regularization=1.0, random_state=0)


# ---------------------------------------------------------------- information known on day D

def known_levels(b: pd.DataFrame) -> pd.DataFrame:
    """For every zone and day X: levels of X, X-1, X-2, tendency announced in X, neighbours' level in X."""
    idx = b.set_index(["zone_id", "date"])
    out = b[["zone_id", "date", "country"]].rename(columns={"date": "X"}).copy()
    for k in (0, 1, 2):
        key = pd.MultiIndex.from_arrays([b.zone_id, b.date - k * DAY])
        out[f"lvl_{k}"] = idx["danger"].reindex(key).to_numpy()
    out["lvl_mean"] = out[["lvl_0", "lvl_1", "lvl_2"]].mean(axis=1)
    out["lvl_trend"] = out.lvl_0 - out.lvl_2
    out["tend_0"] = b["tendency"].to_numpy()

    wide = b.pivot(index="date", columns="zone_id", values="danger")
    neigh = neighbour_mean(wide).rename("neigh_0").reset_index().rename(columns={"date": "X"})
    out = out.merge(neigh, on=["zone_id", "X"], how="left")
    out["neigh_diff"] = out.neigh_0 - out.lvl_0
    return out


# ---------------------------------------------------------------- archived weather forecasts

# Temperatures are corrected with an additive offset, amounts (non-negative) with a ratio.
TEMPERATURES = ["t_max", "t_min", "t_mean"]
AMOUNTS = ["precip", "rain", "snowfall_model", "wind_max", "gust_max", "radiation"]


def hourly_to_daily(h: pd.DataFrame) -> pd.DataFrame:
    """Hourly Open-Meteo forecast (columns named as in the API, plus `time`) -> daily values named and
    aggregated like the archive's daily variables. Only complete days (24 hours) are kept.

    The dominant wind direction is the direction of the mean wind vector: a plain mean of angles
    would turn 350 and 10 degrees into 180.
    """
    h = h.copy()
    h["date"] = pd.to_datetime(h.time.str[:10])
    rad = np.deg2rad(h.wind_direction_10m)
    h["u"], h["v"] = h.wind_speed_10m * np.sin(rad), h.wind_speed_10m * np.cos(rad)
    g = h.groupby("date")
    d = pd.DataFrame({
        "t_max": g.temperature_2m.max(), "t_min": g.temperature_2m.min(), "t_mean": g.temperature_2m.mean(),
        "precip": g.precipitation.sum(), "rain": g.rain.sum(), "snowfall_model": g.snowfall.sum(),
        "wind_max": g.wind_speed_10m.max(), "gust_max": g.wind_gusts_10m.max(),
        "wind_dir": (np.rad2deg(np.arctan2(g.u.mean(), g.v.mean())) % 360),
        "radiation": g.shortwave_radiation.sum() * 3600 / 1e6,  # W/m2 hourly -> MJ/m2 per day
    })
    complete = g.temperature_2m.count().eq(24) & g.precipitation.count().eq(24)
    return d[complete].reset_index()


def load_forecasts() -> pd.DataFrame:
    """Daily weather forecast issued `lead` days before, aggregated like the archive's daily values.

    One row per zone, day and lead; `year` is the first year of the winter.
    """
    out = []
    for path in sorted((RAW / "forecast").glob("*_lead*.json")):
        rest, lead = path.stem.rsplit("_lead", 1)
        zone, year = rest.rsplit("_", 1)
        lead = int(lead)
        h = json.loads(path.read_text(encoding="utf-8"))["hourly"]
        h = pd.DataFrame({k.replace(f"_previous_day{lead}", ""): v for k, v in h.items()})
        out.append(hourly_to_daily(h).assign(zone_id=zone, year=int(year), lead=lead))
    return pd.concat(out, ignore_index=True) if out else pd.DataFrame()


def bias_correction(obs: pd.DataFrame, fc: pd.DataFrame) -> pd.DataFrame:
    """Systematic difference between forecast and archive weather, per zone and lead time.

    Temperatures get an offset (difference of the means), amounts a ratio of the means, clipped to
    0.5-2 so that a zone with almost no forecast precipitation cannot get an extreme factor.
    Measured on a winter that is not the test winter, so the test winter stays unseen.
    """
    m = fc.merge(obs, on=["zone_id", "date"], suffixes=("_fc", "_obs"))
    g = m.groupby(["zone_id", "lead"])
    corr = pd.DataFrame({f"{v}_offset": g[f"{v}_obs"].mean() - g[f"{v}_fc"].mean() for v in TEMPERATURES})
    for v in AMOUNTS:
        corr[f"{v}_ratio"] = (g[f"{v}_obs"].mean() / g[f"{v}_fc"].mean().replace(0, np.nan)).clip(0.5, 2).fillna(1)
    return corr.reset_index()


def apply_correction(fc: pd.DataFrame, corr: pd.DataFrame) -> pd.DataFrame:
    """Apply bias_correction's offsets and ratios; zones or leads without a correction are unchanged."""
    f = fc.merge(corr, on=["zone_id", "lead"], how="left")
    for v in TEMPERATURES:
        f[v] = f[v] + f[f"{v}_offset"].fillna(0)
    for v in AMOUNTS:
        f[v] = f[v] * f[f"{v}_ratio"].fillna(1)
    return f[fc.columns]


def forecast_features(obs: pd.DataFrame, feat_obs: pd.DataFrame, fc: pd.DataFrame,
                      days: pd.DatetimeIndex) -> pd.DataFrame:
    """Weather features of days D+1 .. D+4 as they would have been computed on each day D:
    observed weather up to D, then the forecast issued on D (lead 1 for D+1, ..., lead 4 for D+4).

    Each (zone, D) pair is a separate series, labelled "zone@D" so that weather_features computes its
    rolling windows without mixing different issue days. Rolling windows reach back at most 30 days,
    so only the last 35 observed days are kept; the two season-long features (snow_season,
    days_since_snow) are then continued from their observed values on day D.
    """
    leads = sorted(fc.lead.unique())
    fc = fc.assign(D=fc.date - fc.lead * DAY)
    fc = fc[fc.D.isin(days)]
    # keep only issue days for which every lead is available
    full = fc.groupby(["zone_id", "D"]).lead.transform("nunique") == len(leads)
    fc = fc[full]
    issued = fc[["zone_id", "D"]].drop_duplicates()

    hist = issued.merge(obs, on="zone_id")
    hist = hist[(hist.date <= hist.D) & (hist.date > hist.D - 35 * DAY)]
    s = pd.concat([hist, fc], ignore_index=True)[["zone_id", "D", "date"] + RAW_WEATHER]
    s["zone_id"] = s.zone_id + "@" + s.D.dt.strftime("%Y-%m-%d")
    f = weather_features(s.drop(columns="D").sort_values(["zone_id", "date"]))
    f["D"] = pd.to_datetime(f.zone_id.str.split("@").str[1])
    f["zone_id"] = f.zone_id.str.split("@").str[0]
    f = f[f.date > f.D].sort_values(["zone_id", "D", "date"])

    at_d = feat_obs[["zone_id", "date", "snow_season", "days_since_snow"]].rename(
        columns={"date": "D", "snow_season": "season_D", "days_since_snow": "since_D"})
    f = f.drop(columns=["snow_season", "days_since_snow"]).merge(at_d, on=["zone_id", "D"], how="left")
    g = f.groupby(["zone_id", "D"])
    f["snow_season"] = f.season_D + g.snow.cumsum()
    ahead = (f.date - f.D).dt.days
    last_snow = ahead.where(f.snow >= 5).groupby([f.zone_id, f.D]).ffill()
    f["days_since_snow"] = np.where(last_snow.notna(), ahead - last_snow, f.since_D + ahead)
    return f.drop(columns=["season_D", "since_D"])


def forecast_check(obs: pd.DataFrame, fc: pd.DataFrame, label: str) -> pd.DataFrame:
    """How close the forecasts are to the observed weather, by lead time."""
    rows = []
    m = fc.merge(obs, on=["zone_id", "date"], suffixes=("_fc", "_obs"))
    for lead, part in m.groupby("lead"):
        for v in ("t_mean", "precip", "snowfall_model", "gust_max", "radiation"):
            a, b = part[f"{v}_fc"], part[f"{v}_obs"]
            rows.append({"forecast": label, "lead_days": lead, "variable": v, "n": len(part),
                         "mean_forecast": a.mean(), "mean_observed": b.mean(),
                         "mae": (a - b).abs().mean(), "correlation": a.corr(b)})
    return pd.DataFrame(rows)


# ---------------------------------------------------------------- evaluation

def evaluate(y: np.ndarray, pred: np.ndarray, last: np.ndarray) -> dict:
    """Metrics of predicted levels against the true ones; `last` is the last published level."""
    changed, up = y != last, y > last
    called_up = pred > last
    return {
        "n": len(y),
        "accuracy": accuracy_score(y, pred),
        "macro_f1": f1_score(y, pred, labels=sorted(set(y)), average="macro", zero_division=0),
        "mae": float(np.mean(np.abs(y - pred))),
        "n_change": int(changed.sum()),
        "acc_change_days": accuracy_score(y[changed], pred[changed]) if changed.any() else np.nan,
        # rises are what matters for safety: how many are caught, and how many announced rises happen
        "n_up": int(up.sum()),
        "rise_recall": float(np.mean(called_up[up])) if up.any() else np.nan,
        "rise_precision": float(np.mean(up[called_up])) if called_up.any() else np.nan,
    }


def bootstrap_gain(preds: pd.DataFrame, n_boot: int = 2000) -> pd.DataFrame:
    """Gain of the realistic model over the last published level, with 95% intervals.

    Whole days are resampled, because zones on the same day are strongly correlated: resampling
    zone-days would give intervals that are far too narrow.
    """
    rng = np.random.default_rng(0)
    rows = []
    for h, g in preds[preds.method == "real forecast"].groupby("horizon"):
        g = g.assign(acc=(g.pred == g.danger).astype(int) - (g.lvl_0 == g.danger).astype(int),
                     abs_err=(g.lvl_0 - g.danger).abs() - (g.pred - g.danger).abs(), n=1)
        d = g.groupby("date")[["acc", "abs_err", "n"]].sum().to_numpy()
        boot = np.array([d[rng.integers(0, len(d), len(d))].sum(axis=0) for _ in range(n_boot)])
        for j, name in enumerate(["accuracy gain", "mae reduction"]):
            vals = boot[:, j] / boot[:, 2]
            rows.append({"horizon": h, "metric": name, "value": d[:, j].sum() / d[:, 2].sum(),
                         "ci_low": np.percentile(vals, 2.5), "ci_high": np.percentile(vals, 97.5),
                         "days": len(d)})
    return pd.DataFrame(rows)


def main() -> None:
    b = pd.read_parquet(PROCESSED / "bulletins.parquet")
    obs = pd.read_parquet(PROCESSED / "weather.parquet")
    feat_obs = weather_features(obs)[["zone_id", "date"] + WEATHER]
    known = known_levels(b)
    target = b[["zone_id", "date", "danger"]].copy()
    target["season"] = target.date.map(season_of)

    fc = load_forecasts()
    has_fc = not fc.empty and (fc.year == TEST_YEAR).any()
    if has_fc:
        fc_test = fc[fc.year == TEST_YEAR].drop(columns="year")
        versions = {"real forecast, uncorrected": fc_test}
        checks = [forecast_check(obs, fc_test, "uncorrected")]
        if (fc.year == TEST_YEAR - 1).any():
            corr = bias_correction(obs, fc[fc.year == TEST_YEAR - 1])
            corr.to_csv(RESULTS / "horizon_bias_correction.csv", index=False)
            versions["real forecast"] = apply_correction(fc_test, corr)
            checks.append(forecast_check(obs, versions["real forecast"], "corrected on 2024/25"))
        check = pd.concat(checks)
        check.to_csv(RESULTS / "horizon_forecast_check.csv", index=False)
        with pd.option_context("display.width", 200, "display.float_format", "{:.2f}".format):
            print(check.to_string(index=False))
        # A target day t at horizon h is predicted on D = t - h - 1: build the forecast features of
        # every such D.
        it_test_days = target[(target.season == TEST_SEASON) & target.zone_id.str.startswith("IT")]
        targets = pd.DatetimeIndex(sorted(it_test_days.date.unique()))
        days = targets - 2 * DAY
        for h in HORIZONS[1:]:
            days = days.union(targets - (h + 1) * DAY)
        print("building features from archived forecasts ...", flush=True)
        feat_fc = {name: forecast_features(obs, feat_obs, f, days)[["zone_id", "D", "date"] + WEATHER]
                   for name, f in versions.items()}
    else:
        print("no archived forecasts found: run download_forecasts.py for the 'real forecast' scenario")

    def split(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
        train = df[df.season < TEST_SEASON]
        test = df[(df.season == TEST_SEASON) & (df.country == "IT") & df.lvl_0.notna()]
        return train, test

    cols = KNOWN + WEATHER
    rows, preds = [], []
    for h in HORIZONS:
        t = target.copy()
        t["X"] = t.date - h * DAY
        t["D"] = t.X - DAY
        t = t.merge(known, on=["zone_id", "X"], how="inner")
        # perfect forecast: weather features of the target day; no forecast: of day D
        perfect = t.merge(feat_obs, on=["zone_id", "date"], how="inner")
        none = t.merge(feat_obs.rename(columns={"date": "D"}), on=["zone_id", "D"], how="inner")
        tr_p, te_p = split(perfect)
        tr_n, te_n = split(none)
        m_p = make_model().fit(tr_p[cols], tr_p.danger)
        m_n = make_model().fit(tr_n[cols], tr_n.danger)

        # The real-forecast scenarios reuse the perfect-forecast model: in real use the model is
        # trained on observed weather and then fed forecasts.
        scen = {"perfect forecast": te_p.assign(pred=m_p.predict(te_p[cols])),
                "no forecast": te_n.assign(pred=m_n.predict(te_n[cols]))}
        if has_fc:
            base_t = t[(t.season == TEST_SEASON) & (t.country == "IT") & t.lvl_0.notna()]
            for name, ff in feat_fc.items():
                te_f = base_t.merge(ff, on=["zone_id", "D", "date"], how="inner")
                scen[name] = te_f.assign(pred=m_p.predict(te_f[cols]))

        # Compare every method on the same zone-days: the scenarios do not cover exactly the same days.
        shared = None
        for s in scen.values():
            k = set(zip(s.zone_id, s.date))
            shared = k if shared is None else shared & k
        base = None
        for name, s in scen.items():
            s = s[[k in shared for k in zip(s.zone_id, s.date)]].sort_values(["zone_id", "date"])
            base = s  # all scenarios now hold the same rows: any one serves for the baselines
            y, last = s.danger.to_numpy(), s.lvl_0.to_numpy()
            rows.append({"horizon": h, "method": f"model, {name}", **evaluate(y, s.pred.to_numpy(), last)})
            preds.append(s[["zone_id", "date", "danger", "lvl_0", "pred"]].assign(horizon=h, method=name))
        y, last = base.danger.to_numpy(), base.lvl_0.to_numpy()
        rows.append({"horizon": h, "method": "last published level", **evaluate(y, last, last)})
        tend = np.clip(last + base.tend_0.fillna(0).to_numpy(), 1, 5)
        rows.append({"horizon": h, "method": "last level + announced tendency", **evaluate(y, tend, last)})
        print(f"horizon {h}: train {len(tr_p)} rows, test {len(base)} Italian zone-days", flush=True)

    metrics = pd.DataFrame(rows)
    metrics.to_csv(RESULTS / "horizon_metrics.csv", index=False)
    preds = pd.concat(preds)
    preds.to_parquet(RESULTS / "horizon_predictions.parquet", index=False)
    with pd.option_context("display.width", 220, "display.float_format", "{:.3f}".format):
        print(metrics.to_string(index=False))
        if has_fc:
            boot = bootstrap_gain(preds)
            boot.to_csv(RESULTS / "horizon_bootstrap.csv", index=False)
            print("realistic model vs last published level (95% bootstrap over days):")
            print(boot.to_string(index=False))


if __name__ == "__main__":
    sys.exit(main())
