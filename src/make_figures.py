"""Presentation figures, built from the processed dataset and the files in results/.

Run after train_danger.py and train_change.py. Outputs in results/figures/:
  1_study_area.png        the French training massifs and the Italian test zones
  2_data_overview.png     zone-days per winter and distribution of the danger levels
  3_level_models.png      first experiment: accuracy overall and on the days the level changes
  4_change_models.png     second experiment: macro-F1 against the two baselines
  5_forecaster_tendency.png  how often an announced change happens, France vs Italy
  6_importance.png        most useful inputs of the change model
  7_timeline.png          one Italian zone over the test winter: bulletin vs model
  8_horizon.png           third experiment: level 1 to 3 days beyond the last bulletin
                          (`python src/make_figures.py horizon` draws only this one)
"""
from __future__ import annotations

import json
import sys

import matplotlib
import numpy as np
import pandas as pd

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Patch

from common import PROCESSED, RAW, RESULTS

OUT = RESULTS / "figures"
TEST_SEASON = "2025/26"
TIMELINE_ZONE = "IT-21-TO-03"

# palette shared by all figures
SURFACE, INK, INK2, GRID, AXIS = "#fcfcfb", "#0b0b0b", "#52514e", "#e1e0d9", "#c3c2b7"
FR, IT, BOTH, BASE = "#2a78d6", "#eb6834", "#1baf7a", "#b4b2aa"  # France, Italy, France + Italy, baselines

plt.rcParams.update({
    "figure.facecolor": SURFACE, "axes.facecolor": SURFACE, "savefig.facecolor": SURFACE,
    "font.family": ["Segoe UI", "DejaVu Sans"], "font.size": 12,
    "text.color": INK, "axes.labelcolor": INK2, "xtick.color": INK2, "ytick.color": INK2,
    "axes.edgecolor": AXIS, "axes.spines.top": False, "axes.spines.right": False,
    "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.8, "axes.axisbelow": True,
    "axes.titlesize": 13, "axes.titleweight": "bold", "axes.titlelocation": "left",
    "legend.frameon": False,
})


def save(fig, name: str) -> None:
    """Write the figure to results/figures/ and free it."""
    fig.savefig(OUT / name, dpi=200, bbox_inches="tight", pad_inches=0.25)
    plt.close(fig)
    print("wrote", name)


def title(fig, text: str, sub: str = "") -> None:
    """Left-aligned title with an optional subtitle, above the axes."""
    fig.suptitle(text, x=0.01, y=1.0, ha="left", va="bottom", fontsize=16, fontweight="bold")
    if sub:
        fig.text(0.01, 0.985, sub, ha="left", va="top", fontsize=11.5, color=INK2)


def hbars(ax, labels, values, colors, fmt="{:.2f}", xlim=None) -> None:
    """Horizontal bars, first label on top, each with its value written at the end of the bar."""
    y = np.arange(len(labels))[::-1]
    ax.barh(y, values, height=0.62, color=colors)
    ax.set_yticks(y, labels)
    ax.grid(axis="y", visible=False)
    ax.tick_params(length=0)
    ax.spines["left"].set_visible(False)
    if xlim:
        ax.set_xlim(*xlim)
    pad = (ax.get_xlim()[1] - ax.get_xlim()[0]) * 0.012
    for yi, v in zip(y, values):
        ax.text(v + pad, yi, fmt.format(v), va="center", ha="left", fontsize=11, color=INK)


def rings(geometry: dict) -> list[np.ndarray]:
    """Outer rings (lon, lat) of a GeoJSON Polygon or MultiPolygon."""
    polys = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
    return [np.asarray(p[0])[:, :2] for p in polys]


