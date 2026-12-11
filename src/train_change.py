"""Predict whether the danger level goes down, stays the same or goes up compared with the day before.

Persistence ("same as yesterday") always answers "same", so it has no skill on this task by
construction: the reference to beat is the tendency the forecaster announced the day before.

Steps
  1. Hyper-parameters are chosen on French winters only (rolling validation on 2022/23, 2023/24
     and 2024/25, each time training on the earlier winters). The Italian test winter is not used.
  2. With the chosen settings, models are trained on France only, Italy only, France + Italy, and
     France + Italy with the Italian rows weighted more, for three feature sets.
  3. Everything is evaluated once on the Italian test winter 2025/26 (and, for reference, on the
     French one) against two baselines: persistence, and the tendency announced by the forecaster
     in the bulletin of the day before.

Outputs in results/: change_tuning.csv, change_metrics.csv, change_confusion.png, change_importance.csv
"""
from __future__ import annotations

import itertools
import sys

import matplotlib
import numpy as np
import pandas as pd

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.inspection import permutation_importance
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, precision_score, recall_score
from sklearn.utils.class_weight import compute_sample_weight

from common import PROCESSED, RESULTS

TEST_SEASON = "2025/26"
VALIDATION_SEASONS = ["2022/23", "2023/24", "2024/25"]
CLASSES = [-1, 0, 1]
NAMES = ["down", "same", "up"]
IT_WEIGHT = 5.0  # weight of an Italian row when training on both countries

# Feature groups added on top of the weather inputs of the first experiment.
LAGS = ["danger_lag1", "danger_lag2", "danger_lag3", "danger_mean_3d", "danger_trend"]
NEW_WEATHER = ["drift", "drift_3d", "snow_14d", "snow_30d", "t_mean_14d", "cold_dry_21d"]
NEIGHBOURS = ["neigh_lag1", "neigh_diff"]
TENDENCY = ["tendency_prev"]
NOT_FEATURES = {"zone_id", "date", "country", "season", "danger", "danger_low_elev", "danger_high_elev", "change"}

# `balanced` reweights the classes: "same" is about 80% of the days, so an unweighted model
# rarely predicts a change.
GRID = {"learning_rate": [0.05, 0.1], "max_leaf_nodes": [15, 31], "balanced": [False, True]}


def fit(train: pd.DataFrame, cols: list[str], params: dict,
        it_weight: float = 1.0) -> HistGradientBoostingClassifier:
    """Fit on `train` with the GRID parameters in `params`; Italian rows are weighted by `it_weight`."""
    p = dict(params)
    weights = compute_sample_weight("balanced", train.change) if p.pop("balanced") else np.ones(len(train))
    weights = weights * np.where(train.country == "IT", it_weight, 1.0)
    model = HistGradientBoostingClassifier(max_iter=200, min_samples_leaf=50, l2_regularization=1.0,
                                           random_state=0, **p)
    return model.fit(train[cols], train.change, sample_weight=weights)


def evaluate(test: pd.DataFrame, pred: np.ndarray) -> dict:
    """Macro-F1 and per-class precision/recall of the predicted change; also the accuracy of the
    level it implies (yesterday's level + change)."""
    y = test.change.to_numpy()
    prec = precision_score(y, pred, labels=CLASSES, average=None, zero_division=0)
    rec = recall_score(y, pred, labels=CLASSES, average=None, zero_division=0)
    level = test.danger_lag1.to_numpy() + pred
    return {
        "n": len(y),
        "macro_f1": f1_score(y, pred, labels=CLASSES, average="macro", zero_division=0),
        "accuracy": accuracy_score(y, pred),
        "recall_up": rec[2], "precision_up": prec[2],
        "recall_down": rec[0], "precision_down": prec[0],
        "level_accuracy": float(np.mean(level == test.danger.to_numpy())),
    }


