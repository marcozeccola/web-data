"""Snow quality model: expected snow on a route and day, from the weather and the route itself.

Labels come from the Gulliver trip reports in our Italian zones: the star rating (1-5) and the snow
type reported for the upper part of the route (`snow_top`, 10 categories grouped into 5 families).
Inputs are only things known before the day (as in the other experiments, the weather of the day
itself is the observed one, standing in for a good forecast):
  - weather features of the route's zone at 2000 m (`weather_features`, same list as train_horizon.py);
  - the same features recomputed with temperatures moved to the route's top and start elevation
    (lapse rate 6.5 C/km), so that "snow or rain" and melting are judged at the route's elevation;
  - physical indices of the snow surface at the top of the route and on its aspect: sun on the
    slope, melt-freeze cycles, new-snow density, powder ageing, wind transport on windward and lee
    slopes, facets and surface hoar, rain (snow_physics.py);
  - route attributes: elevations, drop, aspect (sin/cos, flags for "Varie"/"Tutte"), grade, glacier.

Ratings also measure the author: some people rate everything 4, others rarely above 3. The rating
model is trained on ratings minus each author's (shrunken) mean offset, computed on the training
reports only, so it learns the snow rather than who went. Test ratings are left untouched.

Three ways to get a 1-5 quality score are compared:
  rating model   regression of the star rating
  type model     snow-family probabilities x mean rating of each family in the training seasons
  average        mean of the two
The one used by the app is chosen by cross-validation on the training seasons, never on the test
season. Split by season: test 2025/26, train every earlier winter with reports and weather (the
snow model needs no bulletins, so it can use winters long before the Italian bulletins went open).
Baselines: training mean rating, mean rating of the month (climatology), most frequent family,
training family frequencies (for the log loss).

Outputs: results/snow_metrics.csv, results/snow_importance.csv,
         results/snow_learning_curve.csv (test scores vs number of training winters, with and
         without the physical indices),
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
from download_weather import REF_ELEVATION
from snow_physics import PROCESS_COLS, exposure_to_wind, slope_processes, sun_class
from train_horizon import WEATHER

TEST_SEASON = "2025/26"
AUTHOR_SHRINK = 5  # an author's offset counts as many reports as this many average ones
LAPSE = 0.0065  # C per metre, standard atmosphere
# Weather features are computed once per 500 m band and each route takes the nearest band, instead
# of recomputing them for every route elevation.
BANDS = np.array([1000, 1500, 2000, 2500, 3000, 3500, 4000])
# features recomputed at the elevation of the route's top (all) and start (LOW_COLS only)
BAND_COLS = ["t_max", "t_mean", "snow_3d", "snow_7d", "snow_14d", "rain_3d", "rain_7d", "pdd_3d", "pdd_7d",
             "freeze_thaw", "days_since_snow", "snow_season"]
LOW_COLS = ["t_max", "pdd_3d", "rain_3d", "snow_7d", "snow_season"]

# Gulliver's snow types for the upper part of the route (Italian labels, as on the site), grouped
# into families. Types not listed here are left without a family.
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
# ski touring grades (MS < BS < OS); the "A" suffix (mountaineering sections) adds half a step
GRADE = {"MS": 1, "MSA": 1.5, "BS": 2, "BSA": 2.5, "OS": 3, "OSA": 3.5}
ROUTE = ["alt_start", "alt_top", "drop", "asp_sin", "asp_cos", "asp_varie", "asp_tutte", "grade_num", "glacier"]
BASE_FEATURES = (WEATHER + ROUTE + [f"top_{c}" for c in BAND_COLS] + [f"low_{c}" for c in LOW_COLS]
                 + ["south_rad3", "south_tmax_top"])
PHYSICS = PROCESS_COLS + ["wind_exposure", "wind_crust", "lee_loading", "melt_on_new_snow", "corn"]
FEATURES = BASE_FEATURES + PHYSICS


def reg_model() -> HistGradientBoostingRegressor:
    """Star-rating model. Labels are noisy (two people on the same route and day differ by half a
    star on average), so small trees, large leaves and strong regularisation; fixed settings, not tuned."""
    return HistGradientBoostingRegressor(max_iter=300, learning_rate=0.04, max_leaf_nodes=15, min_samples_leaf=50,
                                         l2_regularization=2.0, random_state=0)


def cls_model() -> HistGradientBoostingClassifier:
    """Snow-family model, same settings as reg_model."""
    return HistGradientBoostingClassifier(max_iter=300, learning_rate=0.04, max_leaf_nodes=15, min_samples_leaf=50,
                                          l2_regularization=2.0, random_state=0)


# ---------------------------------------------------------------- routes and features

def clean_routes(routes: pd.DataFrame) -> pd.DataFrame:
    """Routes in our Italian zones with plausible elevations.

    Route data are typed in by users: drops of 0 or above 2500 m and tops below the start occur.
    A missing or implausible drop is replaced by the elevation difference when that is plausible;
    then routes must have 200 <= drop <= 2500, the top above the start and the start at 300 m or more.
    """
    r = routes[routes.zone_id.fillna("").str.startswith(IT_REGIONS)].copy()
    diff = r.alt_top - r.alt_start
    bad = r["drop"].isna() | (r["drop"] < 200) | (r["drop"] > 2500)
    r.loc[bad & diff.between(200, 2500), "drop"] = diff
    ok = r["drop"].between(200, 2500) & (r.alt_top > r.alt_start) & (r.alt_start >= 300) & r.lat.notna()
    return r[ok].reset_index(drop=True)


def route_features(routes: pd.DataFrame) -> pd.DataFrame:
    """Numeric route attributes used by the snow model (aspect, grade, glacier, elevations)."""
    r = routes[["route_id", "zone_id", "alt_start", "alt_top", "drop"]].copy()
    deg = routes.exposure.map(ASPECT_DEG)
    rad = np.deg2rad(deg)
    # Varie/Tutte (several or all aspects) have no direction: sin = cos = 0 plus a flag each.
    # Rounding turns cos(90 deg) = 6e-17 into an exact 0.
    r["asp_sin"], r["asp_cos"] = np.sin(rad).fillna(0).round(6), np.cos(rad).fillna(0).round(6)
    r["asp_varie"] = (routes.exposure == "Varie").astype(int)
    r["asp_tutte"] = (routes.exposure == "Tutte").astype(int)
    r["grade_num"] = routes.grade.map(GRADE)
    r["glacier"] = (routes.terrain == "Ghiacciaio").astype(int)
    r["sun"] = sun_class(routes.exposure).to_numpy()
    return r


def band_weather(w: pd.DataFrame) -> pd.DataFrame:
    """weather_features recomputed with temperatures moved from 2000 m to each elevation band.

    Shifting the temperatures also moves the snow/rain split and the melt indices, which is the point:
    the same storm can be snow at the top and rain at the car park.
    """
    out = []
    for e in BANDS:
        s = w.copy()
        for c in ("t_max", "t_min", "t_mean"):
            s[c] = s[c] + (REF_ELEVATION - e) * LAPSE
        out.append(weather_features(s)[["zone_id", "date"] + BAND_COLS].assign(band=e))
    return pd.concat(out, ignore_index=True)


def nearest_band(alt: pd.Series) -> np.ndarray:
    """Elevation band closest to each elevation."""
    return BANDS[np.abs(alt.to_numpy()[:, None] - BANDS[None, :]).argmin(axis=1)]


def snow_features(rows: pd.DataFrame, w: pd.DataFrame, feat: pd.DataFrame | None = None) -> pd.DataFrame:
    """Model inputs for route-days.

    rows: route_features columns + `date`; w: daily weather of the zones at REF_ELEVATION;
    feat: weather_features(w), when the caller has it already.
    """
    w = w.assign(season=w.date.map(season_of))
    feat = weather_features(w) if feat is None else feat
    bands = band_weather(w)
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

    # surface processes at the top of the route, on its aspect
    keys = x[["zone_id", "band_top", "sun"]].rename(columns={"band_top": "band"})
    proc = slope_processes(w, keys, REF_ELEVATION, LAPSE).rename(columns={"band": "band_top"})
    x = x.merge(proc, on=["zone_id", "date", "band_top", "sun"], how="left")
    aspect = np.rad2deg(np.arctan2(x.asp_sin, x.asp_cos)) % 360
    x["wind_exposure"] = exposure_to_wind(aspect.where(x.sun != -1, -1), x.wind_dir_sin, x.wind_dir_cos)
    x["wind_crust"] = x.transport * x.wind_exposure.clip(lower=0)      # windward: scoured, crust, sastrugi
    x["lee_loading"] = x.transport * (-x.wind_exposure).clip(lower=0)  # lee: wind-packed or slab
    # one or two melt-freeze cycles on recent snow: breakable crust; three or more: spring snow
    x["melt_on_new_snow"] = (x.mf_cycles.between(1, 2) & (x.top_snow_7d > 10)).astype(int)
    x["corn"] = ((x.mf_cycles >= 3) & (x.refreeze == 1)).astype(int)
    return x


def labelled_rows() -> tuple[pd.DataFrame, pd.DataFrame]:
    """Reports in our zones with their features; also returns the clean routes."""
    routes = clean_routes(pd.read_parquet(PROCESSED / "gulliver_routes.parquet"))
    rep = pd.read_parquet(PROCESSED / "gulliver_reports.parquet",
                          columns=["report_id", "route_id", "date", "author", "rating", "snow_top"])
    w = pd.read_parquet(PROCESSED / "weather.parquet")
    w = w[w.zone_id.str.startswith(IT_REGIONS)]
    rows = route_features(routes).merge(rep, on="route_id")
    rows = rows[rows.date.isin(w.date.unique())]  # summer reports: weather covers 1 October - 31 May
    x = snow_features(rows, w)
    x = x[x.t_mean.notna()].copy()                 # winters whose weather is not downloaded
    x["season"] = x.date.map(season_of)
    x["family"] = x.snow_top.map(FAMILY)
    return x, routes


def split(x: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Training winters (all before the test one) and the test winter."""
    return x[x.season < TEST_SEASON], x[x.season == TEST_SEASON]


