// HTML of a route: list card, expanded detail and map popup.

import {
  esc, isNum, n0, n1, n2, pct, metres, plural, DANGER, TENDENCY, PERIOD, ASPECT_IT, SNOW_FAMILY, CONFIDENCE, COMPONENT,
  GRADE_LABEL, ICON, problemLabel, familyLabel, crowdLabel, elevationRange, sky, compass, sortAspects,
  parseDate, shortDay, dateTime,
} from '../format.js';
import { store, zoneName, routeUrl } from '../data.js';

const AINEVA_URL = 'https://bollettini.aineva.it';

// ---------- danger badge ----------

function dangerSource(estimated, method) {
  if (!estimated) return 'bollettino';
  return method === 'weather_only' ? 'stima grezza' : 'stima';
}

/** EAWS colour square with the level number, its name and where it comes from. */
export function dangerBadge(level, { estimated = false, method = null, large = false } = {}) {
  const size = large ? ' badge-lg' : '';
  if (!isNum(level)) {
    return `<span class="danger${size}"><span class="dg dg-na" aria-hidden="true">?</span>`
      + '<span class="danger-text"><b>Pericolo n.d.</b><small>nessun dato</small></span></span>';
  }
  const source = dangerSource(estimated, method);
  return `<span class="danger${estimated ? ' is-est' : ''}${size}" title="Grado ${level} – ${DANGER[level]} (${source})">`
    + `<span class="dg dg-${level}" aria-hidden="true">${level}</span>`
    + `<span class="danger-text"><b><span class="sr">Pericolo </span>${DANGER[level]}</b><small>${source}</small></span></span>`;
}

export const dangerChip = (level) => `<span class="dg dg-${isNum(level) ? level : 'na'} dg-sm">${level ?? '?'}</span>`;

// ---------- card ----------

function weatherTag(zone) {
  const w = zone?.weather;
  if (!w) return `<span class="tag">${ICON.na}meteo n.d.</span>`;
  const s = sky(w);
  const temp = isNum(w.t) ? `, ${n0(w.t)}°C` : '';
  const gusts = isNum(w.gust) && w.gust >= 40 ? `<span class="tag-strong">${ICON.wind}${n0(w.gust)} km/h</span>` : '';
  return `<span class="tag tag-wx-${s.key}" title="Meteo della zona a 2000 m, ore 8–16">${ICON[s.key]}${esc(s.label)}${temp}${gusts}</span>`;
}

function accessTag(row) {
  if (!isNum(row.portage)) return '';
  if (row.cover === 0 && row.portage > 0) return `<span class="tag tag-warn">${ICON.boot}poca neve sulla gita</span>`;
  return row.portage > 0
    ? `<span class="tag">${ICON.boot}portage ${n0(row.portage)} m</span>`
    : '<span class="tag tag-ok">sci ai piedi dall\'auto</span>';
}