def study_area(zones: pd.DataFrame) -> None:
    fig, ax = plt.subplots(figsize=(8.5, 8.5))
    used = set(zones.zone_id)
    shapes = []
    for f in json.loads((RAW / "massifs_fr.geojson").read_text(encoding="utf-8"))["features"]:
        if f["properties"]["code"] <= 23:
            shapes.append((FR, f["geometry"]))
    for reg in ("IT-21", "IT-23"):
        for f in json.loads((RAW / f"regions_{reg}.geojson").read_text(encoding="utf-8"))["features"]:
            if f["properties"]["id"] in used:
                shapes.append((IT, f["geometry"]))
    for color, geom in shapes:
        for r in rings(geom):
            ax.fill(r[:, 0], r[:, 1], facecolor=color, alpha=0.55, edgecolor=SURFACE, linewidth=1.2)
    ax.scatter(zones.lon, zones.lat, s=9, color=INK, zorder=3)
    ax.set_aspect(1 / np.cos(np.deg2rad(45.3)))  # equal km in both directions at the area's latitude
    ax.grid(False)
    ax.set_xlabel("Longitude (°E)")
    ax.set_ylabel("Latitude (°N)")
    n_fr, n_it = (zones.country == "FR").sum(), (zones.country == "IT").sum()
    ax.legend(handles=[
        Patch(facecolor=FR, alpha=0.55,
              label=f"France: {n_fr} massifs, winters 2016/17 to 2025/26 (training)"),
        Patch(facecolor=IT, alpha=0.55,
              label=f"Italy: {n_it} zones of Piemonte and Valle d'Aosta,\n2024/25 and 2025/26 (test)"),
        plt.Line2D([], [], marker="o", color=INK, linestyle="", markersize=4,
                   label="Weather point (one per zone, at 2000 m)"),
    ], loc="lower left", bbox_to_anchor=(0.0, -0.3), fontsize=11)
    title(fig, "Study area", "Avalanche bulletin zones on the two sides of the western Alps")
    save(fig, "1_study_area.png")


def data_overview(df: pd.DataFrame) -> None:
    fig, (a, b) = plt.subplots(1, 2, figsize=(13, 5), gridspec_kw={"width_ratios": [1.5, 1]})
    counts = df.groupby(["season", "country"]).size().unstack(fill_value=0)
    x, w = np.arange(len(counts)), 0.38
    a.bar(x - w / 2 - 0.01, counts["FR"], w, color=FR, label="France")
    a.bar(x + w / 2 + 0.01, counts["IT"], w, color=IT, label="Italy")
    a.set_xticks(x, counts.index, rotation=45, ha="right")
    a.set_ylabel("Zone-days")
    a.set_title("Bulletins per winter")
    a.grid(axis="x", visible=False)
    a.legend(loc="upper left")
    a.annotate("test\nwinter", (x[-1], counts.iloc[-1].max()), xytext=(0, 8), textcoords="offset points",
               ha="center", fontsize=10.5, color=INK2)

    share = df.groupby("country").danger.value_counts(normalize=True).unstack(fill_value=0) * 100
    x = np.arange(1, 6)
    for off, c, color in ((-1, "FR", FR), (1, "IT", IT)):
        vals = share.loc[c].reindex(x, fill_value=0)
        b.bar(x + off * (w / 2 + 0.01), vals, w, color=color)
        for xi, v in zip(x, vals):
            b.text(xi + off * (w / 2 + 0.01), v + 0.8, f"{v:.0f}" if v >= 1 else "<1", ha="center", fontsize=10)
    b.set_xticks(x)
    b.set_xlabel("Danger level")
    b.set_ylabel("Share of zone-days (%)")
    b.set_title("Published danger levels")
    b.grid(axis="x", visible=False)
    title(fig, f"The dataset: {len(df):,} zone-days".replace(",", " "),
          "One row per zone and day, with the bulletin's danger level and the weather up to that day")
    fig.tight_layout(rect=(0, 0, 1, 0.95))
    save(fig, "2_data_overview.png")