# ---------------------------------------------------------------- evaluation

def score_from_types(proba: np.ndarray, family_rating: dict) -> np.ndarray:
    """Expected rating: family probabilities times the mean rating of each family."""
    return proba @ np.array([family_rating[f] for f in FAMILIES])


def reg_metrics(name: str, y: np.ndarray, pred: np.ndarray) -> dict:
    """Error and rank correlation of predicted ratings (correlations undefined for a constant prediction)."""
    const = np.ptp(pred) == 0
    return {"target": "rating", "method": name, "n": len(y), "mae": np.mean(np.abs(y - pred)),
            "rmse": np.sqrt(np.mean((y - pred) ** 2)),
            "spearman": np.nan if const else spearmanr(y, pred).statistic,
            "pearson": np.nan if const else pearsonr(y, pred).statistic}


def cls_metrics(name: str, y: np.ndarray, proba: np.ndarray) -> dict:
    """Accuracy, macro-F1, log loss and Brier score of family probabilities given in FAMILIES order."""
    pred = np.array(FAMILIES)[proba.argmax(axis=1)]
    onehot = (np.array(FAMILIES)[None, :] == y[:, None]).astype(float)
    alphabetical = [FAMILIES.index(f) for f in sorted(FAMILIES)]  # log_loss wants sorted label order
    # clipped so that a zero probability (e.g. the majority baseline) gives a finite log loss
    p = np.clip(proba[:, alphabetical], 1e-6, 1)
    return {"target": "family", "method": name, "n": len(y), "accuracy": accuracy_score(y, pred),
            "macro_f1": f1_score(y, pred, labels=FAMILIES, average="macro", zero_division=0),
            "log_loss": log_loss(y, p / p.sum(axis=1, keepdims=True), labels=sorted(FAMILIES)),
            "brier": np.mean(np.sum((proba - onehot) ** 2, axis=1))}


