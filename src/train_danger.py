"""Train and evaluate the avalanche danger level models (research questions 1 and 2).

Task: predict the danger level valid on a day from the weather up to that day and, optionally,
the danger levels of the previous days.

Experiments
  Italy test set  (Piemonte + Valle d'Aosta, winter 2025/26):
    - trained on France only   (winters up to 2024/25)
    - trained on Italy only    (winter 2024/25)
    - trained on France + Italy
  France test set (winter 2025/26), trained on France up to 2024/25: in-domain reference.
Each is run with two feature sets (weather only, weather + previous danger levels) and compared
with the persistence baseline (same level as the day before).

Train and test are split by winter, never at random: consecutive days are nearly identical, so a
random split would put near-copies of the test days in the training set. Hyper-parameters are fixed
in advance, so no validation set is used.

Outputs in results/: danger_metrics.csv, danger_predictions.parquet, danger_confusion.png,
danger_importance.csv
"""
from __future__ import annotations

import sys

import matplotlib
import numpy as np
import pandas as pd

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.inspection import permutation_importance
from sklearn.metrics import accuracy_score, balanced_accuracy_score, confusion_matrix, f1_score

from common import PROCESSED, RESULTS

TEST_SEASON = "2025/26"
LABELS = [1, 2, 3, 4, 5]
LAG_FEATURES = ["danger_lag1", "danger_lag2", "danger_lag3", "danger_mean_3d", "danger_trend"]
NOT_FEATURES = {"zone_id", "date", "country", "season", "danger", "danger_low_elev", "danger_high_elev",
                # inputs added later and used only by train_change.py
                "drift", "drift_3d", "snow_14d", "snow_30d", "t_mean_14d", "cold_dry_21d",
                "neigh_lag1", "neigh_diff", "tendency_prev"}


def make_model() -> HistGradientBoostingClassifier:
    """Fixed, untuned settings; train_horizon.make_model uses the same ones."""
    return HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=31,
                                          l2_regularization=1.0, random_state=0)


def evaluate(y: pd.Series, pred: np.ndarray, lag1: pd.Series) -> dict:
    """Overall metrics, plus accuracy split by whether the level differs from the day before.

    Macro-F1 is averaged over the levels present in the test set, so that the rare levels 4 and 5
    weigh as much as the common ones.
    """
    y, pred = y.to_numpy(), np.asarray(pred)
    known = lag1.notna().to_numpy()
    changed = known & (y != lag1.to_numpy())
    return {
        "n": len(y),
        "accuracy": accuracy_score(y, pred),
        "macro_f1": f1_score(y, pred, labels=sorted(set(y)), average="macro", zero_division=0),
        "balanced_acc": balanced_accuracy_score(y, pred),
        "within_1": float(np.mean(np.abs(y - pred) <= 1)),
        "n_change_days": int(changed.sum()),
        # days on which the level differs from the day before: persistence is wrong by definition
        "acc_change_days": accuracy_score(y[changed], pred[changed]) if changed.any() else np.nan,
        "acc_stable_days": accuracy_score(y[known & ~changed], pred[known & ~changed]),
    }


