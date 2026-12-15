// HTML of a route: list card, expanded detail and map popup.

import {
  esc, isNum, n0, n1, n2, pct, metres, plural, DANGER, TENDENCY, PERIOD, SNOW_FAMILY, CONFIDENCE, COMPONENT,
  GRADE_LABEL, ICON, exposureLabel, reportLabel, problemLabel, familyLabel, crowdLabel, elevationRange, sky, compass, sortAspects,
  parseDate, shortDay, dateTime,
} from '../format.js';
import { store, zoneName, routeUrl } from '../data.js';

const AINEVA_URL = 'https://bollettini.aineva.it';

// ---------- danger badge ----------

function dangerSource(estimated, method) {
  if (!estimated) return 'bulletin';
  return method === 'weather_only' ? 'rough estimate' : 'estimate';
}

/** EAWS colour square with the level number, its name and where it comes from. */
export function dangerBadge(level, { estimated = false, method = null, large = false } = {}) {
  const size = large ? ' badge-lg' : '';
  if (!isNum(level)) {
    return `<span class="danger${size}"><span class="dg dg-na" aria-hidden="true">?</span>`
      + '<span class="danger-text"><b>Danger n/a</b><small>no data</small></span></span>';
  }
  const source = dangerSource(estimated, method);
  return `<span class="danger${estimated ? ' is-est' : ''}${size}" title="Level ${level} – ${DANGER[level]} (${source})">`
    + `<span class="dg dg-${level}" aria-hidden="true">${level}</span>`
    + `<span class="danger-text"><b><span class="sr">Danger </span>${DANGER[level]}</b><small>${source}</small></span></span>`;
}

export const dangerChip = (level) => `<span class="dg dg-${isNum(level) ? level : 'na'} dg-sm">${level ?? '?'}</span>`;

// ---------- card ----------

function weatherTag(zone) {
  const w = zone?.weather;
  if (!w) return `<span class="tag">${ICON.na}weather n/a</span>`;
  const s = sky(w);
  const temp = isNum(w.t) ? `, ${n0(w.t)}°C` : '';
  const gusts = isNum(w.gust) && w.gust >= 40 ? `<span class="tag-strong">${ICON.wind}${n0(w.gust)} km/h</span>` : '';
  return `<span class="tag tag-wx-${s.key}" title="Zone weather at 2000 m, 8:00–16:00">${ICON[s.key]}${esc(s.label)}${temp}${gusts}</span>`;
}

function accessTag(row) {
  if (!isNum(row.portage)) return '';
  if (row.cover === 0 && row.portage > 0) return `<span class="tag tag-warn">${ICON.boot}little snow on the tour</span>`;
  return row.portage > 0
    ? `<span class="tag">${ICON.boot}carry ${n0(row.portage)} m</span>`
    : '<span class="tag tag-ok">skis on from the car</span>';
}

function criticalTag(row) {
  if (!row.core) return '';
  const problems = (row.core_problems || []).map(problemLabel).join(', ') || 'avalanche problem';
  return `<span class="tag tag-danger" title="The tour's aspect and elevation fall within an avalanche problem">${ICON.warn}critical area: ${esc(problems)}</span>`;
}

/**
 * @param item     joined route/day row (see data.loadDay)
 * @param rank     1-based position in the list
 * @param opts     {highlight: top-3 style, active, siblings: other listed routes from the same car park, crowdMode}
 */
