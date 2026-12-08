"""Snow quality model: expected snow on a route and day, from the weather and the route itself.

Labels come from the Gulliver trip reports in our Italian zones: the star rating (1-5) and the snow
type reported for the upper part of the route (`snow_top`, 10 categories grouped into 5 families).
Inputs are only things known before the day (as in the other experiments, the weather of the day
itself is the observed one, standing in for a good forecast):
  - weather features of the route's zone at 2000 m (`weather_features`, same list as train_horizon.py);
  - the same features recomputed with temperatures moved to the route's top and start elevation
    (lapse rate 6.5 C/km), so that "snow or rain" and melting are judged at the route's elevation;
  - route attributes: elevations, drop, aspect (sin/cos, flags for "Varie"/"Tutte"), grade, glacier;
  - interactions: southness x radiation, southness x temperature at the top.

Three ways to get a 1-5 quality score are compared:
  rating model   regression of the star rating
  type model     snow-family probabilities x mean rating of each family in the training season
  average        mean of the two
The one used by the app is chosen by cross-validation inside the training season (folds = weeks),
never on the test season. Split by season: train 2024/25, test 2025/26.
Baselines: training mean rating, mean rating of the month (climatology), most frequent family,
training family frequencies (for the log loss).

Outputs: results/snow_metrics.csv, results/snow_importance.csv,
         models/snow_model.joblib (refit on all seasons; used by app_update.py)
"""
from __future__ import annotations

import sys

import joblib
import numpy as np
import pandas as pd
from scipy.stats import pearsonr, spearmanr
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
from sklearn.inspection import permutation_importance
from sklearn.metrics import accuracy_score, f1_score, log_loss
from sklearn.model_selection import GroupKFold

from build_dataset import IT_REGIONS, weather_features
from common import MODELS, PROCESSED, RESULTS, season_of
from train_horizon import WEATHER

TRAIN_SEASON, TEST_SEASON = "2024/25", "2025/26"
REF_ELEVATION = 2000
LAPSE = 0.0065  # C per metre
BANDS = np.array([1000, 1500, 2000, 2500, 3000, 3500, 4000])
BAND_COLS = ["t_max", "t_mean", "snow_3d", "snow_7d", "snow_14d", "rain_3d", "rain_7d", "pdd_3d", "pdd_7d",
             "freeze_thaw", "days_since_snow", "snow_season"]
LOW_COLS = ["t_max", "pdd_3d", "rain_3d", "snow_7d", "snow_season"]

# snow types reported in the upper part of the route, grouped into families
FAMILY = {
    "Polverosa": "powder",
    "Primaverile/trasformata": "spring",
    "Farinosa compatta": "compact", "Farinosa ventata": "compact", "Crosta da rigelo portante": "compact",
    "Crosta da vento/sastrugi": "crust", "Crosta da rigelo non portante": "crust",
    "Bagnata": "wet_heavy", "Polverosa pesante": "wet_heavy",
}
FAMILIES = ["powder", "spring", "compact", "crust", "wet_heavy"]
ASPECT_DEG = {"Nord": 0, "Nord-Est": 45, "Est": 90, "Sud-Est": 135, "Sud": 180, "Sud-Ovest": 225,
              "Ovest": 270, "Nord-Ovest": 315}
GRADE = {"MS": 1, "MSA": 1.5, "BS": 2, "BSA": 2.5, "OS": 3, "OSA": 3.5}
ROUTE = ["alt_start", "alt_top", "drop", "asp_sin", "asp_cos", "asp_varie", "asp_tutte", "grade_num", "glacier"]
FEATURES = (WEATHER + ROUTE + [f"top_{c}" for c in BAND_COLS] + [f"low_{c}" for c in LOW_COLS]
            + ["south_rad3", "south_tmax_top"])


def reg_model() -> HistGradientBoostingRegressor:
    # small data (about 2,300 labelled reports per winter): shallow trees, strong regularisation, fixed
    return HistGradientBoostingRegressor(max_iter=200, learning_rate=0.04, max_leaf_nodes=15, min_samples_leaf=40,
                                         l2_regularization=2.0, random_state=0)


