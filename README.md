# Avalanche danger and snow quality in the Italian western Alps

Course project for Web & Data Science (Politecnico di Milano, 2026-27). The project idea is described in [project_idea.md](project_idea.md).

This repository currently covers the first part: predicting the avalanche danger level, testing whether a model trained on French bulletins works in Italy, and extending the prediction 1 to 3 days beyond the last published bulletin.

## Setup

Requires [conda](https://docs.conda.io/). From the repository root:

```
conda env create -f environment.yml
conda activate avalanche
```

## Reproducing the results

Run the scripts in this order. Every download script skips files that are already present, so it can be interrupted and re-run.

| Step | Command | What it does | Time |
|---|---|---|---|
| 1 | `python src/download_bra.py` | French bulletins (Météo-France BRA), Alpine massifs, winters from 2016. About 56,500 XML files, 750 MB | about 1 hour |
| 2 | `python src/download_aineva.py` | Italian bulletins (AINEVA), from November 2024, and the micro-region boundaries of Piemonte and Valle d'Aosta | 2 minutes |
| 3 | `python src/download_weather.py` | Daily weather from Open-Meteo for each zone and winter. Run after steps 1 and 2 | about 35 minutes (paced for the free API limits) |
| 4 | `python src/build_dataset.py` | Parses everything into `data/processed/dataset.parquet`, one row per zone and day | a few minutes |
| 5 | `python src/train_danger.py` | Trains and evaluates the danger level models, writes tables and figures to `results/` | 10 to 20 minutes |
| 6 | `python src/train_change.py` | Tunes, trains and evaluates the level-change models | 10 to 20 minutes |
| 7 | `python src/download_forecasts.py` | Archived weather forecasts (Open-Meteo Previous Runs API), leads 1 to 4 days, Italian zones, winters 2024/25 and 2025/26. Can run as several copies: `python src/download_forecasts.py 0 3`, `... 1 3`, `... 2 3` | about 40 minutes with three copies |
| 8 | `python src/train_horizon.py` | Third experiment: danger level 1 to 3 days after the last bulletin | about 20 minutes |
| 9 | `python src/make_figures.py` | Presentation figures in `results/figures/` | under a minute |
| 10 | `python src/download_gulliver.py` | Gulliver ski touring trip reports since October 2024 and all ski touring routes, through the site's JSON endpoints, one request every 5 seconds | about 1 hour |
| 11 | `python src/build_gulliver.py` | Reports and routes as tables; every route placed in a bulletin zone from its coordinates | under a minute |

The `data/` folder is not in the repository: it is re-created by the scripts.

## Data

| Source | Licence and access | Coverage used |
|---|---|---|
| [Météo-France BRA archive](https://www.data.gouv.fr/datasets/archive-des-bulletins-avalanches) | Licence Ouverte 2.0 | 23 Alpine massifs, winters 2016/17 to 2025/26 |
| [AINEVA bulletins](https://bollettini.aineva.it/more/open-data) | Open data, CAAML v6 JSON | 40 micro-regions of Piemonte (IT-21) and Valle d'Aosta (IT-23), winters 2024/25 and 2025/26 |
| [EAWS micro-region boundaries](https://regions.avalanches.org) | Open | Same 40 micro-regions |
| [Gulliver](https://www.gulliver.it) trip reports and routes | Downloaded with the site's permission, on condition of not overloading it. Report texts are not republished | Ski touring reports since October 2024; all ski touring routes |
| [Open-Meteo historical weather API](https://open-meteo.com/en/docs/historical-weather-api) | Free for non-commercial use, no key | One point per zone at its centre, temperatures adjusted to 2000 m, 1 October to 31 May |

The merged dataset has 51,148 zone-days: 38,207 French and 12,941 Italian.

## Task and method

- **Target:** the highest danger level (1 to 5) published for a zone on a given day.
- **Inputs:** weather up to and including that day (snowfall, rain, temperature, wind, radiation, and their sums over the previous 3 and 7 days), with or without the danger levels of the three previous days. Only inputs available in both countries are used.
- **Model:** gradient boosted trees (`HistGradientBoostingClassifier`), fixed hyper-parameters, no tuning.
- **Split:** by winter. The test set is winter 2025/26; every model is trained only on earlier winters.
- **Baselines:** the same level as the day before (persistence), and the most frequent level.

## Results on the Italian test winter 2025/26

6,321 zone-days. On 1,228 of them the level differs from the day before.

| Model | Accuracy | Macro-F1 | Accuracy on days when the level changes |
|---|---|---|---|
| Most frequent level | 0.530 | 0.139 | 0.403 |
| Persistence | 0.802 | 0.602 | 0 (by definition) |
| Weather only, trained on France | 0.617 | 0.399 | 0.511 |
| Weather only, trained on Italy | 0.568 | 0.369 | 0.524 |
| Weather only, trained on France + Italy | 0.603 | 0.413 | 0.532 |
| Weather + previous levels, trained on France | 0.805 | 0.605 | 0.323 |
| Weather + previous levels, trained on Italy | 0.760 | 0.505 | 0.340 |
| Weather + previous levels, trained on France + Italy | 0.804 | 0.604 | 0.309 |

For reference, the model with weather and previous levels trained on France reaches 0.797 accuracy on the French test winter, where persistence reaches 0.786.

Main observations:

- **The transfer works.** The model trained only on France does better in Italy than the model trained on the single Italian winter available, and about as well as it does in France.
- **Persistence is hard to beat.** The level changes on about one day in five, so repeating yesterday's level is already right 80% of the time. The full model matches it overall and adds value only on the days when the level changes.
- **The French weather-only model rates Italy too high.** It predicts level 2 for most Italian level 1 days and level 3 for a quarter of the level 2 days (see `results/danger_confusion.png`).
- **Most useful inputs:** yesterday's level, then snowfall over the last 1 to 7 days and wind gusts (`results/danger_importance.csv`).

## Second experiment: does the level go down, stay or go up?

`python src/train_change.py` predicts the change of level compared with the day before. Persistence is useless here by construction, so a second baseline is added: the tendency the forecaster announced in the bulletin of the day before.

- **Extra inputs:** a wind transport proxy (fresh snow times gusts), snow and temperature over 14 and 30 days, cold dry days in the last three weeks, yesterday's level in the three nearest zones ("extended"), and the forecaster's tendency ("extended+tendency"). The tendency exists in the French files only from winter 2023/24.
- **Tuning:** learning rate, tree size and class weighting were chosen on French winters only (validation on 2022/23, 2023/24 and 2024/25, training on the earlier ones). Balanced class weights were selected; mean validation macro-F1 went from 0.564 to 0.595.

Results on the Italian test winter 2025/26 (6,278 zone-days: 10% down, 80% same, 9% up):

| Model | Macro-F1 | Accuracy | Recall up | Precision up | Recall down | Precision down |
|---|---|---|---|---|---|---|
| Persistence | 0.297 | 0.804 | 0 | 0 | 0 | 0 |
| Forecaster's tendency | 0.589 | 0.756 | 0.643 | 0.469 | 0.437 | 0.340 |
| France only, base inputs | 0.598 | 0.724 | 0.643 | 0.481 | 0.654 | 0.320 |
| France only, extended | 0.594 | 0.722 | 0.660 | 0.481 | 0.625 | 0.312 |
| France only, extended+tendency | 0.622 | 0.738 | 0.797 | 0.473 | 0.644 | 0.346 |
| Italy only, extended+tendency | 0.589 | 0.785 | 0.397 | 0.590 | 0.481 | 0.382 |
| France + Italy, extended+tendency | 0.631 | 0.756 | 0.693 | 0.554 | 0.623 | 0.339 |
| France + Italy with Italian rows weighted x5, extended+tendency | 0.634 | 0.769 | 0.634 | 0.591 | 0.599 | 0.348 |

"Base inputs" are those of the first experiment. All rows are in `results/change_metrics.csv`.

Main observations:

- **Weather and past levels alone match the forecaster's announced tendency** in Italy (macro-F1 about 0.60 against 0.59); adding the tendency as an input gives the best models (0.62 to 0.63).
- **The new weather inputs do not help in Italy** (0.598 to 0.594) and help a little in France (0.582 to 0.602).
- **In France the forecaster's tendency beats every model** (macro-F1 0.733 against 0.692 for the best one). French forecasters announce changes more reliably than the Italian bulletins do: when they announce an increase they are right 84% of the time, against 47% in Italy.
- **The models call too many changes.** Decreases are the weak point: precision stays around 0.35, so two announced decreases out of three do not happen. This is why accuracy stays below persistence.

## Third experiment: the level beyond the bulletin

The official bulletin already gives tomorrow's level, so predicting it is of little practical use. No one publishes a level for the days after: that is where a model can add information. `python src/train_horizon.py` predicts the level 1, 2 and 3 days after the last published bulletin.

- **Timeline.** On day D, in the afternoon, the bulletin for D+1 is published. At that moment the known inputs are: the levels up to D+1, the tendency announced for D+2, the observed weather up to D and the weather forecast for the next days. The targets are D+2, D+3 and D+4 (horizons +1, +2, +3). At +1 the bulletin gives a tendency but no level; at +2 and +3 there is no official information.
- **Weather, three scenarios.** *No forecast*: the model only sees the weather up to D. *Real forecast*: the forecast Open-Meteo actually issued on D, fed to a model trained on observed weather; this is what would have happened in real use. *Perfect forecast*: the observed weather of the target days, an upper bound.
- **Forecast correction.** Forecasts at 2000 m are about 2 °C warmer than the archive weather the models are trained on, and their wind gusts are weaker. Offsets (temperatures) and ratios (precipitation, wind, radiation) are measured per zone and lead time on winter 2024/25 and applied to 2025/26. The mean absolute error of the temperature forecast drops from 2.2-2.4 °C to about 1.5 °C (`results/horizon_forecast_check.csv`).
- **Training:** French winters up to 2024/25 and the Italian winter 2024/25, same fixed hyper-parameters as the first experiment. **Test:** Italian winter 2025/26, about 6,200 zone-days per horizon.
- **Baselines:** the last published level, and the last level moved by the announced tendency.

| Method | Accuracy +1 | +2 | +3 | Rises caught +1 | +2 | +3 |
|---|---|---|---|---|---|---|
| Last published level | 0.804 | 0.686 | 0.611 | 0 | 0 | 0 |
| Last level + announced tendency | 0.747 | 0.664 | 0.571 | 0.643 | 0.458 | 0.350 |
| Model, no forecast | 0.794 | 0.677 | 0.591 | 0.379 | 0.205 | 0.242 |
| Model, real forecast, uncorrected | 0.796 | 0.676 | 0.617 | 0.402 | 0.435 | 0.455 |
| **Model, real forecast (corrected)** | **0.819** | **0.714** | **0.655** | 0.450 | 0.516 | 0.519 |
| Model, perfect forecast (upper bound) | 0.827 | 0.726 | 0.684 | 0.474 | 0.542 | 0.576 |

"Rises caught" is the share of days on which the level goes above the last bulletin that the method predicts as a rise. When the realistic model predicts a rise, it is right 66% (+1), 70% (+2) and 74% (+3) of the time. All rows are in `results/horizon_metrics.csv`, the figure is `results/figures/8_horizon.png`.

Main observations:

- **The weather forecast is what makes the difference.** Without it, the model is no better than repeating the last level. With it, the model is 1.4, 2.8 and 4.3 points more accurate than the last level at +1, +2, +3, and the gain grows with the horizon.
- **The gain is uncertain on one winter.** With a bootstrap over days, the 95% intervals of the accuracy gain include zero at every horizon. The reduction of the mean absolute error is clearer: 0.055 levels at +2 (interval 0.007 to 0.109) and 0.088 at +3 (0.027 to 0.154) (`results/horizon_bootstrap.csv`).
- **The real value is on the rises.** Repeating the last level never announces a rise. The model catches about half of them at +2 and +3, more than the forecaster's tendency carried forward, and with fewer false alarms (precision 0.66 to 0.74 against about 0.50). At +1 the announced tendency still catches more rises (64%), at the price of more false alarms.
- **Correcting the forecasts matters.** Without the correction the realistic model loses 2 to 4 points of accuracy, probably because the warm bias turns forecast snow into rain in the inputs (snow is counted when the mean temperature is at most 1 °C).
- **Real forecasts are close to perfect ones.** The realistic model stays within 1 to 3 points of the upper bound: most of the error comes from the danger model, not from the weather forecast.

## Web app: where to ski tour today or tomorrow

A static page (`web/`) ranks the Gulliver ski touring routes of Piemonte and Valle d'Aosta for today, tomorrow and the day after. The plan is in [PIANO_APP.md](PIANO_APP.md), the data format in [web/data/README.md](web/data/README.md).

```
python src/train_snow.py        # snow quality model, results/snow_metrics.csv, models/snow_model.joblib
python src/train_app_danger.py  # danger models used when no bulletin is out yet (a few minutes)
python src/app_update.py        # live bulletin, weather and latest reports -> web/data/*.json (about 1 minute)
python src/app_serve.py         # http://localhost:8000, runs the update first if the data are old
python src/backtest_ranking.py  # ranking evaluation on winter 2025/26, results/ranking_metrics.csv
```

- **Danger is a filter, not a score.** The user chooses the highest accepted level; each route gets the level of the bulletin at its elevations and a flag when its aspect and elevation fall inside an avalanche problem. When tomorrow's bulletin is not out yet, the level is estimated with the model of the third experiment, never below the last published level, and shown as an estimate.
- **Score:** 0.6 snow quality + 0.25 weather of the day + 0.15 snow cover at the start; crowding is added or subtracted on request. The weights are set by hand and can be changed in the page.
- **Snow quality** blends a model of the star rating (weather of the previous days, aspect, elevation) with the reports of the last 10 days on nearby, similar routes.

Results on winter 2025/26 (model trained on 2024/25):

| | Model | Baseline |
|---|---|---|
| Star rating, mean absolute error | 0.695 | 0.741 (training mean) |
| Snow type, 5 families, accuracy | 0.45 | 0.28 (most frequent) |
| Ranking within a day, precision@3 | 0.58 (model + recent reports) | 0.52 (random) |

The gain is real but small. The most useful input of the snow model is the solar radiation of the day itself: people give more stars on sunny days, so the snow score partly repeats the weather score.

## Limitations

- In the first two experiments the weather of the target day is the observed one, which amounts to assuming a perfect weather forecast. The third experiment also uses the forecasts actually issued, but only for the Italian zones.
- Archived forecasts come from Open-Meteo's "best match" model mix, which may change between winters; the correction measured on 2024/25 assumes it does not change much.
- The Italian test set is a single winter.
- The danger level is a forecaster's judgement, and the French and Italian services may rate the same conditions differently.
- The French massif Haut-Var Haut-Verdon is missing from the archive in the first two winters, and the French winter 2019/20 has fewer bulletins than the others.
- One weather point per zone at a fixed elevation is a coarse description of a mountain area.

## Files

```
src/common.py            paths and HTTP helpers
src/download_bra.py      French bulletins
src/download_aineva.py   Italian bulletins and zone boundaries
src/download_weather.py  Open-Meteo weather
src/download_forecasts.py archived Open-Meteo forecasts for the Italian zones
src/build_dataset.py     parsing, feature construction, merged table
src/train_danger.py      first experiment: danger level
src/train_change.py      second experiment: change of level, with tuning
src/train_horizon.py     third experiment: level 1 to 3 days beyond the last bulletin
src/download_gulliver.py Gulliver trip reports and routes (with permission, rate limited)
src/build_gulliver.py    Gulliver tables, routes placed in bulletin zones
src/make_figures.py      presentation figures (map, data overview, results)
results/                 metrics, predictions, confusion matrices, feature importance
```