def level_models() -> None:
    m = pd.read_csv(RESULTS / "danger_metrics.csv")
    m = m[m.test_set == "Italy"].set_index(["train_set", "features"])
    rows = [
        ("Most frequent level", ("-", "most frequent level"), BASE),
        ("Same level as yesterday", ("-", "persistence"), BASE),
        ("Weather only, trained on France", ("France only", "weather"), FR),
        ("Weather only, trained on Italy", ("Italy only", "weather"), IT),
        ("Weather + past levels, trained on France", ("France only", "weather+lags"), FR),
        ("Weather + past levels, trained on Italy", ("Italy only", "weather+lags"), IT),
    ]
    labels, colors = [r[0] for r in rows], [r[2] for r in rows]
    fig, (a, b) = plt.subplots(1, 2, figsize=(13, 4.8), sharey=True)
    hbars(a, labels, [m.loc[r[1], "accuracy"] * 100 for r in rows], colors, "{:.0f}%", (0, 100))
    a.set_title("All days")
    a.set_xlabel("Accuracy (%)")
    hbars(b, labels, [m.loc[r[1], "acc_change_days"] * 100 for r in rows], colors, "{:.0f}%", (0, 100))
    n_change, n = int(m.n_change_days.iloc[0]), int(m.n.iloc[0])
    b.set_title(f"Only the days when the level changes ({n_change} of {n})")
    b.set_xlabel("Accuracy (%)")
    fig.legend(handles=[Patch(color=BASE, label="Baseline"), Patch(color=FR, label="Trained on France"),
                        Patch(color=IT, label="Trained on Italy (one winter)")],
               loc="lower center", ncol=3, bbox_to_anchor=(0.5, -0.07))
    title(fig, "Experiment 1: predicting the danger level in Italy",
          f"Italian test winter {TEST_SEASON}. Repeating yesterday's level is right 80% of the time, "
          "and never on the days that matter")
    fig.tight_layout(rect=(0, 0, 1, 0.94))
    save(fig, "3_level_models.png")


def change_models() -> None:
    m = pd.read_csv(RESULTS / "change_metrics.csv")
    m = m[m.test_set == "Italy"].set_index(["train_set", "features"])
    rows = [
        ("Same level as yesterday", ("-", "persistence"), BASE),
        ("Tendency announced in the bulletin", ("-", "forecaster's tendency"), BASE),
        ("Model trained on France, weather + past levels", ("France only", "base"), FR),
        ("Model trained on France, + announced tendency", ("France only", "extended+tendency"), FR),
        ("Model trained on Italy, + announced tendency", ("Italy only", "extended+tendency"), IT),
        ("Model trained on France + Italy, + announced tendency", ("France + Italy (x5)", "extended+tendency"), BOTH),
    ]
    fig, ax = plt.subplots(figsize=(11, 4.8))
    hbars(ax, [r[0] for r in rows], [m.loc[r[1], "macro_f1"] for r in rows], [r[2] for r in rows],
          "{:.2f}", (0, 0.8))
    ax.set_xlabel("Macro-F1 over the three classes (down, same, up)")
    fig.legend(handles=[Patch(color=BASE, label="Baseline"), Patch(color=FR, label="Trained on France"),
                        Patch(color=IT, label="Trained on Italy"), Patch(color=BOTH, label="Trained on both")],
               loc="lower center", ncol=4, bbox_to_anchor=(0.5, -0.08))
    title(fig, "Experiment 2: will the level go down, stay or go up?",
          f"Italian test winter {TEST_SEASON}, {int(m.n.iloc[0])} zone-days")
    fig.tight_layout(rect=(0, 0, 1, 0.94))
    save(fig, "4_change_models.png")