export function routeCard(item, rank, { highlight, active, siblings, crowdMode }) {
  const r = item.route, d = item.row, danger = item.zone?.danger;
  const crowd = crowdMode !== 'any' ? crowdLabel(d.crowd) : null;
  const classes = ['card', highlight && 'top', active && 'active'].filter(Boolean).join(' ');
  const score = isNum(item.s?.score) ? item.s.score.toFixed(6) : '';

  return `<li class="${classes}" id="r-${item.id}" data-id="${item.id}" data-score="${score}">
  <div class="card-main">
    <span class="rank" aria-hidden="true">${rank}</span>
    <div class="card-body">
      <h3 class="card-title"><button type="button" class="title-btn" data-act="toggle" data-id="${item.id}" aria-expanded="false" aria-controls="d-${item.id}"><span class="sr">${rank}. </span>${esc(r.title)}</button></h3>
      <p class="card-where">${esc(zoneName(r.zone))} · ${esc(item.region)}</p>
      <p class="card-facts">
        <span><b>${metres(r.drop)}</b> elevation gain</span>
        <span title="${esc(GRADE_LABEL[r.grade] || '')}"><b>${esc(r.grade || '–')}</b></span>
        <span>${esc(exposureLabel(r.exposure) || '–')}</span>
        <span>${n0(r.alt_start)} → ${n0(r.alt_top)} m</span>
      </p>
    </div>
    <div class="card-metrics">
      <div class="snow" title="Expected snow higher up, from 1 to 5">
        <span class="snow-label">Snow</span>
        <span class="snow-value">${n1(d.snow)}<small>/5</small></span>
        <span class="snow-type">${esc(familyLabel(d.type))}</span>
      </div>
      ${dangerBadge(d.danger, { estimated: !!danger?.estimated, method: danger?.method })}
    </div>
  </div>
  <div class="card-foot">
    <div class="tags">
      ${criticalTag(d)}${weatherTag(item.zone)}${accessTag(d)}
      ${crowd ? `<span class="tag">${esc(crowd)}</span>` : ''}
      ${siblings > 0 ? `<span class="tag tag-muted">+${siblings} from the same car park</span>` : ''}
    </div>
    <button type="button" class="link-btn" data-act="toggle" data-id="${item.id}" aria-expanded="false" aria-controls="d-${item.id}">Details ${ICON.chevron}</button>
  </div>
  <div class="detail" id="d-${item.id}" hidden></div>
</li>`;
}

// ---------- detail ----------

const section = (title, body, extra = '') => `<section class="detail-sec${extra}"><h4>${title}</h4>${body}</section>`;

function dangerSection(item) {
  const r = item.route, d = item.row, dg = item.zone?.danger;
  if (!dg) {
    return '<p>No danger data for this zone and day. <b>Check the official bulletin.</b></p>';
  }
  const level = d.danger;
  let html = `<div class="danger-head">${dangerBadge(level, { estimated: dg.estimated, method: dg.method, large: true })}
    <p>${isNum(level)
      ? `Level at the tour's elevation (${n0(r.alt_start)}–${n0(r.alt_top)} m). Zone maximum: <b>${dg.max ?? 'n/a'}</b>.`
      : 'Level at the tour elevation not available.'}${dg.tendency ? ` Tendency: ${TENDENCY[dg.tendency] || esc(dg.tendency)}.` : ''}</p></div>`;

  if (!dg.estimated) {
    html += `<p class="source">Source: <b>official AINEVA bulletin</b> valid ${esc(shortDay(dg.source_date))}${dg.published ? `, published ${esc(dateTime(dg.published))}` : ''}.</p>`;
  } else if (dg.method === 'weather_only') {
    html += `<p class="source source-warn">Source: <b>rough estimate from the weather alone</b>: no bulletin in the last 7 days, right about 6 times out of 10.${dg.last_official ? ` Last bulletin ${esc(shortDay(dg.last_official.date))}, level ${dg.last_official.max}: the estimate does not go below it.` : ''}</p>`;
  } else {
    const after = isNum(dg.horizon) ? `${plural(dg.horizon, 'day', 'days')} after` : 'after';
    html += `<p class="source source-est">Source: <b>model estimate</b>, ${after} the last bulletin${dg.last_official ? ` (${esc(shortDay(dg.last_official.date))}, level ${dg.last_official.max})` : ''}. It never goes below the last published level.${isNum(dg.model_level) && dg.model_level !== dg.max ? ` The model alone would say ${dg.model_level}.` : ''}</p>`;
  }

  if (dg.estimated && Array.isArray(dg.proba)) {
    const label = dg.proba.map((p, i) => `${i + 1}: ${pct(p)}`).join(', ');
    html += `<div class="proba" role="img" aria-label="Model probability by level: ${label}">${dg.proba.map((p, i) => `
      <div class="proba-col"><span class="proba-bar dg-${i + 1}" style="--v:${(p || 0).toFixed(3)}"></span><b>${i + 1}</b><small>${pct(p)}</small></div>`).join('')}</div>`;
  }

  if (dg.bands?.length) {
    const touches = ([lo, hi]) => isNum(r.alt_start) && isNum(r.alt_top) && (lo == null || r.alt_top >= lo) && (hi == null || r.alt_start <= hi);
    html += `<p class="sub">Level by elevation band</p><ul class="bands">${dg.bands.map((b) => `
      <li class="${touches(b) ? 'on-route' : ''}">${dangerChip(b[2])} ${elevationRange(b[0], b[1])}${PERIOD[b[3]] || ''}${touches(b) ? ' <span class="muted">← the tour passes here</span>' : ''}</li>`).join('')}</ul>`;
  }

  const problems = dg.problems || [];
  if (!problems.length) {
    html += `<p class="muted">${dg.method === 'weather_only' ? 'The rough estimate does not indicate avalanche problems.' : 'No avalanche problems indicated.'}</p>`;
    return html;
  }
  html += `<p class="sub">Avalanche problems${dg.estimated && dg.problems_from ? ` <span class="muted">(from the bulletin of ${esc(shortDay(dg.problems_from))})</span>` : ''}</p>
    <ul class="problems">${problems.map((p) => {
      const inCore = (d.core_problems || []).includes(p.type);
      const inElevation = (d.problems || []).includes(p.type);
      const verdict = inCore ? '<b class="warn">The tour falls within it (aspect and elevation)</b>'
        : inElevation ? 'Elevation yes, main aspect no' : 'Outside the elevation of the problem';
      const aspects = sortAspects(p.aspects).join(', ') || 'n/a';
      return `<li class="${inCore ? 'is-core' : ''}">${compass(p.aspects, r.exposure)}<div><b>${esc(problemLabel(p.type))}</b><br>
        <span class="muted">${esc(aspects)} · ${elevationRange(p.lo, p.hi)}${PERIOD[p.period] || ''}</span><br>${verdict}</div></li>`;
    }).join('')}</ul>
    <p class="note">The blue dot on the compass rose is the tour's main aspect${['Varie', 'Tutte'].includes(r.exposure) ? ` (“${esc(exposureLabel(r.exposure))}”: counts as within every aspect)` : ''}.</p>`;
  return html;
}