function criticalTag(row) {
  if (!row.core) return '';
  const problems = (row.core_problems || []).map(problemLabel).join(', ') || 'problema valanghivo';
  return `<span class="tag tag-danger" title="Esposizione e quota della gita ricadono in un problema valanghivo">${ICON.warn}zona critica: ${esc(problems)}</span>`;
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
        <span><b>${metres(r.drop)}</b> di dislivello</span>
        <span title="${esc(GRADE_LABEL[r.grade] || '')}"><b>${esc(r.grade || '–')}</b></span>
        <span>${esc(r.exposure || '–')}</span>
        <span>${n0(r.alt_start)} → ${n0(r.alt_top)} m</span>
      </p>
    </div>
    <div class="card-metrics">
      <div class="snow" title="Neve attesa in alto, da 1 a 5">
        <span class="snow-label">Neve</span>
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
      ${siblings > 0 ? `<span class="tag tag-muted">+${siblings} dallo stesso parcheggio</span>` : ''}
    </div>
    <button type="button" class="link-btn" data-act="toggle" data-id="${item.id}" aria-expanded="false" aria-controls="d-${item.id}">Dettagli ${ICON.chevron}</button>
  </div>
  <div class="detail" id="d-${item.id}" hidden></div>
</li>`;
}

// ---------- detail ----------

const section = (title, body, extra = '') => `<section class="detail-sec${extra}"><h4>${title}</h4>${body}</section>`;

function dangerSection(item) {
  const r = item.route, d = item.row, dg = item.zone?.danger;
  if (!dg) {
    return '<p>Nessun dato di pericolo per questa zona e questo giorno. <b>Consulta il bollettino ufficiale.</b></p>';
  }
  const level = d.danger;
  let html = `<div class="danger-head">${dangerBadge(level, { estimated: dg.estimated, method: dg.method, large: true })}
    <p>${isNum(level)
      ? `Grado alla quota della gita (${n0(r.alt_start)}–${n0(r.alt_top)} m). Massimo della zona: <b>${dg.max ?? 'n.d.'}</b>.`
      : 'Grado alla quota della gita non disponibile.'}${dg.tendency ? ` Tendenza: ${TENDENCY[dg.tendency] || esc(dg.tendency)}.` : ''}</p></div>`;

  if (!dg.estimated) {
    html += `<p class="source">Fonte: <b>bollettino ufficiale AINEVA</b> valido ${esc(shortDay(dg.source_date))}${dg.published ? `, pubblicato ${esc(dateTime(dg.published))}` : ''}.</p>`;
  } else if (dg.method === 'weather_only') {
    html += `<p class="source source-warn">Fonte: <b>stima grezza dal solo meteo</b>: nessun bollettino negli ultimi 7 giorni, giusta circa 6 volte su 10.${dg.last_official ? ` Ultimo bollettino ${esc(shortDay(dg.last_official.date))}, grado ${dg.last_official.max}: la stima non scende sotto.` : ''}</p>`;
  } else {
    const after = isNum(dg.horizon) ? `${plural(dg.horizon, 'giorno', 'giorni')} dopo` : 'dopo';
    html += `<p class="source source-est">Fonte: <b>stima del modello</b>, ${after} l'ultimo bollettino${dg.last_official ? ` (${esc(shortDay(dg.last_official.date))}, grado ${dg.last_official.max})` : ''}. Non scende mai sotto l'ultimo grado pubblicato.${isNum(dg.model_level) && dg.model_level !== dg.max ? ` Il modello da solo direbbe ${dg.model_level}.` : ''}</p>`;
  }

  if (dg.estimated && Array.isArray(dg.proba)) {
    const label = dg.proba.map((p, i) => `${i + 1}: ${pct(p)}`).join(', ');
    html += `<div class="proba" role="img" aria-label="Probabilità del modello per grado: ${label}">${dg.proba.map((p, i) => `
      <div class="proba-col"><span class="proba-bar dg-${i + 1}" style="--v:${(p || 0).toFixed(3)}"></span><b>${i + 1}</b><small>${pct(p)}</small></div>`).join('')}</div>`;
  }

  if (dg.bands?.length) {
    const touches = ([lo, hi]) => isNum(r.alt_start) && isNum(r.alt_top) && (lo == null || r.alt_top >= lo) && (hi == null || r.alt_start <= hi);
    html += `<p class="sub">Grado per fascia di quota</p><ul class="bands">${dg.bands.map((b) => `
      <li class="${touches(b) ? 'on-route' : ''}">${dangerChip(b[2])} ${elevationRange(b[0], b[1])}${PERIOD[b[3]] || ''}${touches(b) ? ' <span class="muted">← la gita passa qui</span>' : ''}</li>`).join('')}</ul>`;
  }

  const problems = dg.problems || [];
  if (!problems.length) {
    html += `<p class="muted">${dg.method === 'weather_only' ? 'La stima grezza non indica problemi valanghivi.' : 'Nessun problema valanghivo indicato.'}</p>`;
    return html;
  }
  html += `<p class="sub">Problemi valanghivi${dg.estimated && dg.problems_from ? ` <span class="muted">(dal bollettino del ${esc(shortDay(dg.problems_from))})</span>` : ''}</p>
    <ul class="problems">${problems.map((p) => {
      const inCore = (d.core_problems || []).includes(p.type);
      const inElevation = (d.problems || []).includes(p.type);
      const verdict = inCore ? '<b class="warn">La gita ci ricade (esposizione e quota)</b>'
        : inElevation ? 'Quota sì, esposizione principale no' : 'Fuori dalla quota del problema';
      const aspects = sortAspects(p.aspects).map((a) => ASPECT_IT[a] || a).join(', ') || 'n.d.';
      return `<li class="${inCore ? 'is-core' : ''}">${compass(p.aspects, r.exposure)}<div><b>${esc(problemLabel(p.type))}</b><br>
        <span class="muted">${esc(aspects)} · ${elevationRange(p.lo, p.hi)}${PERIOD[p.period] || ''}</span><br>${verdict}</div></li>`;
    }).join('')}</ul>
    <p class="note">Il punto blu sulla rosa è l'esposizione principale della gita${['Varie', 'Tutte'].includes(r.exposure) ? ` («${esc(r.exposure)}»: conta come dentro ogni esposizione)` : ''}.</p>`;
  return html;
}

