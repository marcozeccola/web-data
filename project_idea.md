# Where to ski tour tomorrow? Predicting avalanche danger and snow quality in the Italian western Alps

Project idea for the Web & Data Science course, Politecnico di Milano, 2026-27.

## Summary

We build a system that, for each zone of the Italian western Alps, estimates how dangerous tomorrow will be and how good the snow will be, and ranks the zones where ski touring makes sense.

The danger model is trained on ten winters of French avalanche bulletins and tested on Italy, where open bulletins exist for only two winters. The snow quality model is trained on ratings that ski tourers leave in their online trip reports.

## Research questions

1. **Danger prediction.** How well can tomorrow's avalanche danger level be predicted from open weather data and the danger levels of the previous days? Does it beat the simple rule "tomorrow is the same as today"?
2. **Transfer across the border.** Does a model trained on French bulletins work on Italian zones? How does it compare with a model trained on the little Italian data available, and with one trained on both?
3. **Snow quality.** Can the rating ski tourers give to their trip be predicted from the weather of the previous days?
4. **Behaviour.** Do ski tourers go out less when the danger level is 3 or higher? Are the days with the best snow also the most dangerous ones?

## Data sources

All sources below were checked and can be downloaded, except where noted.

| Source | What it contains | Coverage | Access |
|---|---|---|---|
| AINEVA bulletins | Danger level, avalanche problems with elevation and aspects, forecaster text, tendency for the next day | About 118 micro-zones in seven Italian regions, from November 2024 (two full winters) | Open archive, one folder per day, JSON files (CAAML v6) at `bollettini.aineva.it/albina_files/` |
| Météo-France bulletins (BRA) | Danger level below and above an elevation threshold, critical aspects, next-day danger, text on stability and on snow quality | One file per massif per day, from March 2016 | Open licence, XML files at `files.data.gouv.fr/meteofrance/data/BULLETIN/BRA/` |
| Open-Meteo historical weather | Daily snowfall, temperature, wind, solar radiation for any point and elevation | Both countries, all years needed | Free API, no key |
| camptocamp trip reports | Date, location, overall condition rating, snow quality and quantity ratings, observed avalanche signs, free text | About 850 ski touring reports in Italy since November 2024; about 18,300 in the French Alps since December 2018 | Open API, no key. Some reports are licensed CC BY-NC-ND |
| Gulliver trip reports | Date, route with coordinates, author, 1 to 5 star rating, free text | Strong on Piemonte and Valle d'Aosta. One route page alone holds 535 reports. Total volume not measured yet | Scraping. The site allows use of its content only with permission, which we have requested |

Trentino-Alto Adige has a longer open bulletin archive (eight winters on avalanche.report), but almost no trip reports, so it is outside the scope.

## Scope

- **Target area:** Piemonte and Valle d'Aosta, which border the French massifs.
- **Training area for danger:** the French Alpine massifs.
- **Period:** French bulletins from 2016; Italian bulletins and trip reports for winters 2024/25 and 2025/26.
- **Activity:** ski touring.

## Method

### 1. Data collection and integration
- Download bulletins, weather and trip reports with scripts.
- Build one table with a row per zone and day: danger level, weather of that day and of the previous days, number of trip reports and their ratings.
- Assign each trip report to a bulletin zone using its coordinates and the zone boundaries.

### 2. Exploratory analysis
- Distribution of danger levels by season, zone and month.
- Relationship between weather variables and danger level, with statistical tests and effect sizes.
- Comparison of the danger levels given on the same day by French and Italian forecasters in neighbouring zones across the border (Mont Blanc and Valle d'Aosta, Queyras and Alpi Cozie, Mercantour and Alpi Marittime). This measures how much the two services differ.

### 3. Danger model
- Classification of the next-day danger level.
- Inputs: weather features (recent snowfall, wind, temperature, days since last snowfall) and danger levels of the previous days. Only inputs available in both countries are used.
- Three versions, all tested on the Italian winter 2025/26: trained on France only, trained on Italy only (winter 2024/25), trained on both.
- Baseline: tomorrow equals today.

### 4. Snow quality model
- Prediction of the rating given by ski tourers, from the weather of the previous days.
- If structured ratings are too few, labels are extracted from the report text ("polvere", "crosta", "trasformata") with a language model, and a sample is checked by hand.

### 5. Ranking
- For a given day, zones below the danger level chosen by the user are ordered by expected snow quality.
- Danger is a filter, not a score that good snow can compensate for.

### 6. Behaviour analysis
- Regression of the daily number of trip reports on the danger level, controlling for weekend, weather and fresh snow.

## Evaluation

- **Danger model:** macro-F1 and confusion matrix, because levels 4 and 5 are rare and accuracy would hide errors on them. Train and test are split by season, never at random, because consecutive days are very similar.
- **Snow quality model:** error on the predicted rating, compared with always predicting the average.
- **Ranking:** precision@k and nDCG: are the recommended zones the ones where people then reported good snow?
- **Error analysis:** where the danger model disagrees with forecasters, by zone, month and avalanche problem.

## Link to the course topics

| Course topic | Where it appears |
|---|---|
| Data collection | APIs for bulletins, weather and camptocamp; scraping for Gulliver |
| Exploratory data analysis and statistical testing | Distributions, correlations, tests with effect size |
| Computational social science | Classification, regression with controls, trip reports as digital traces of behaviour |
| Information retrieval | Ranking of zones and ranking metrics |
| LLMs | Extraction of snow labels from report text, with manual validation |
| Data visualization | Figures in the report and the map on the website |

## Deliverables

- Technical report, 6 to 8 pages.
- AI-use and error-analysis document.
- Public GitHub repository with code and instructions to download the data. Trip report texts are not republished.
- Optional website: a map where the user picks a day and sees zones coloured by danger and expected snow quality.
- Final presentation on 17 December.

## Limitations

- **Two Italian winters only.** The Italian test set is a single season, so results may not hold in a different kind of winter.
- **The danger level is a human judgement.** It is not a physical measurement, and French and Italian forecasters may rate the same conditions differently. Part of the transfer error comes from this.
- **Different climate.** The Italian side gets its snow from different weather patterns than the French side, so some Italian situations are rare in the training data.
- **Biased trip reports.** People mostly go out and write when conditions are good, so reports overestimate snow quality and say little about bad days.
- **Regional scale.** A bulletin describes a zone, not a slope. The tool helps choose an area and does not replace the official bulletin or decisions on the terrain.

## Open points

- Permission from Gulliver. If it does not arrive in time, the fallback is camptocamp only (Valle d'Aosta has the most Italian reports), or doing the snow quality part on the French Alps.
- How to download the full text of Gulliver reports, and how many there are in total.
- How often the camptocamp rating fields are filled in: the first check was on a small sample (100 reports for the overall rating, 15 for snow quality).

## Related work

- Pérez-Guillén et al. (2022), random forest prediction of the Swiss danger level from weather and snowpack data. Our work differs in the cross-border transfer and in the snow quality and behaviour parts.
- Skitourenguru, which rates avalanche risk on single routes. We work at regional scale and add snow quality.