def cls_model() -> HistGradientBoostingClassifier:
    return HistGradientBoostingClassifier(max_iter=200, learning_rate=0.04, max_leaf_nodes=15, min_samples_leaf=40,
                                          l2_regularization=2.0, random_state=0)


# ---------------------------------------------------------------- routes and features

def clean_routes(routes: pd.DataFrame) -> pd.DataFrame:
    """Routes in our Italian zones with plausible elevations. A missing or absurd drop is replaced
    by the elevation difference when that is plausible; then 200 <= drop <= 2500, top above start."""
    r = routes[routes.zone_id.fillna("").str.startswith(IT_REGIONS)].copy()
    diff = r.alt_top - r.alt_start
    bad = r["drop"].isna() | (r["drop"] < 200) | (r["drop"] > 2500)
    r.loc[bad & diff.between(200, 2500), "drop"] = diff
    ok = r["drop"].between(200, 2500) & (r.alt_top > r.alt_start) & (r.alt_start >= 300) & r.lat.notna()
    return r[ok].reset_index(drop=True)


def route_features(routes: pd.DataFrame) -> pd.DataFrame:
    r = routes[["route_id", "zone_id", "alt_start", "alt_top", "drop"]].copy()
    deg = routes.exposure.map(ASPECT_DEG)
    rad = np.deg2rad(deg)
    # Varie/Tutte (several or all aspects): no direction, sin = cos = 0
    r["asp_sin"], r["asp_cos"] = np.sin(rad).fillna(0).round(6), np.cos(rad).fillna(0).round(6)
    r["asp_varie"] = (routes.exposure == "Varie").astype(int)
    r["asp_tutte"] = (routes.exposure == "Tutte").astype(int)
    r["grade_num"] = routes.grade.map(GRADE)
    r["glacier"] = (routes.terrain == "Ghiacciaio").astype(int)
    return r


def band_weather(w: pd.DataFrame) -> pd.DataFrame:
    """weather_features recomputed with temperatures moved from 2000 m to each elevation band."""
    out = []
    for e in BANDS:
        s = w.copy()
        for c in ("t_max", "t_min", "t_mean"):
            s[c] = s[c] + (REF_ELEVATION - e) * LAPSE
        out.append(weather_features(s)[["zone_id", "date"] + BAND_COLS].assign(band=e))
    return pd.concat(out, ignore_index=True)


def nearest_band(alt: pd.Series) -> np.ndarray:
    return BANDS[np.abs(alt.to_numpy()[:, None] - BANDS[None, :]).argmin(axis=1)]


def snow_features(rows: pd.DataFrame, feat: pd.DataFrame, bands: pd.DataFrame) -> pd.DataFrame:
    """rows: route_features columns + `date`. feat: weather_features (zone, date). bands: band_weather."""
    x = rows.merge(feat[["zone_id", "date"] + WEATHER], on=["zone_id", "date"], how="left")
    x["band_top"], x["band_low"] = nearest_band(x.alt_top), nearest_band(x.alt_start)
    top = bands.rename(columns={c: f"top_{c}" for c in BAND_COLS} | {"band": "band_top"})
    low = bands[["zone_id", "date", "band"] + LOW_COLS].rename(
        columns={c: f"low_{c}" for c in LOW_COLS} | {"band": "band_low"})
    x = x.merge(top, on=["zone_id", "date", "band_top"], how="left").merge(
        low, on=["zone_id", "date", "band_low"], how="left")
    south = -x.asp_cos  # +1 south, -1 north, 0 east/west or no single aspect
    x["south_rad3"] = south * x.radiation_3d
    x["south_tmax_top"] = south * x.top_t_max
    return x


