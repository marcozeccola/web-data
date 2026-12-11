"""Ranking backtest: on the test winter 2025/26, are the routes ranked high those where people then
reported good snow?

Replay of the snow component of the app on every day of the test winter, using only what was known
before the day: the snow model trained on 2024/25 only (same method as the app), observed weather up
to the day (as in the other experiments), and trip reports dated strictly before the day for the
observation blending. Evaluated on the routes that were actually reported that day (the only ones
with a known outcome): the reported star rating (mean when a route has several reports that day)
is the relevance. Days with at least MIN_ROUTES reported routes.

Methods compared: snow model, observations only (model where there are none), blend (the app),
popularity (reports on the route and its starting point before the day), random order.
Metrics, averaged over days: Spearman correlation between score and rating, nDCG@3 (gain = rating - 1),
precision@3 (share of the top 3 rated 4 or 5), mean rating of the top-ranked route.
Ties are broken at random (fixed seed); the random baseline is averaged over 50 shuffles.

Output: results/ranking_metrics.csv
"""
from __future__ import annotations

import sys

import joblib
import numpy as np
import pandas as pd
from scipy.stats import spearmanr

import scoring as sc
from build_dataset import IT_REGIONS, weather_features
from common import MODELS, PROCESSED, RESULTS
from train_snow import TEST_SEASON, fit, labelled_rows, predict, split

# K + 1 routes at least: with K routes or fewer, the top K is the whole day and ranks nothing.
MIN_ROUTES, K, N_SHUFFLES = 4, 3, 50


def ndcg(rel_sorted: np.ndarray, rel_all: np.ndarray, k: int) -> float:
    """nDCG@k of relevances in ranked order; NaN when no route of the day has any relevance."""
    disc = 1 / np.log2(np.arange(2, k + 2))
    ideal = np.sort(rel_all)[::-1][:k]
    best = float(np.sum(ideal * disc[:len(ideal)]))
    return float(np.sum(rel_sorted[:k] * disc[:len(rel_sorted[:k])]) / best) if best > 0 else np.nan


def day_metrics(score: np.ndarray, rating: np.ndarray, rng) -> dict:
    """Ranking metrics of one day. A tiny random jitter breaks ties, so that routes with equal scores
    are not ranked in the arbitrary order of the table."""
    jitter = rng.random(len(score)) * 1e-9
    order = np.argsort(-(score + jitter))
    rel = rating - 1
    sp = spearmanr(score, rating).statistic if np.ptp(score) > 0 and np.ptp(rating) > 0 else np.nan
    return {"spearman": sp, f"ndcg@{K}": ndcg(rel[order], rel, K),
            f"precision@{K}": float(np.mean(rating[order][:K] >= 4)), "top1_rating": float(rating[order][0])}


def main() -> None:
    x, routes = labelled_rows()
    # Same scoring method as the app, but the model is refit on the training winters only: the saved
    # model has also seen the test winter.
    saved = MODELS / "snow_model.joblib"
    method = joblib.load(saved)["method"] if saved.exists() else "rating model"
    m = fit(split(x)[0])

    # one target per reported route and day of the test winter
    test = x[(x.season == TEST_SEASON) & x.rating.notna()]
    td = test.groupby(["route_id", "date"], as_index=False).first()
    td["rating"] = test.groupby(["route_id", "date"]).rating.mean().to_numpy()
    td["model"] = predict(m, td, method)["score"]
    td = td.merge(routes[["route_id", "lat", "lon", "exposure"]], on="route_id")
    td["key"] = np.arange(len(td))

    # every report (both winters) as an observation, with the route's position
    rep = pd.read_parquet(PROCESSED / "gulliver_reports.parquet",
                          columns=["report_id", "route_id", "date", "rating", "snow_top", "season"])
    rep = rep.merge(routes[["route_id", "zone_id", "lat", "lon", "alt_top", "exposure"]], on="route_id")
    w = pd.read_parquet(PROCESSED / "weather.parquet")
    cum = sc.cumulative_weather(weather_features(w[w.zone_id.str.startswith(IT_REGIONS)]))
    clusters = routes[["route_id"]].assign(cluster=sc.start_clusters(routes))
    rep = rep.merge(clusters, on="route_id")
    td = td.merge(clusters, on="route_id")

    rows, rng = [], np.random.default_rng(0)
    parts = []
    for t, g in td.groupby("date"):
        if len(g) < MIN_ROUTES:
            continue
        # only reports up to the day before: the reports of day t are the outcome being predicted
        obs = sc.observation_estimate(g, t, t - pd.Timedelta(days=1), rep, cum, m["type_rating"])
        g = g.merge(obs, on="key", how="left")
        g["blend"] = sc.blend(g.model.to_numpy(), g.obs_value.to_numpy(), g.obs_weight.to_numpy())
        g["obs_only"] = g.obs_value.fillna(g.model)
        before = rep[rep.date < t]
        n_route = before.groupby("route_id").size()
        n_cluster = before.groupby("cluster").size()
        g["popularity"] = g.route_id.map(n_route).fillna(0) + 0.5 * g.cluster.map(n_cluster).fillna(0)
        parts.append(g)
        y = g.rating.to_numpy()
        for name in ("model", "obs_only", "blend", "popularity"):
            rows.append({"date": t, "method": name, "n_routes": len(g), **day_metrics(g[name].to_numpy(), y, rng)})
        rand = pd.DataFrame([day_metrics(rng.random(len(g)), y, rng) for _ in range(N_SHUFFLES)]).mean()
        rows.append({"date": t, "method": "random", "n_routes": len(g), **rand.to_dict()})

    per_day = pd.DataFrame(rows)
    res = per_day.groupby("method").agg(days=("date", "nunique"), route_days=("n_routes", "sum"),
                                        spearman=("spearman", "mean"), **{
                                            f"ndcg@{K}": (f"ndcg@{K}", "mean"),
                                            f"precision@{K}": (f"precision@{K}", "mean")},
                                        top1_rating=("top1_rating", "mean"))
    # 95% interval of the per-day mean, resampling whole days
    boot_rng = np.random.default_rng(1)
    for name, g in per_day.groupby("method"):
        for col in ("spearman", f"ndcg@{K}"):
            v = g[col].dropna().to_numpy()
            means = [v[boot_rng.integers(0, len(v), len(v))].mean() for _ in range(2000)]
            res.loc[name, f"{col}_ci_low"], res.loc[name, f"{col}_ci_high"] = np.percentile(means, [2.5, 97.5])
    all_days = pd.concat(parts)
    res["base_rate_rating_ge4"] = float(np.mean(all_days.rating >= 4))
    res["mean_rating"] = float(all_days.rating.mean())
    # calibration of the 1-5 values on the same route-days
    for name in ("model", "obs_only", "blend"):
        res.loc[name, "mae_vs_rating"] = float(np.mean(np.abs(all_days[name] - all_days.rating)))
    res.loc["blend", "share_with_observations"] = float(np.mean(all_days.obs_weight > 0))
    res = res.reset_index()
    order = ["random", "popularity", "model", "obs_only", "blend"]
    res = res.set_index("method").loc[order].reset_index()
    res.insert(1, "snow_method", method)
    res.to_csv(RESULTS / "ranking_metrics.csv", index=False)
    with pd.option_context("display.width", 220, "display.float_format", "{:.3f}".format):
        print(res.to_string(index=False))


if __name__ == "__main__":
    sys.exit(main())