function snowSection(d) {
  const family = SNOW_FAMILY[d.type];
  const reports = isNum(d.snow_obs)
    ? `combined with recent reports (<b>${n1(d.snow_obs)}</b>): ${plural(d.obs_n, 'report', 'reports')}, the latest from ${d.obs_age === 0 ? 'today' : `${plural(d.obs_age, 'day', 'days')} earlier`}.`
    : 'no recent report from a nearby, similar tour: the estimate comes almost entirely from the model.';
  return `<p>Expected higher up: <b>${n1(d.snow)}/5</b>, probably <b>${esc(familyLabel(d.type).toLowerCase())}</b>${isNum(d.type_p) ? ` (${pct(d.type_p)})` : ''}.</p>
    <p>Weather-elevation-aspect model: <b>${n1(d.snow_model)}</b>, ${reports}</p>
    <p class="note">Confidence: ${esc(CONFIDENCE[d.conf] || 'n/a')}.${family ? ` Gulliver categories in this group: ${esc(family.cats)}.` : ''}</p>`;
}

function weatherSection(w) {
  if (!w) return '<p>Weather data not available for this zone.</p>';
  const s = sky(w);
  const rows = [
    ['Sky', `${ICON[s.key]} ${esc(s.label)}${isNum(w.cloud) ? `, cloud ${n0(w.cloud)}%` : ''}`],
    ['Sun', `${n1(w.sun_h)} h out of ${n1(w.day_h)} h of daylight`],
    ['Wind', `${n0(w.wind)} km/h, gusts ${n0(w.gust)} km/h`],
    ['Precipitation', `${n1(w.precip)} mm${isNum(w.snowfall) && w.snowfall > 0 ? `, new snow ${n1(w.snowfall)} cm` : ''}`],
    ['Temperature', `${n1(w.t)}°C (min ${n1(w.t_min)}, max ${n1(w.t_max)})`],
    ['Freezing level', metres(w.fzl)],
  ];
  return `<dl class="kv">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    <p class="note">Open-Meteo forecast for the centre of the zone at 2000 m, 8:00–16:00.</p>`;
}

const SNOW_LINE_SOURCE = {
  zone_reports: (n) => `from reports in the zone over the last 10 days (${n0(n)})`,
  nearby_reports: (n) => `from reports in nearby zones (${n0(n)})`,
  monthly_median: () => 'median of the same month in past winters',
};

function coverSection(route, row, snowLine) {
  const line = isNum(snowLine?.m)
    ? `Snow line around <b>${metres(snowLine.m)}</b>, ${(SNOW_LINE_SOURCE[snowLine.source] || (() => esc(snowLine.source)))(snowLine.n)}.`
    : 'Snow line not available.';
  const access = !isNum(row.portage) ? 'carry n/a.'
    : row.portage > 0 ? `about <b>${n0(row.portage)} m of carrying</b>.` : '<b>skis on from the car</b>.';
  const thin = row.cover === 0 && row.portage > 0 ? ' <span class="warn">Snow line close to the summit: little snow on the tour.</span>' : '';
  return `<p>${line} Start at ${metres(route.alt_start)}: ${access}${thin}</p>
    <p class="note">The snow line is not forecast: it is the same for all three days.</p>`;
}

