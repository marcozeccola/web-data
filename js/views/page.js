// HTML of the page-level parts: day selector, danger-source status, data freshness, map legend, info dialog.

import {
  esc, isNum, n0, n2, pct, plural, DANGER, ICON, shortDay, dayMonth, longDay, dateTime, relativeDay, localISO,
} from '../format.js';

const AINEVA_LINK = '<a href="https://bollettini.aineva.it" target="_blank" rel="noopener">official AINEVA bulletin</a>';
const zones = (n) => plural(n, 'zone', 'zones');

/**
 * Where the danger of a day comes from. Counts come from meta.days, or from the zone objects once
 * the day file is loaded (they are the same unless the files were written by different runs).
 */
export function dangerSource(dayMeta, dayZones = null) {
  let official = dayMeta.official_zones || 0;
  let estimated = dayMeta.estimated_zones || 0;
  let missing = dayMeta.missing_zones || 0;
  let rough = dayMeta.estimated_methods?.weather_only || 0;
  if (dayZones) {
    official = estimated = missing = rough = 0;
    for (const z of Object.values(dayZones)) {
      if (!z?.danger) missing++;
      else if (!z.danger.estimated) official++;
      else { estimated++; if (z.danger.method === 'weather_only') rough++; }
    }
  }
  let kind;
  if (official > 0 && estimated === 0 && missing === 0) kind = 'official';
  else if (official > 0 && estimated > 0) kind = 'mixed';
  else if (estimated > 0) kind = 'estimate';
  else kind = 'missing';
  return { kind, official, estimated, missing, rough };
}

const SOURCE_TAG = { official: 'Bulletin', mixed: 'Bulletin + estimate', estimate: 'Estimate', missing: 'Danger n/a' };

export function dayTabs(days, selected) {
  return days.map((d, i) => {
    const { kind } = dangerSource(d);
    const name = d.date ? relativeDay(d.date) : ['Today', 'Tomorrow', 'Day after tomorrow'][i] ?? `Day ${i + 1}`;
    return `<button type="button" role="tab" class="day" data-day="${i}" aria-selected="${i === selected}" tabindex="${i === selected ? 0 : -1}">
      <span class="day-name">${esc(name)}</span>
      <span class="day-date">${esc(d.date ? shortDay(d.date) : '')}</span>
      <span class="day-src src-${kind}">${SOURCE_TAG[kind]}</span>
    </button>`;
  }).join('');
}

/**
 * Status strip under the day selector: official bulletin or model estimate, with the caveats that
 * matter for safety always visible and the method explanation folded away.
 */
export function dayStatus(dayMeta, dayZones, horizonAccuracy) {
  const src = dangerSource(dayMeta, dayZones);
  const all = Object.values(dayZones).filter((z) => z?.danger);
  const horizon = all.filter((z) => z.danger.estimated && z.danger.method === 'horizon');
  const when = dayMeta.date ? longDay(dayMeta.date) : 'this day';

  let title;
  if (src.kind === 'official') {
    const published = all.map((z) => z.danger.published).filter(Boolean).sort().at(-1);
    title = `<b>Danger from the ${AINEVA_LINK}</b>${published ? `, published ${esc(dateTime(published))}` : ''}.`;
  } else if (src.kind === 'mixed') {
    title = `<b>Official bulletin in ${zones(src.official)}, model estimate in ${zones(src.estimated)}.</b>`;
  } else if (src.kind === 'estimate') {
    title = `<b>Danger estimated by the model</b>: the bulletin for ${esc(when)} is not out yet.`;
  } else {
    title = `<b>Avalanche danger not available</b> for ${esc(when)}.`;
  }

  const warnings = [];
  if (src.rough) warnings.push(`No bulletin for over 7 days in ${zones(src.rough)}: rough estimate from the weather alone, right about 6 times out of 10.`);
  if (src.missing) warnings.push(`${zones(src.missing)} without danger data: their tours are hidden unless you turn on “Also show tours without danger data”.`);
  if (src.kind === 'official' && dayMeta.date && dayMeta.date < localISO(new Date())) warnings.push('This day has already passed.');

  let explain = '';
  if (horizon.length) {
    const horizons = [...new Set(horizon.map((z) => z.danger.horizon).filter(isNum))].sort();
    const sources = [...new Set(horizon.map((z) => z.danger.source_date).filter(Boolean))].sort();
    const accuracy = horizons
      .map((h) => (horizonAccuracy(h) ? `${pct(horizonAccuracy(h))} at +${plural(h, 'day', 'days')}` : null))
      .filter(Boolean);
    explain = `<details class="status-more"><summary>How it is estimated</summary>
      <p>AINEVA publishes the bulletin at around 17:00 the day before. Until then the level is estimated from the latest bulletin${sources.length ? ` (${esc(sources.map(dayMonth).join(', '))})` : ''} and the weather forecast, and <b>never goes below the last published level</b>.${accuracy.length ? ` Share of correct levels in tests: ${accuracy.join(', ')}.` : ''}</p></details>`;
  }

  const icon = src.kind === 'official' ? ICON.check : ICON.warn;
  return {
    kind: src.kind,
    html: `<span class="status-icon" aria-hidden="true">${icon}</span>
      <div class="status-text">
        <p>${title} <span class="status-disclaimer">An aid to choosing: it does not replace the bulletin or decisions in the field.</span></p>
        ${warnings.map((w) => `<p class="warn">${w}</p>`).join('')}
        ${explain}
      </div>`,
  };
}