def labelled_rows() -> tuple[pd.DataFrame, pd.DataFrame]:
    """Reports in our zones with their features; also returns the clean routes."""
    routes = clean_routes(pd.read_parquet(PROCESSED / "gulliver_routes.parquet"))
    rep = pd.read_parquet(PROCESSED / "gulliver_reports.parquet",
                          columns=["report_id", "route_id", "date", "rating", "snow_top"])
    w = pd.read_parquet(PROCESSED / "weather.parquet")
    w = w[w.zone_id.str.startswith(IT_REGIONS)]
    rows = route_features(routes).merge(rep, on="route_id")
    x = snow_features(rows, weather_features(w), band_weather(w))
    x = x[x.t_mean.notna()].copy()  # weather exists from 1 October to 31 May
    x["season"] = x.date.map(season_of)
    x["family"] = x.snow_top.map(FAMILY)
    return x, routes


# ---------------------------------------------------------------- evaluation

def score_from_types(proba: np.ndarray, family_rating: dict) -> np.ndarray:
    return proba @ np.array([family_rating[f] for f in FAMILIES])


def reg_metrics(name: str, y: np.ndarray, pred: np.ndarray) -> dict:
    const = np.ptp(pred) == 0
    return {"target": "rating", "method": name, "n": len(y), "mae": np.mean(np.abs(y - pred)),
            "rmse": np.sqrt(np.mean((y - pred) ** 2)),
            "spearman": np.nan if const else spearmanr(y, pred).statistic,
            "pearson": np.nan if const else pearsonr(y, pred).statistic}


def cls_metrics(name: str, y: np.ndarray, proba: np.ndarray) -> dict:
    pred = np.array(FAMILIES)[proba.argmax(axis=1)]
    onehot = (np.array(FAMILIES)[None, :] == y[:, None]).astype(float)
    alpha = [FAMILIES.index(f) for f in sorted(FAMILIES)]  # log_loss wants columns in sorted label order
    p = np.clip(proba[:, alpha], 1e-6, 1)
    return {"target": "family", "method": name, "n": len(y), "accuracy": accuracy_score(y, pred),
            "macro_f1": f1_score(y, pred, labels=FAMILIES, average="macro", zero_division=0),
            "log_loss": log_loss(y, p / p.sum(axis=1, keepdims=True), labels=sorted(FAMILIES)),
            "brier": np.mean(np.sum((proba - onehot) ** 2, axis=1))}


def fit(train: pd.DataFrame) -> dict:
    """Fit the rating and the family model on `train`; return them with the training statistics."""
    r, t = train[train.rating.notna()], train[train.family.notna()]
    reg = reg_model().fit(r[FEATURES], r.rating)
    cls = cls_model().fit(t[FEATURES], t.family)
    assert list(cls.classes_) == sorted(FAMILIES)
    both = train[train.rating.notna() & train.family.notna()]
    return {"reg": reg, "cls": cls, "features": FEATURES, "families": FAMILIES,
            "family_rating": both.groupby("family").rating.mean().to_dict(),
            "type_rating": train[train.rating.notna()].groupby("snow_top").rating.mean().to_dict(),
            "mean_rating": float(r.rating.mean()),
            "family_prior": t.family.value_counts(normalize=True).reindex(FAMILIES).fillna(0).to_dict()}


def family_proba(m: dict, x: pd.DataFrame) -> np.ndarray:
    """Probabilities in FAMILIES order (the classifier stores classes alphabetically)."""
    p = m["cls"].predict_proba(x[m["features"]])
    order = [list(m["cls"].classes_).index(f) for f in FAMILIES]
    return p[:, order]


def predict(m: dict, x: pd.DataFrame, method: str | None = None) -> dict[str, np.ndarray]:
    proba = family_proba(m, x)
    rating = m["reg"].predict(x[m["features"]])
    types = score_from_types(proba, m["family_rating"])
    scores = {"rating model": rating, "type model": types, "average": (rating + types) / 2}
    out = {"proba": proba, **scores}
    if method:
        out["score"] = np.clip(scores[method], 1, 5)
    return out