def forecaster_tendency() -> None:
    m = pd.read_csv(RESULTS / "change_metrics.csv")
    m = m[m.features == "forecaster's tendency"].set_index("test_set")
    fig, ax = plt.subplots(figsize=(8, 4.8))
    groups, w = ["Increase announced", "Decrease announced"], 0.36
    x = np.arange(2)
    for off, country, color in ((-1, "France", FR), (1, "Italy", IT)):
        vals = [m.loc[country, "precision_up"] * 100, m.loc[country, "precision_down"] * 100]
        ax.bar(x + off * (w / 2 + 0.01), vals, w, color=color, label=country)
        for xi, v in zip(x, vals):
            ax.text(xi + off * (w / 2 + 0.01), v + 1.5, f"{v:.0f}%", ha="center", fontsize=12)
    ax.set_xticks(x, groups)
    ax.set_ylim(0, 100)
    ax.set_ylabel("Announced changes that happen (%)")
    ax.grid(axis="x", visible=False)
    ax.tick_params(axis="x", length=0)
    ax.legend(loc="upper right")
    title(fig, "How often does an announced change happen?",
          f"Tendency published the day before against the level actually published, winter {TEST_SEASON}")
    fig.tight_layout(rect=(0, 0, 1, 0.94))
    save(fig, "5_forecaster_tendency.png")


# readable names of the model inputs
NICE = {
    "danger_lag1": "Yesterday's danger level", "tendency_prev": "Tendency announced yesterday",
    "snow_lag1": "Yesterday's snowfall", "day_of_season": "Day of the season",
    "neigh_lag1": "Yesterday's level in the nearest zones", "neigh_diff": "Difference from the nearest zones",
    "gust_max": "Wind gusts", "gust_max_3d": "Wind gusts, 3 days", "precip": "Precipitation", "snow": "Snowfall",
    "snow_3d": "Snowfall, 3 days", "snow_7d": "Snowfall, 7 days", "snow_14d": "Snowfall, 14 days",
    "snow_30d": "Snowfall, 30 days", "t_mean": "Mean temperature", "t_mean_3d": "Mean temperature, 3 days",
    "t_mean_7d": "Mean temperature, 7 days", "t_change_3d": "Temperature change over 3 days",
    "drift": "Snowfall x gusts (wind transport)", "drift_3d": "Snowfall x gusts, 3 days",
    "danger_mean_3d": "Mean level, last 3 days", "danger_trend": "Level trend, last 3 days",
    "danger_lag2": "Level two days ago", "danger_lag3": "Level three days ago", "radiation": "Solar radiation",
    "t_max": "Maximum temperature", "t_min": "Minimum temperature", "wind_max": "Wind speed",
    "snow_season": "Snowfall since the start of winter", "days_since_snow": "Days since the last snowfall",
    "rain_alt": "Rain at 2000 m", "pdd_3d": "Thaw (positive degree-days), 3 days",
}


def importance() -> None:
    imp = pd.read_csv(RESULTS / "change_importance.csv")
    imp = imp[imp.features == "extended+tendency"].nlargest(10, "importance")
    past = {"danger_lag1", "danger_lag2", "danger_lag3", "danger_mean_3d", "danger_trend", "tendency_prev",
            "neigh_lag1", "neigh_diff"}
    colors = [FR if f in past else IT for f in imp.feature]
    fig, ax = plt.subplots(figsize=(10, 5.2))
    hbars(ax, [NICE.get(f, f) for f in imp.feature], imp.importance.tolist(), colors, "{:.3f}")
    ax.set_xlim(0, imp.importance.max() * 1.12)
    ax.set_xlabel("Drop in macro-F1 when the input is shuffled")
    ax.legend(handles=[Patch(color=FR, label="From past bulletins"), Patch(color=IT, label="Weather and calendar")],
              loc="lower right")
    title(fig, "What the change model relies on",
          f"Permutation importance on the Italian test winter {TEST_SEASON}, model trained on France")
    fig.tight_layout(rect=(0, 0, 1, 0.94))
    save(fig, "6_importance.png")