function snowSection(d) {
  const family = SNOW_FAMILY[d.type];
  const reports = isNum(d.snow_obs)
    ? `combinata con le relazioni recenti (<b>${n1(d.snow_obs)}</b>): ${plural(d.obs_n, 'relazione', 'relazioni')}, la più recente di ${d.obs_age === 0 ? 'oggi' : `${plural(d.obs_age, 'giorno', 'giorni')} prima`}.`
    : 'nessuna relazione recente vicina e simile: la stima viene quasi solo dal modello.';
  return `<p>Attesa in alto: <b>${n1(d.snow)}/5</b>, probabilmente <b>${esc(familyLabel(d.type).toLowerCase())}</b>${isNum(d.type_p) ? ` (${pct(d.type_p)})` : ''}.</p>
    <p>Modello meteo-quota-esposizione: <b>${n1(d.snow_model)}</b>, ${reports}</p>
    <p class="note">Affidabilità ${esc(CONFIDENCE[d.conf] || 'n.d.')}.${family ? ` Categorie Gulliver del gruppo: ${esc(family.cats)}.` : ''}</p>`;
}

function weatherSection(w) {
  if (!w) return '<p>Dati meteo non disponibili per questa zona.</p>';
  const s = sky(w);
  const rows = [
    ['Cielo', `${ICON[s.key]} ${esc(s.label)}${isNum(w.cloud) ? `, nuvole ${n0(w.cloud)}%` : ''}`],
    ['Sole', `${n1(w.sun_h)} h su ${n1(w.day_h)} h di luce`],
    ['Vento', `${n0(w.wind)} km/h, raffiche ${n0(w.gust)} km/h`],
    ['Precipitazioni', `${n1(w.precip)} mm${isNum(w.snowfall) && w.snowfall > 0 ? `, neve fresca ${n1(w.snowfall)} cm` : ''}`],
    ['Temperatura', `${n1(w.t)}°C (min ${n1(w.t_min)}, max ${n1(w.t_max)})`],
    ['Zero termico', metres(w.fzl)],
  ];
  return `<dl class="kv">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    <p class="note">Previsione Open-Meteo per il centro della zona a 2000 m, ore 8–16.</p>`;
}

const SNOW_LINE_SOURCE = {
  zone_reports: (n) => `dalle relazioni della zona degli ultimi 10 giorni (${n0(n)})`,
  nearby_reports: (n) => `dalle relazioni delle zone vicine (${n0(n)})`,
  monthly_median: () => 'mediana dello stesso mese negli inverni passati',
};

function coverSection(route, row, snowLine) {
  const line = isNum(snowLine?.m)
    ? `Quota neve circa <b>${metres(snowLine.m)}</b>, ${(SNOW_LINE_SOURCE[snowLine.source] || (() => esc(snowLine.source)))(snowLine.n)}.`
    : 'Quota neve non disponibile.';
  const access = !isNum(row.portage) ? 'portage n.d.'
    : row.portage > 0 ? `circa <b>${n0(row.portage)} m di portage</b>.` : '<b>sci ai piedi dall\'auto</b>.';
  const thin = row.cover === 0 && row.portage > 0 ? ' <span class="warn">Quota neve vicina alla vetta: poca neve sulla gita.</span>' : '';
  return `<p>${line} Partenza a ${metres(route.alt_start)}: ${access}${thin}</p>
    <p class="note">La quota neve non è prevista: è la stessa per i tre giorni.</p>`;
}