/** Warnings about old or partial data; empty when everything is fresh. */
export function freshnessWarnings(meta, now = Date.now()) {
  const src = meta.sources || {};
  const generated = new Date(meta.generated_at);
  const ageHours = Number.isNaN(generated.getTime()) ? null : (now - generated) / 3_600_000;
  const out = [];
  if (ageHours === null) out.push('It is not known when the data were generated.');
  else if (ageHours > 24) {
    const age = ageHours > 48 ? `${n0(ageHours / 24)} days` : 'a day';
    out.push(`<b>Old data:</b> generated ${esc(dateTime(meta.generated_at))}, more than ${age} ago. Check the official bulletin.`);
  }
  if (src.gulliver?.status === 'error') out.push('The latest Gulliver reports could not be downloaded: snow is based on older reports.');
  if (src.bulletins?.errors > 0) out.push('Some bulletins could not be downloaded in this update.');
  if (src.weather?.archive_ok === false) out.push('Weather archive not available: the forecast was used for past days.');
  return out;
}

export function footerText(meta) {
  const src = meta.sources || {};
  return `Data updated ${dateTime(meta.generated_at)} · latest bulletin ${shortDay(src.bulletins?.latest_bulletin_day)} · latest Gulliver report ${shortDay(src.gulliver?.latest_report_date)}.`;
}

export function mapLegend() {
  return `${[1, 2, 3, 4, 5].map((l) => `<span class="lg"><span class="dg dg-${l} dg-sm">${l}</span>${DANGER[l]}</span>`).join('')}
    <span class="lg"><span class="swatch-est"></span>hatched = estimate</span>`;
}

const GULLIVER_STATUS = {
  ok: 'up to date', cached: 'from the local copy', error: 'download error', 'stopped at the page limit': 'partial (page limit)',
};