def main() -> None:
    RESULTS.mkdir(exist_ok=True)
    df = pd.read_parquet(PROCESSED / "dataset.parquet")
    weather = [c for c in df.columns if c not in NOT_FEATURES and c not in LAG_FEATURES]
    feature_sets = {"weather": weather, "weather+lags": weather + LAG_FEATURES}

    # Seasons after the test winter, if already downloaded, are in neither set.
    fr, it = df[df.country == "FR"], df[df.country == "IT"]
    fr_train, fr_test = fr[fr.season < TEST_SEASON], fr[fr.season == TEST_SEASON]
    it_train, it_test = it[it.season < TEST_SEASON], it[it.season == TEST_SEASON]
    experiments = [
        ("Italy", "France only", fr_train, it_test),
        ("Italy", "Italy only", it_train, it_test),
        ("Italy", "France + Italy", pd.concat([fr_train, it_train]), it_test),
        ("France", "France only", fr_train, fr_test),
    ]
    for name, part in [("FR train", fr_train), ("FR test", fr_test), ("IT train", it_train), ("IT test", it_test)]:
        print(f"{name}: {len(part)} rows, seasons {sorted(part.season.unique())}")

    rows, preds, models = [], [], {}
    for test_name, test in [("Italy", it_test), ("France", fr_test)]:
        has_lag = test.danger_lag1.notna()
        # persistence falls back on the most frequent level when there was no bulletin the day before
        pers = test.danger_lag1.fillna(test.danger.mode()[0]).astype(int)
        rows.append({"test_set": test_name, "train_set": "-", "features": "persistence",
                     **evaluate(test.danger, pers, test.danger_lag1)})
        majority = np.full(len(test), test.danger.mode()[0])
        rows.append({"test_set": test_name, "train_set": "-", "features": "most frequent level",
                     **evaluate(test.danger, majority, test.danger_lag1)})
        print(f"{test_name}: {has_lag.mean():.1%} of test days have a bulletin the day before")

    for test_name, train_name, train, test in experiments:
        for fs_name, cols in feature_sets.items():
            model = make_model().fit(train[cols], train.danger)
            pred = model.predict(test[cols])
            rows.append({"test_set": test_name, "train_set": train_name, "features": fs_name,
                         **evaluate(test.danger, pred, test.danger_lag1)})
            preds.append(test[["zone_id", "date", "danger", "danger_lag1"]].assign(
                test_set=test_name, train_set=train_name, features=fs_name, pred=pred))
            models[(test_name, train_name, fs_name)] = (model, cols, test)

    metrics = pd.DataFrame(rows)
    metrics.to_csv(RESULTS / "danger_metrics.csv", index=False)
    pd.concat(preds).to_parquet(RESULTS / "danger_predictions.parquet", index=False)
    with pd.option_context("display.width", 200, "display.float_format", "{:.3f}".format):
        print(metrics.to_string(index=False))

    # confusion matrices on the Italian test set (rows: true level, columns: predicted level)
    shown = [("France only", "weather"), ("Italy only", "weather"), ("France + Italy", "weather"),
             ("France only", "weather+lags"), ("Italy only", "weather+lags"), ("France + Italy", "weather+lags")]
    fig, axes = plt.subplots(2, 3, figsize=(13, 8))
    for ax, (train_name, fs_name) in zip(axes.ravel(), shown):
        model, cols, test = models[("Italy", train_name, fs_name)]
        cm = confusion_matrix(test.danger, model.predict(test[cols]), labels=LABELS)
        share = cm / cm.sum(axis=1, keepdims=True).clip(min=1)
        ax.imshow(share, cmap="Blues", vmin=0, vmax=1)
        for i in range(5):
            for j in range(5):
                if cm[i, j]:
                    ax.text(j, i, cm[i, j], ha="center", va="center", fontsize=9,
                            color="white" if share[i, j] > 0.5 else "black")
        ax.set_xticks(range(5), LABELS)
        ax.set_yticks(range(5), LABELS)
        ax.set_title(f"Trained on {train_name}\n{fs_name}", fontsize=10)
        ax.set_xlabel("Predicted level")
        ax.set_ylabel("Bulletin level")
    fig.suptitle(f"Danger level on the Italian test winter {TEST_SEASON} (counts; colour = share of the row)")
    fig.tight_layout()
    fig.savefig(RESULTS / "danger_confusion.png", dpi=150)

    # which inputs the transfer model relies on (permutation importance on the Italian test set)
    imp_rows = []
    for fs_name in feature_sets:
        model, cols, test = models[("Italy", "France only", fs_name)]
        imp = permutation_importance(model, test[cols], test.danger, scoring="f1_macro",
                                     n_repeats=5, random_state=0, n_jobs=1)
        imp_rows += [{"features": fs_name, "feature": c, "importance": m, "std": s}
                     for c, m, s in zip(cols, imp.importances_mean, imp.importances_std)]
    imp = pd.DataFrame(imp_rows).sort_values(["features", "importance"], ascending=[True, False])
    imp.to_csv(RESULTS / "danger_importance.csv", index=False)
    print(imp.groupby("features").head(8).to_string(index=False))


if __name__ == "__main__":
    sys.exit(main())