function scoreSection(item, crowdMode) {
  const d = item.row, s = item.s;
  const bar = (v) => `<span class="bar" style="--v:${v.toFixed(3)}"></span>`;
  const rows = s.parts.map((p) => {
    const value = p.key === 'snow' ? `${n1(d.snow)}/5` : p.value === null ? 'n/a' : n2(p.value);
    return `<tr><th scope="row">${COMPONENT[p.key]}</th><td>${value}</td><td>${pct(p.weight)}</td><td>${bar(p.contrib)}${n1(p.contrib * 100)}</td></tr>`;
  });
  if (s.crowdW) {
    const avoid = crowdMode === 'avoid';
    const value = isNum(d.crowd) ? n2(avoid ? 1 - d.crowd : d.crowd) : 'n/a';
    rows.push(`<tr><th scope="row">${avoid ? 'Quietness' : 'Popularity'}</th><td>${value}</td><td>${pct(s.crowdW)}</td><td>${bar(s.crowdContrib)}${n1(s.crowdContrib * 100)}</td></tr>`);
  }
  const missing = s.missing.length
    ? ` Missing data (${s.missing.map((k) => COMPONENT[k].toLowerCase()).join(', ')}) count as a neutral value of 0.50.` : '';
  return `<table class="breakdown"><thead><tr><th>Item</th><th>Value</th><th>Weight</th><th>Points</th></tr></thead>
    <tbody>${rows.join('')}</tbody>
    <tfoot><tr><th scope="row">Total</th><td colspan="3"><b>${isNum(s.score) ? n1(s.score * 100) : 'n/a'}</b> out of 100</td></tr></tfoot></table>
    <p class="note">Avalanche danger is not part of the score: it is only a filter.${missing}</p>`;
}

function reportsSection(row, route, dayDate) {
  const ids = row.obs_ids || [];
  if (!ids.length) return '<p>No recent report from a nearby, similar tour: the estimate comes from the model.</p>';
  if (!store.observations) return '<p>Report list not available.</p>';
  const day = parseDate(dayDate);
  const items = ids.map((id) => {
    const o = store.observations.get(id);
    if (!o) return `<li class="muted">Report ${esc(id)} no longer available.</li>`;
    const other = store.routes.get(o.route_id);
    const age = day && parseDate(o.date) ? Math.round((day - parseDate(o.date)) / 86_400_000) : null;
    const stars = isNum(o.rating)
      ? `<span class="stars" aria-label="${o.rating} stars out of 5">${'★'.repeat(o.rating)}${'☆'.repeat(5 - o.rating)}</span>`
      : '<span class="muted">no rating</span>';
    const where = o.route_id === route.id ? '<b>This tour</b>'
      : other ? `${esc(other.title)} <span class="muted">· ${esc(zoneName(o.zone))}</span>` : '<span class="muted">route not listed</span>';
    const avalanches = o.avalanche_obs && o.avalanche_obs !== 'Nessuno';
    return `<li>
      <div><b>${esc(shortDay(o.date))}</b>${age > 0 ? ` <span class="muted">(${plural(age, 'day', 'days')} earlier)</span>` : ''} · ${stars}</div>
      <div>${where}</div>
      <div>Snow higher up: <b>${esc(reportLabel(o.snow_top) || 'n/a')}</b>${o.snow_low ? `, lower down: ${esc(reportLabel(o.snow_low))}` : ''}${isNum(o.snow_line) ? ` · snow line ${metres(o.snow_line)}` : ''}</div>
      <div class="${avalanches ? 'warn' : 'muted'}">Avalanche signs: ${esc(reportLabel(o.avalanche_obs) || 'n/a')}</div>
      ${o.url ? `<a href="${esc(o.url)}" target="_blank" rel="noopener">Read on Gulliver ${ICON.ext}</a>` : ''}
    </li>`;
  });
  return `<ul class="reports">${items.join('')}</ul>`;
}

function crowdSection(route, row, isWeekend) {
  const label = crowdLabel(row.crowd);
  return `<p>${label ? `Expected to be <b>${label}</b> for a ${isWeekend ? 'weekend day' : 'weekday'}.` : 'Crowding n/a.'}
    ${isNum(route.rps) ? `On average ${n1(route.rps)} reports per winter on this tour, ${n1(route.cluster_rps)} from its starting point; ${plural(route.recent_7d, 'report', 'reports')} in the last 7 days.` : ''}</p>
    <p class="note">Public holidays are not taken into account.</p>`;
}