function scoreSection(item, crowdMode) {
  const d = item.row, s = item.s;
  const bar = (v) => `<span class="bar" style="--v:${v.toFixed(3)}"></span>`;
  const rows = s.parts.map((p) => {
    const value = p.key === 'snow' ? `${n1(d.snow)}/5` : p.value === null ? 'n.d.' : n2(p.value);
    return `<tr><th scope="row">${COMPONENT[p.key]}</th><td>${value}</td><td>${pct(p.weight)}</td><td>${bar(p.contrib)}${n1(p.contrib * 100)}</td></tr>`;
  });
  if (s.crowdW) {
    const avoid = crowdMode === 'avoid';
    const value = isNum(d.crowd) ? n2(avoid ? 1 - d.crowd : d.crowd) : 'n.d.';
    rows.push(`<tr><th scope="row">${avoid ? 'Tranquillità' : 'Frequentazione'}</th><td>${value}</td><td>${pct(s.crowdW)}</td><td>${bar(s.crowdContrib)}${n1(s.crowdContrib * 100)}</td></tr>`);
  }
  const missing = s.missing.length
    ? ` Dati mancanti (${s.missing.map((k) => COMPONENT[k].toLowerCase()).join(', ')}) contano come valore neutro 0,50.` : '';
  return `<table class="breakdown"><thead><tr><th>Voce</th><th>Valore</th><th>Peso</th><th>Punti</th></tr></thead>
    <tbody>${rows.join('')}</tbody>
    <tfoot><tr><th scope="row">Totale</th><td colspan="3"><b>${isNum(s.score) ? n1(s.score * 100) : 'n.d.'}</b> su 100</td></tr></tfoot></table>
    <p class="note">Il pericolo valanghe non entra nel punteggio: è solo un filtro.${missing}</p>`;
}

function reportsSection(row, route, dayDate) {
  const ids = row.obs_ids || [];
  if (!ids.length) return '<p>Nessuna relazione recente vicina e simile: la stima viene dal modello.</p>';
  if (!store.observations) return '<p>Elenco relazioni non disponibile.</p>';
  const day = parseDate(dayDate);
  const items = ids.map((id) => {
    const o = store.observations.get(id);
    if (!o) return `<li class="muted">Relazione ${esc(id)} non più disponibile.</li>`;
    const other = store.routes.get(o.route_id);
    const age = day && parseDate(o.date) ? Math.round((day - parseDate(o.date)) / 86_400_000) : null;
    const stars = isNum(o.rating)
      ? `<span class="stars" aria-label="${o.rating} stelle su 5">${'★'.repeat(o.rating)}${'☆'.repeat(5 - o.rating)}</span>`
      : '<span class="muted">senza voto</span>';
    const where = o.route_id === route.id ? '<b>Questa gita</b>'
      : other ? `${esc(other.title)} <span class="muted">· ${esc(zoneName(o.zone))}</span>` : '<span class="muted">itinerario non in elenco</span>';
    const avalanches = o.avalanche_obs && o.avalanche_obs !== 'Nessuno';
    return `<li>
      <div><b>${esc(shortDay(o.date))}</b>${age > 0 ? ` <span class="muted">(${age} gg prima)</span>` : ''} · ${stars}</div>
      <div>${where}</div>
      <div>Neve in alto <b>${esc(o.snow_top || 'n.d.')}</b>${o.snow_low ? `, in basso ${esc(o.snow_low)}` : ''}${isNum(o.snow_line) ? ` · quota neve ${metres(o.snow_line)}` : ''}</div>
      <div class="${avalanches ? 'warn' : 'muted'}">Valanghe: ${esc(o.avalanche_obs || 'n.d.')}</div>
      ${o.url ? `<a href="${esc(o.url)}" target="_blank" rel="noopener">Leggi su Gulliver ${ICON.ext}</a>` : ''}
    </li>`;
  });
  return `<ul class="reports">${items.join('')}</ul>`;
}

function crowdSection(route, row, isWeekend) {
  const label = crowdLabel(row.crowd);
  return `<p>${label ? `Attesa <b>${label}</b> per un ${isWeekend ? 'giorno di weekend' : 'giorno feriale'}.` : 'Affollamento n.d.'}
    ${isNum(route.rps) ? `In media ${n1(route.rps)} relazioni per inverno su questa gita, ${n1(route.cluster_rps)} sul suo punto di partenza; ${plural(route.recent_7d, 'relazione', 'relazioni')} negli ultimi 7 giorni.` : ''}</p>
    <p class="note">Le festività non sono considerate.</p>`;
}

function siblingsSection(siblings) {
  const shown = siblings.slice(0, 12).map((x) => `<li><a href="${esc(routeUrl(x.route))}" target="_blank" rel="noopener">${esc(x.route.title)}</a>
    <span class="muted">· ${metres(x.route.drop)} · ${esc(x.route.grade)} · neve ${n1(x.row.snow)} · pericolo ${x.row.danger ?? 'n.d.'}${x.row.core ? ' · zona critica' : ''}</span></li>`);
  if (siblings.length > 12) shown.push(`<li class="muted">e altre ${siblings.length - 12}</li>`);
  return `<ul class="siblings">${shown.join('')}</ul>`;
}