def timeline() -> None:
    p = pd.read_parquet(RESULTS / "danger_predictions.parquet")
    p = p[(p.test_set == "Italy") & (p.train_set == "France only") & (p.features == "weather")
          & (p.zone_id == TIMELINE_ZONE)].sort_values("date")
    fig, ax = plt.subplots(figsize=(13, 4.6))
    ax.step(p.date, p.danger, where="mid", color=INK, linewidth=2, label="Published bulletin")
    # shifted up slightly so the two lines stay visible where they coincide
    ax.step(p.date, p.pred + 0.06, where="mid", color=FR, linewidth=2,
            label="Model trained on France, weather only")
    ax.set_yticks([1, 2, 3, 4, 5])
    ax.set_ylim(0.6, 5.2)
    ax.set_ylabel("Danger level")
    ax.grid(axis="x", visible=False)
    ax.legend(loc="upper right", ncol=2)
    agree = (p.danger == p.pred).mean()
    title(fig, f"One Italian zone over the winter {TEST_SEASON}: {TIMELINE_ZONE} (Piemonte)",
          f"The model has never seen an Italian bulletin and does not know yesterday's level. "
          f"Same level as the bulletin on {agree:.0%} of the days")
    fig.tight_layout(rect=(0, 0, 1, 0.94))
    save(fig, "7_timeline.png")


def horizon() -> None:
    path = RESULTS / "horizon_metrics.csv"
    if not path.exists():
        print("skipped 8_horizon.png: run train_horizon.py first")
        return
    m = pd.read_csv(path)
    lines = [
        ("last published level", "Last published level", BASE, "-", "o"),
        ("last level + announced tendency", "Last level + announced tendency", INK2, "--", "o"),
        ("model, no forecast", "Model, weather up to today only", BOTH, ":", "s"),
        ("model, real forecast", "Model, with the weather forecast of the day", BOTH, "-", "s"),
        ("model, perfect forecast", "Model, perfect forecast (upper bound)", FR, "--", "^"),
    ]
    hs = sorted(m.horizon.unique())
    fig, (a, b) = plt.subplots(1, 2, figsize=(13, 5.2))
    for key, label, color, ls, mk in lines:
        s = m[m.method == key].set_index("horizon").reindex(hs)
        if s.accuracy.isna().all():
            continue
        a.plot(hs, s.accuracy * 100, color=color, linestyle=ls, marker=mk, linewidth=2.2, label=label)
        b.plot(hs, s.rise_recall * 100, color=color, linestyle=ls, marker=mk, linewidth=2.2)
    ticks = [f"+{h} day{'s' if h > 1 else ''}\n({h + 1} days from today)" for h in hs]
    for ax in (a, b):
        ax.set_xticks(hs, ticks)
        ax.grid(axis="x", visible=False)
        ax.set_xlim(hs[0] - 0.3, hs[-1] + 0.3)
    a.set_ylabel("Accuracy (%)")
    a.set_title("Right level, all days")
    b.set_ylabel("Rises caught (%)")
    b.set_ylim(-3, 100)
    n_up = m[m.method == "last published level"].set_index("horizon").n_up
    b.set_title("Rises in danger that are announced")
    b.text(0.01, 0.97, "Days when the level goes above the last bulletin: "
           + ", ".join(f"{int(n_up[h])} at +{h}" for h in hs),
           transform=b.transAxes, ha="left", va="top", fontsize=10.5, color=INK2)
    fig.legend(loc="lower center", ncol=3, bbox_to_anchor=(0.5, -0.1), fontsize=11)
    n = int(round(m.n.mean(), -2))
    title(fig, "Experiment 3: the danger level beyond the bulletin",
          f"Italian test winter {TEST_SEASON}, about " + f"{n:,}".replace(",", " ") + " zone-days per horizon"
          + ". Horizon = days after the last published bulletin")
    fig.tight_layout(rect=(0, 0, 1, 0.94))
    save(fig, "8_horizon.png")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    if sys.argv[1:] == ["horizon"]:
        horizon()
        return
    df = pd.read_parquet(PROCESSED / "dataset.parquet")
    zones = pd.read_csv(PROCESSED / "zones.csv")
    study_area(zones[zones.zone_id.isin(df.zone_id.unique())])
    data_overview(df)
    level_models()
    change_models()
    forecaster_tendency()
    importance()
    timeline()
    horizon()


if __name__ == "__main__":
    sys.exit(main())