def main() -> None:
    RESULTS.mkdir(exist_ok=True)
    df = pd.read_parquet(PROCESSED / "dataset.parquet")
    df = df[df.danger_lag1.notna()].copy()  # a change needs a bulletin the day before
    df["change"] = np.sign(df.danger - df.danger_lag1).astype(int)

    extras = set(LAGS + NEW_WEATHER + NEIGHBOURS + TENDENCY)
    weather = [c for c in df.columns if c not in NOT_FEATURES and c not in extras]
    feature_sets = {
        "base": weather + LAGS,
        "extended": weather + LAGS + NEW_WEATHER + NEIGHBOURS,
        "extended+tendency": weather + LAGS + NEW_WEATHER + NEIGHBOURS + TENDENCY,
    }

    fr, it = df[df.country == "FR"], df[df.country == "IT"]
    fr_train, fr_test = fr[fr.season < TEST_SEASON], fr[fr.season == TEST_SEASON]
    it_train, it_test = it[it.season < TEST_SEASON], it[it.season == TEST_SEASON]
    print("class shares (down, same, up):")
    for name, part in [("FR train", fr_train), ("IT train", it_train), ("IT test", it_test)]:
        shares = part.change.value_counts(normalize=True).reindex(CLASSES).round(3).tolist()
        print(f"  {name}: {len(part)} rows", shares)

    # 1. Hyper-parameters, chosen on French winters only, each validation winter predicted by a model
    #    trained on the winters before it. Italy is kept out so that the test winter stays unseen.
    tuning = []
    for values in itertools.product(*GRID.values()):
        params = dict(zip(GRID, values))
        scores = []
        for season in VALIDATION_SEASONS:
            tr, va = fr_train[fr_train.season < season], fr_train[fr_train.season == season]
            model = fit(tr, feature_sets["extended"], params)
            scores.append(f1_score(va.change, model.predict(va[feature_sets["extended"]]),
                                   labels=CLASSES, average="macro"))
        tuning.append({**params, **{f"f1_{s}": v for s, v in zip(VALIDATION_SEASONS, scores)},
                       "mean_macro_f1": float(np.mean(scores))})
        print("  tuning", params, round(float(np.mean(scores)), 4), flush=True)
    tuning = pd.DataFrame(tuning).sort_values("mean_macro_f1", ascending=False)
    tuning.to_csv(RESULTS / "change_tuning.csv", index=False)
    best = {k: tuning.iloc[0][k].item() for k in GRID}
    best["max_leaf_nodes"] = int(best["max_leaf_nodes"])  # scikit-learn rejects a float here
    print("chosen:", best)

    # 2. baselines
    rows = []
    for test_name, test in [("Italy", it_test), ("France", fr_test)]:
        rows.append({"test_set": test_name, "train_set": "-", "features": "persistence",
                     **evaluate(test, np.zeros(len(test), dtype=int))})
        # a missing tendency counts as "same"
        rows.append({"test_set": test_name, "train_set": "-", "features": "forecaster's tendency",
                     **evaluate(test, test.tendency_prev.fillna(0).astype(int).to_numpy())})

    # 3. models
    experiments = [
        ("Italy", "France only", fr_train, it_test, 1.0),
        ("Italy", "Italy only", it_train, it_test, 1.0),
        ("Italy", "France + Italy", pd.concat([fr_train, it_train]), it_test, 1.0),
        ("Italy", f"France + Italy (x{IT_WEIGHT:g})", pd.concat([fr_train, it_train]), it_test, IT_WEIGHT),
        ("France", "France only", fr_train, fr_test, 1.0),
    ]
    models = {}
    for test_name, train_name, train, test, w in experiments:
        for fs_name, cols in feature_sets.items():
            model = fit(train, cols, best, w)
            pred = model.predict(test[cols])
            rows.append({"test_set": test_name, "train_set": train_name, "features": fs_name,
                         **evaluate(test, pred)})
            models[(test_name, train_name, fs_name)] = (model, cols, test, pred)
            print("  done", test_name, train_name, fs_name, flush=True)

    metrics = pd.DataFrame(rows)
    metrics.to_csv(RESULTS / "change_metrics.csv", index=False)
    with pd.option_context("display.width", 220, "display.float_format", "{:.3f}".format):
        print(metrics.to_string(index=False))

    # confusion matrices on the Italian test winter
    tend = it_test.tendency_prev.fillna(0).astype(int).to_numpy()
    panels = [("Forecaster's tendency (baseline)", tend)]
    panels += [(f"Trained on {t}\n{f}", models[("Italy", t, f)][3]) for t, f in [
        ("France only", "extended"), ("France only", "extended+tendency"),
        ("Italy only", "extended+tendency"), ("France + Italy", "extended+tendency"),
        (f"France + Italy (x{IT_WEIGHT:g})", "extended+tendency")]]
    fig, axes = plt.subplots(2, 3, figsize=(12, 7.5))
    for ax, (title, pred) in zip(axes.ravel(), panels):
        cm = confusion_matrix(it_test.change, pred, labels=CLASSES)
        share = cm / cm.sum(axis=1, keepdims=True).clip(min=1)
        ax.imshow(share, cmap="Blues", vmin=0, vmax=1)
        for i in range(3):
            for j in range(3):
                ax.text(j, i, f"{cm[i, j]}\n{share[i, j]:.0%}", ha="center", va="center", fontsize=9,
                        color="white" if share[i, j] > 0.5 else "black")
        ax.set_xticks(range(3), NAMES)
        ax.set_yticks(range(3), NAMES)
        ax.set_title(title, fontsize=10)
        ax.set_xlabel("Predicted change")
        ax.set_ylabel("Actual change")
    fig.suptitle(f"Change of danger level vs the day before, Italian test winter {TEST_SEASON}")
    fig.tight_layout()
    fig.savefig(RESULTS / "change_confusion.png", dpi=150)

    # which inputs matter (permutation importance on the Italian test winter)
    imp_rows = []
    for fs_name in ("extended", "extended+tendency"):
        model, cols, test, _ = models[("Italy", "France only", fs_name)]
        imp = permutation_importance(model, test[cols], test.change, scoring="f1_macro",
                                     n_repeats=3, random_state=0, n_jobs=1)
        imp_rows += [{"features": fs_name, "feature": c, "importance": m, "std": s}
                     for c, m, s in zip(cols, imp.importances_mean, imp.importances_std)]
    imp = pd.DataFrame(imp_rows).sort_values(["features", "importance"], ascending=[True, False])
    imp.to_csv(RESULTS / "change_importance.csv", index=False)
    print(imp.groupby("features").head(8).to_string(index=False))


if __name__ == "__main__":
    sys.exit(main())