function siblingsSection(siblings) {
  const shown = siblings.slice(0, 12).map((x) => `<li><a href="${esc(routeUrl(x.route))}" target="_blank" rel="noopener">${esc(x.route.title)}</a>
    <span class="muted">· ${metres(x.route.drop)} · ${esc(x.route.grade)} · snow ${n1(x.row.snow)} · danger ${x.row.danger ?? 'n/a'}${x.row.core ? ' · critical area' : ''}</span></li>`);
  if (siblings.length > 12) shown.push(`<li class="muted">and ${siblings.length - 12} more</li>`);
  return `<ul class="siblings">${shown.join('')}</ul>`;
}

/** @param ctx {crowdMode, day: meta of the selected day, siblings: other listed routes from the same car park} */
export function routeDetail(item, ctx) {
  const r = item.route, z = item.zone || {};
  const parts = [
    section(`Avalanche danger <span class="muted">· ${esc(z.name || r.zone)}</span>`, dangerSection(item), ' span-2'),
    section('Snow', snowSection(item.row)),
    section('Weather on the day', weatherSection(z.weather)),
    section('Snow cover at the start', coverSection(r, item.row, z.snow_line)),
    section('Why it ranks here', scoreSection(item, ctx.crowdMode)),
    section('Recent reports used', reportsSection(item.row, r, ctx.day.date)),
    section('Crowding', crowdSection(r, item.row, ctx.day.is_weekend)),
  ];
  if (ctx.siblings.length) parts.push(section('Other tours from the same car park', siblingsSection(ctx.siblings), ' span-2'));
  parts.push(`<div class="detail-actions">
    <a class="btn btn-primary" href="${esc(routeUrl(r))}" target="_blank" rel="noopener">Route on Gulliver ${ICON.ext}</a>
    <button type="button" class="btn btn-outline" data-act="locate" data-id="${item.id}">${ICON.pin} Show on map</button>
    <a class="btn btn-ghost" href="${AINEVA_URL}" target="_blank" rel="noopener">AINEVA bulletin ${ICON.ext}</a>
  </div>`);
  return `<div class="detail-grid">${parts.join('')}</div>`;
}

// ---------- map popups ----------

export function routePopup(item, rank) {
  const d = item.row, dg = item.zone?.danger;
  return `<div class="pop"><p class="pop-title"><b>${rank}.</b> ${esc(item.route.title)}</p>
    <p>${metres(item.route.drop)} · ${esc(item.route.grade)} · ${esc(exposureLabel(item.route.exposure))}</p>
    <p>Snow <b>${n1(d.snow)}/5</b> · danger ${dangerChip(d.danger)}${dg?.estimated ? ' estimate' : ''}${d.core ? ' · <b>critical area</b>' : ''}</p>
    <button type="button" class="btn btn-outline btn-sm" data-act="goto" data-id="${item.id}">Show in list</button></div>`;
}

export function zonePopup(id, zone, { routeCount, region, selected }) {
  const dg = zone?.danger, w = zone?.weather, line = zone?.snow_line;
  const danger = dg
    ? `<p>${dangerBadge(dg.max, { estimated: dg.estimated, method: dg.method })}</p>
       ${dg.bands?.length > 1 ? `<p class="muted">${dg.bands.map((b) => `${elevationRange(b[0], b[1])}${PERIOD[b[3]] || ''}: ${b[2]}`).join(' · ')}</p>` : ''}
       ${dg.problems?.length ? `<p>Problems: ${dg.problems.map((p) => esc(problemLabel(p.type))).join(', ')}</p>` : ''}`
    : '<p>Danger not available.</p>';
  const weather = w ? `<p>${ICON[sky(w).key]} ${esc(sky(w).label)}, ${n1(w.t)}°C at 2000 m, gusts ${n0(w.gust)} km/h</p>` : '';
  return `<div class="pop"><p class="pop-title"><b>${esc(zoneName(id))}</b> <span class="muted">· ${esc(region)}</span></p>
    ${danger}${weather}${isNum(line?.m) ? `<p>Snow line around ${metres(line.m)}</p>` : ''}
    <button type="button" class="btn btn-primary btn-sm" data-act="zone-filter" data-zone="${esc(id)}">${selected ? 'Show all zones' : `Only this zone (${plural(routeCount, 'tour', 'tours')})`}</button></div>`;
}

export function zoneTooltip(id, zone) {
  const name = esc(zoneName(id));
  if (!zone?.danger) return `${name}: danger n/a`;
  return `<b>${name}</b>: level ${zone.danger.max ?? '?'}${zone.danger.estimated ? ' (estimate)' : ''}`;
}