/** Content of the "How it works" dialog; every number comes from meta.json. */
export function infoContent(meta, routeCount, weights) {
  const src = meta.sources || {}, models = meta.models || {};
  const snow = models.snow?.test_2025_26 || {};
  const metric = (key) => snow[key] || {};
  const baseline = metric('rating: baseline: training mean');
  const monthly = metric('rating: baseline: monthly mean');
  const rating = metric('rating: rating model');
  const familyBase = metric('family: baseline: most frequent family');
  const family = metric('family: type model');

  const horizon = models.danger?.horizon_test_2025_26 || [];
  const horizonRow = (h) => {
    const model = horizon.find((x) => x.horizon === h && /model/.test(x.method));
    const last = horizon.find((x) => x.horizon === h && /last/.test(x.method));
    return model ? `<li>+${plural(h, 'day', 'days')}: level right in <b>${pct(model.accuracy)}</b> of cases${last ? ` (repeating the last level: ${pct(last.accuracy)})` : ''}</li>` : '';
  };

  const backtest = models.ranking_backtest || [];
  const ranking = (method) => backtest.find((x) => x.method === method) || {};
  const blend = ranking('blend'), random = ranking('random'), popular = ranking('popularity');

  const total = weights.snow + weights.weather + weights.cover || 1;

  return `
  <section><h3>In short</h3>
    <p>For each day the page ranks about ${n0(routeCount)} Gulliver routes in Piemonte and Valle d'Aosta by <b>expected snow</b>, <b>weather</b> and <b>snow cover at the start</b>, and hides those above the <b>danger level</b> you choose. It helps you narrow down the choice: <b>it does not replace the ${AINEVA_LINK} or decisions in the field.</b></p></section>
  <section><h3>The score</h3>
    <p class="formula">score = ${pct(weights.snow / total)} snow + ${pct(weights.weather / total)} weather + ${pct(weights.cover / total)} snow cover</p>
    <ul>
      <li><b>Snow</b>: a model trained on ${n0(models.snow?.n_reports)} Gulliver reports since 2010 (weather of the previous days, elevation, aspect, time of year, plus physical indices: sun on the slope, melt-freeze cycles, new snow density, windward and leeward exposure), combined with reports from the last 10 days on nearby, similar tours. A report counts less if it is old, far away, on a different aspect or elevation, or if it has since snowed, rained or been warm.</li>
      <li><b>Weather</b>: cloud cover, gusts, precipitation and temperature at 2000 m between 8:00 and 16:00.</li>
      <li><b>Snow cover</b>: a penalty for the metres you have to carry your skis between the start and the estimated snow line.</li>
      <li><b>Crowding</b>: counts only if you choose to avoid or prefer popular tours (15% of the score).</li>
      <li><b>Avalanche danger is a filter, never part of the score.</b> “Critical area” means that the tour's aspect and elevation fall within an avalanche problem in the bulletin.</li>
    </ul></section>
  <section><h3>How far to trust it</h3>
    <ul>
      <li><b>Snow: useful for ranking, not precise.</b> On the 2025/26 season, not used to train it, the model's rating is off by <b>${n2(rating.mae)}</b> stars on average, against ${n2(baseline.mae)} when always predicting the mean and ${n2(monthly.mae)} with the monthly mean (Spearman correlation ${n2(rating.spearman)}).</li>
      <li>Snow type: right in ${pct(family.accuracy)} of cases, against ${pct(familyBase.accuracy)} when always predicting the most frequent type.</li>
      <li>Ranking backtested on ${n0(blend.days)} days: ${pct(blend['precision@3'])} of the top 3 tours turned out to have snow rated 4 stars or more, against ${pct(random['precision@3'])} when choosing at random and ${pct(popular['precision@3'])} when choosing the most popular.</li>
      <li>Danger beyond the bulletin:<ul>${[1, 2, 3].map(horizonRow).join('')}</ul></li>
    </ul></section>
  <section><h3>Limitations</h3>
    <ul>
      <li>The bulletin describes a zone, not a slope. Estimated levels are the output of a model, not a bulletin.</li>
      <li>Reports are biased towards good days, and ratings are subjective.</li>
      <li>Only one weather point per zone, at 2000 m.</li>
      <li>The snow line comes from recent reports and is not forecast.</li>
    </ul></section>
  <section><h3>Data updates</h3>
    <dl class="kv kv-wide">
      <div><dt>Data generated</dt><dd>${esc(dateTime(meta.generated_at))}</dd></div>
      <div><dt>Latest AINEVA bulletin</dt><dd>valid ${esc(shortDay(src.bulletins?.latest_bulletin_day))}, published ${esc(dateTime(src.bulletins?.latest_publication))}</dd></div>
      <div><dt>Weather forecast</dt><dd>downloaded ${esc(dateTime(src.weather?.forecast_fetched))}</dd></div>
      <div><dt>Gulliver reports</dt><dd>latest from ${esc(shortDay(src.gulliver?.latest_report_date))}, ${esc(GULLIVER_STATUS[src.gulliver?.status] || src.gulliver?.status || 'n/a')}</dd></div>
    </dl></section>
  <section><h3>Sources</h3>
    <p>Bulletins <a href="https://bollettini.aineva.it" target="_blank" rel="noopener">AINEVA</a> (open data) · weather <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0) · micro-regions <a href="https://www.avalanches.org" target="_blank" rel="noopener">EAWS</a> · routes and reports <a href="https://www.gulliver.it" target="_blank" rel="noopener">Gulliver</a>, with permission: texts are not republished · map © OpenStreetMap, OpenTopoMap.</p></section>`;
}