/** @param ctx {crowdMode, day: meta of the selected day, siblings: other listed routes from the same car park} */
export function routeDetail(item, ctx) {
  const r = item.route, z = item.zone || {};
  const parts = [
    section(`Pericolo valanghe <span class="muted">· ${esc(z.name || r.zone)}</span>`, dangerSection(item), ' span-2'),
    section('Neve', snowSection(item.row)),
    section('Meteo del giorno', weatherSection(z.weather)),
    section('Innevamento alla partenza', coverSection(r, item.row, z.snow_line)),
    section('Perché è in questa posizione', scoreSection(item, ctx.crowdMode)),
    section('Relazioni recenti usate', reportsSection(item.row, r, ctx.day.date)),
    section('Affollamento', crowdSection(r, item.row, ctx.day.is_weekend)),
  ];
  if (ctx.siblings.length) parts.push(section('Altre gite dallo stesso parcheggio', siblingsSection(ctx.siblings), ' span-2'));
  parts.push(`<div class="detail-actions">
    <a class="btn btn-primary" href="${esc(routeUrl(r))}" target="_blank" rel="noopener">Itinerario su Gulliver ${ICON.ext}</a>
    <button type="button" class="btn btn-outline" data-act="locate" data-id="${item.id}">${ICON.pin} Mostra sulla mappa</button>
    <a class="btn btn-ghost" href="${AINEVA_URL}" target="_blank" rel="noopener">Bollettino AINEVA ${ICON.ext}</a>
  </div>`);
  return `<div class="detail-grid">${parts.join('')}</div>`;
}

// ---------- map popups ----------

export function routePopup(item, rank) {
  const d = item.row, dg = item.zone?.danger;
  return `<div class="pop"><p class="pop-title"><b>${rank}.</b> ${esc(item.route.title)}</p>
    <p>${metres(item.route.drop)} · ${esc(item.route.grade)} · ${esc(item.route.exposure)}</p>
    <p>Neve <b>${n1(d.snow)}/5</b> · pericolo ${dangerChip(d.danger)}${dg?.estimated ? ' stima' : ''}${d.core ? ' · <b>zona critica</b>' : ''}</p>
    <button type="button" class="btn btn-outline btn-sm" data-act="goto" data-id="${item.id}">Vedi nella lista</button></div>`;
}

export function zonePopup(id, zone, { routeCount, region, selected }) {
  const dg = zone?.danger, w = zone?.weather, line = zone?.snow_line;
  const danger = dg
    ? `<p>${dangerBadge(dg.max, { estimated: dg.estimated, method: dg.method })}</p>
       ${dg.bands?.length > 1 ? `<p class="muted">${dg.bands.map((b) => `${elevationRange(b[0], b[1])}${PERIOD[b[3]] || ''}: ${b[2]}`).join(' · ')}</p>` : ''}
       ${dg.problems?.length ? `<p>Problemi: ${dg.problems.map((p) => esc(problemLabel(p.type))).join(', ')}</p>` : ''}`
    : '<p>Pericolo non disponibile.</p>';
  const weather = w ? `<p>${ICON[sky(w).key]} ${esc(sky(w).label)}, ${n1(w.t)}°C a 2000 m, raffiche ${n0(w.gust)} km/h</p>` : '';
  return `<div class="pop"><p class="pop-title"><b>${esc(zoneName(id))}</b> <span class="muted">· ${esc(region)}</span></p>
    ${danger}${weather}${isNum(line?.m) ? `<p>Quota neve circa ${metres(line.m)}</p>` : ''}
    <button type="button" class="btn btn-primary btn-sm" data-act="zone-filter" data-zone="${esc(id)}">${selected ? 'Mostra tutte le zone' : `Solo questa zona (${plural(routeCount, 'gita', 'gite')})`}</button></div>`;
}

export function zoneTooltip(id, zone) {
  const name = esc(zoneName(id));
  if (!zone?.danger) return `${name}: pericolo n.d.`;
  return `<b>${name}</b>: grado ${zone.danger.max ?? '?'}${zone.danger.estimated ? ' (stima)' : ''}`;
}