def author_offsets(r: pd.DataFrame) -> pd.Series:
    """Each author's mean distance from the average rating, shrunk toward 0 for authors with few reports."""
    resid = r.rating - r.rating.mean()
    st = resid.groupby(r.author).agg(["sum", "count"])
    return st["sum"] / (st["count"] + AUTHOR_SHRINK)


def fit(train: pd.DataFrame, features: list[str] = FEATURES) -> dict:
    """Fit the rating and the family model on `train`; return them with the training statistics."""
    r, t = train[train.rating.notna()], train[train.family.notna()]
    target = r.rating - r.author.map(author_offsets(r)).fillna(0)
    reg = reg_model().fit(r[features], target)
    cls = cls_model().fit(t[features], t.family)
    assert list(cls.classes_) == sorted(FAMILIES)
    both = train[train.rating.notna() & train.family.notna()]
    return {"reg": reg, "cls": cls, "features": features, "families": FAMILIES,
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
    """Family probabilities and the three 1-5 scores; with `method`, also `score`, the chosen one clipped to 1-5."""
    proba = family_proba(m, x)
    rating = m["reg"].predict(x[m["features"]])
    types = score_from_types(proba, m["family_rating"])
    scores = {"rating model": rating, "type model": types, "average": (rating + types) / 2}
    out = {"proba": proba, **scores}
    if method:
        out["score"] = np.clip(scores[method], 1, 5)
    return out


def choose_method(train: pd.DataFrame) -> pd.DataFrame:
    """Mean MAE and Spearman of the three scoring methods, by cross-validation on the training seasons.

    Folds are whole winters when there are enough of them, otherwise calendar weeks: reports of the
    same days (same weather) are never split between training and validation.
    """
    t = train[train.rating.notna()]
    seasons = t.season.nunique()
    groups = t.season.to_numpy() if seasons >= 5 else (t.season + t.date.dt.isocalendar().week.astype(str)).to_numpy()
    rows = []
    for k, (a, b) in enumerate(GroupKFold(n_splits=5).split(t, groups=groups)):
        m = fit(train[train.date.isin(t.date.iloc[a].unique())])
        p = predict(m, t.iloc[b])
        for name in ("rating model", "type model", "average"):
            rows.append({"fold": k, **reg_metrics(name, t.rating.iloc[b].to_numpy(), p[name])})
    return pd.DataFrame(rows).groupby("method")[["mae", "spearman"]].mean()


def test_scores(m: dict, test: pd.DataFrame) -> dict:
    """Rating MAE / Spearman of the rating model and family accuracy / log loss on the test winter."""
    tr, ty = test[test.rating.notna()], test[test.family.notna()]
    reg = reg_metrics("", tr.rating.to_numpy(), np.clip(predict(m, tr)["rating model"], 1, 5))
    cls = cls_metrics("", ty.family.to_numpy(), family_proba(m, ty))
    return {"mae": reg["mae"], "spearman": reg["spearman"], "family_accuracy": cls["accuracy"],
            "family_macro_f1": cls["macro_f1"], "family_log_loss": cls["log_loss"]}


def learning_curve(train: pd.DataFrame, test: pd.DataFrame) -> pd.DataFrame:
    """Test scores when training on the last k winters, with and without the physical indices."""
    seasons = sorted(train.season.unique(), reverse=True)
    sizes = sorted({k for k in (1, 2, 4, 8, len(seasons)) if k <= len(seasons)})
    rows = []
    for k in sizes:
        part = train[train.season.isin(seasons[:k])]
        for name, feats in (("weather + route", BASE_FEATURES), ("+ physical indices", FEATURES)):
            rows.append({"winters": k, "first_winter": seasons[k - 1], "reports": len(part), "features": name,
                         **test_scores(fit(part, feats), test)})
            print(f"  {k} winters, {name}: " + ", ".join(f"{a} {b:.3f}" for a, b in list(rows[-1].items())[5:]))
    return pd.DataFrame(rows)


def main() -> None:
    RESULTS.mkdir(exist_ok=True)
    MODELS.mkdir(exist_ok=True)
    x, _ = labelled_rows()
    train, test = split(x)
    print(f"labelled reports with weather: train {len(train)} ({train.season.nunique()} winters), test {len(test)}")
    print(train.groupby("season").size().to_string())

    print("learning curve (test winter):")
    learning_curve(train, test).to_csv(RESULTS / "snow_learning_curve.csv", index=False)

    cv = choose_method(train)
    print("cross-validation on the training seasons:")
    print(cv.round(3).to_string())
    method = cv.mae.idxmin()
    print(f"chosen for the app: {method}")

    m = fit(train)
    p = predict(m, test, method)
    tr, ty = test[test.rating.notna()], test[test.family.notna()]
    pr = predict(m, tr)
    y = tr.rating.to_numpy()
    month_mean = train.groupby(train.date.dt.month).rating.mean()
    monthly = tr.date.dt.month.map(month_mean).fillna(m["mean_rating"]).to_numpy()
    rows = [reg_metrics("baseline: training mean", y, np.full(len(y), m["mean_rating"])),
            reg_metrics("baseline: monthly mean", y, monthly)]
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

    # Refit on every labelled season for the app; the test metrics above stay those of the model
    # that has not seen the test winter.
    final = fit(x)
    final["method"] = method
    final["seasons"] = sorted(x.season.unique())
    final["n_reports"] = int(len(x))
    kept = ("mae", "spearman", "accuracy", "log_loss")
    final["test_metrics"] = {
        f"{r['target']}: {r['method']}": {
            "n": int(r["n"]), **{k: round(float(v), 4) for k, v in r.items() if k in kept}}
        for r in rows}
    joblib.dump(final, MODELS / "snow_model.joblib", compress=3)
    print(f"saved {MODELS / 'snow_model.joblib'} (trained on {final['seasons']}, {len(x)} reports)")


if __name__ == "__main__":
    sys.exit(main())