def choose_method(train: pd.DataFrame) -> pd.DataFrame:
    """Cross-validation inside the training season, folds = calendar weeks."""
    t = train[train.rating.notna()]
    groups = t.date.dt.isocalendar().week.to_numpy()
    rows = []
    for k, (a, b) in enumerate(GroupKFold(n_splits=5).split(t, groups=groups)):
        m = fit(train[train.date.isin(t.date.iloc[a].unique())])
        p = predict(m, t.iloc[b])
        for name in ("rating model", "type model", "average"):
            rows.append({"fold": k, **reg_metrics(name, t.rating.iloc[b].to_numpy(), p[name])})
    return pd.DataFrame(rows).groupby("method")[["mae", "spearman"]].mean()


def main() -> None:
    RESULTS.mkdir(exist_ok=True)
    MODELS.mkdir(exist_ok=True)
    x, _ = labelled_rows()
    train, test = x[x.season == TRAIN_SEASON], x[x.season == TEST_SEASON]
    print(f"labelled reports with weather: train {len(train)}, test {len(test)}")

    cv = choose_method(train)
    print("cross-validation on the training season (folds = weeks):")
    print(cv.round(3).to_string())
    method = cv.mae.idxmin()
    print(f"chosen for the app: {method}")

    m = fit(train)
    p = predict(m, test, method)
    tr, ty = test[test.rating.notna()], test[test.family.notna()]
    pr = predict(m, tr)
    y = tr.rating.to_numpy()
    month_mean = train.groupby(train.date.dt.month).rating.mean()
    rows = [reg_metrics("baseline: training mean", y, np.full(len(y), m["mean_rating"])),
            reg_metrics("baseline: monthly mean", y, tr.date.dt.month.map(month_mean).fillna(m["mean_rating"]).to_numpy())]
    rows += [reg_metrics(name, y, np.clip(pr[name], 1, 5)) for name in ("rating model", "type model", "average")]
    yt = ty.family.to_numpy()
    prior = np.tile([m["family_prior"][f] for f in FAMILIES], (len(yt), 1))
    majority = np.zeros_like(prior)
    majority[:, int(np.argmax(prior[0]))] = 1.0
    rows += [cls_metrics("baseline: most frequent family", yt, majority),
             cls_metrics("baseline: training frequencies", yt, prior),
             cls_metrics("type model", yt, family_proba(m, ty))]
    metrics = pd.DataFrame(rows)
    metrics["chosen"] = metrics.method.eq(method) & metrics.target.eq("rating")
    metrics.to_csv(RESULTS / "snow_metrics.csv", index=False)
    with pd.option_context("display.width", 200, "display.float_format", "{:.3f}".format):
        print(metrics.to_string(index=False))

    imp = permutation_importance(m["reg"], tr[FEATURES], tr.rating, n_repeats=5, random_state=0,
                                 scoring="neg_mean_absolute_error")
    imp = pd.DataFrame({"feature": FEATURES, "mae_increase": imp.importances_mean, "std": imp.importances_std})
    imp = imp.sort_values("mae_increase", ascending=False)
    imp.to_csv(RESULTS / "snow_importance.csv", index=False)
    print("most useful inputs of the rating model (MAE increase when shuffled):")
    print(imp.head(12).round(4).to_string(index=False))
    print(f"test predictions: score range {p['score'].min():.2f}-{p['score'].max():.2f}")

    # refit on every season with labels, for the app
    final = fit(x)
    final["method"] = method
    final["seasons"] = sorted(x.season.unique())
    final["n_reports"] = int(len(x))
    final["test_metrics"] = {f"{r['target']}: {r['method']}": {
        "n": int(r["n"]), **{k: round(float(v), 4) for k, v in r.items() if k in ("mae", "spearman", "accuracy", "log_loss")}}
        for r in rows}
    joblib.dump(final, MODELS / "snow_model.joblib", compress=3)
    print(f"saved {MODELS / 'snow_model.joblib'} (trained on {final['seasons']}, {len(x)} reports)")


if __name__ == "__main__":
    sys.exit(main())
