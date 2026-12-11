// HTML of the page-level parts: day selector, danger-source status, data freshness, map legend, info dialog.

import {
  esc, isNum, n0, n2, pct, plural, DANGER, ICON, shortDay, dayMonth, longDay, dateTime, relativeDay, localISO,
} from '../format.js';

const AINEVA_LINK = '<a href="https://bollettini.aineva.it" target="_blank" rel="noopener">bollettino ufficiale AINEVA</a>';
const zones = (n) => plural(n, 'zona', 'zone');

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

const SOURCE_TAG = { official: 'Bollettino', mixed: 'Bollettino + stima', estimate: 'Stima', missing: 'Pericolo n.d.' };

export function dayTabs(days, selected) {
  return days.map((d, i) => {
    const { kind } = dangerSource(d);
    const name = d.date ? relativeDay(d.date) : ['Oggi', 'Domani', 'Dopodomani'][i] ?? `Giorno ${i + 1}`;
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
  const when = dayMeta.date ? longDay(dayMeta.date) : 'questo giorno';

  let title;
  if (src.kind === 'official') {
    const published = all.map((z) => z.danger.published).filter(Boolean).sort().at(-1);
    title = `<b>Pericolo dal ${AINEVA_LINK}</b>${published ? `, pubblicato ${esc(dateTime(published))}` : ''}.`;
  } else if (src.kind === 'mixed') {
    title = `<b>Bollettino ufficiale in ${zones(src.official)}, stima del modello in ${zones(src.estimated)}.</b>`;
  } else if (src.kind === 'estimate') {
    title = `<b>Pericolo stimato dal modello</b>: il bollettino per ${esc(when)} non è ancora uscito.`;
  } else {
    title = `<b>Pericolo valanghe non disponibile</b> per ${esc(when)}.`;
  }

  const warnings = [];
  if (src.rough) warnings.push(`In ${zones(src.rough)} manca un bollettino da oltre 7 giorni: stima grezza dal solo meteo, giusta circa 6 volte su 10.`);
  if (src.missing) warnings.push(`${zones(src.missing)} senza dato di pericolo: le gite sono nascoste, salvo attivare «Mostra anche le gite senza dato di pericolo».`);
  if (src.kind === 'official' && dayMeta.date && dayMeta.date < localISO(new Date())) warnings.push('Questo giorno è già passato.');

  let explain = '';
  if (horizon.length) {
    const horizons = [...new Set(horizon.map((z) => z.danger.horizon).filter(isNum))].sort();
    const sources = [...new Set(horizon.map((z) => z.danger.source_date).filter(Boolean))].sort();
    const accuracy = horizons
      .map((h) => (horizonAccuracy(h) ? `${pct(horizonAccuracy(h))} a +${plural(h, 'giorno', 'giorni')}` : null))
      .filter(Boolean);
    explain = `<details class="status-more"><summary>Come è stimato</summary>
      <p>AINEVA pubblica il bollettino verso le 17 del giorno prima. Fino ad allora il grado è stimato partendo dall'ultimo bollettino${sources.length ? ` (${esc(sources.map(dayMonth).join(', '))})` : ''} e dalle previsioni meteo, e <b>non scende mai sotto l'ultimo grado pubblicato</b>.${accuracy.length ? ` Nei test il grado stimato è giusto nel ${accuracy.join(', ')} dei casi.` : ''}</p></details>`;
  }

  const icon = src.kind === 'official' ? ICON.check : ICON.warn;
  return {
    kind: src.kind,
    html: `<span class="status-icon" aria-hidden="true">${icon}</span>
      <div class="status-text">
        <p>${title} <span class="status-disclaimer">Un aiuto alla scelta: non sostituisce il bollettino né le decisioni sul terreno.</span></p>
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
  if (ageHours === null) out.push('Non è nota la data di generazione dei dati.');
  else if (ageHours > 24) {
    const age = ageHours > 48 ? `${n0(ageHours / 24)} giorni` : 'un giorno';
    out.push(`<b>Dati vecchi:</b> generati ${esc(dateTime(meta.generated_at))}, più di ${age} fa. Controlla il bollettino ufficiale.`);
  }
  if (src.gulliver?.status === 'error') out.push('Le ultime relazioni Gulliver non sono state scaricate: la neve si basa su relazioni meno recenti.');
  if (src.bulletins?.errors > 0) out.push('Alcuni bollettini non sono stati scaricati in questo aggiornamento.');
  if (src.weather?.archive_ok === false) out.push('Archivio meteo non disponibile: per i giorni passati è stata usata la previsione.');
  return out;
}

export function footerText(meta) {
  const src = meta.sources || {};
  return `Dati aggiornati ${dateTime(meta.generated_at)} · ultimo bollettino ${shortDay(src.bulletins?.latest_bulletin_day)} · ultima relazione Gulliver ${shortDay(src.gulliver?.latest_report_date)}.`;
}

export function mapLegend() {
  return `${[1, 2, 3, 4, 5].map((l) => `<span class="lg"><span class="dg dg-${l} dg-sm">${l}</span>${DANGER[l]}</span>`).join('')}
    <span class="lg"><span class="swatch-est"></span>tratteggio = stima</span>`;
}

const GULLIVER_STATUS = {
  ok: 'aggiornate', cached: 'dalla copia locale', error: 'errore nel download', 'stopped at the page limit': 'parziali (limite pagine)',
};

/** Content of the "Come funziona" dialog; every number comes from meta.json. */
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
    return model ? `<li>+${plural(h, 'giorno', 'giorni')}: grado giusto nel <b>${pct(model.accuracy)}</b> dei casi${last ? ` (ripetere l'ultimo grado: ${pct(last.accuracy)})` : ''}</li>` : '';
  };

  const backtest = models.ranking_backtest || [];
  const ranking = (method) => backtest.find((x) => x.method === method) || {};
  const blend = ranking('blend'), random = ranking('random'), popular = ranking('popularity');

  const total = weights.snow + weights.weather + weights.cover || 1;

  return `
  <section><h3>In breve</h3>
    <p>Per ogni giorno la pagina ordina circa ${n0(routeCount)} itinerari Gulliver di Piemonte e Valle d'Aosta per <b>neve attesa</b>, <b>meteo</b> e <b>innevamento alla partenza</b>, e nasconde quelli oltre il <b>grado di pericolo</b> che scegli. È un aiuto a restringere la scelta: <b>non sostituisce il ${AINEVA_LINK} né le decisioni sul terreno.</b></p></section>
  <section><h3>Il punteggio</h3>
    <p class="formula">punteggio = ${pct(weights.snow / total)} neve + ${pct(weights.weather / total)} meteo + ${pct(weights.cover / total)} innevamento</p>
    <ul>
      <li><b>Neve</b>: modello allenato su ${n0(models.snow?.n_reports)} relazioni Gulliver dal 2010 (meteo dei giorni precedenti, quota, esposizione, periodo, più indici fisici: sole sul versante, cicli di rigelo, densità della neve fresca, vento sopra e sottovento), combinato con le relazioni degli ultimi 10 giorni su gite vicine e simili. Una relazione conta meno se è vecchia, lontana, con esposizione o quota diverse, o se da allora ha nevicato, piovuto o fatto caldo.</li>
      <li><b>Meteo</b>: nuvolosità, raffiche, precipitazioni e temperatura a 2000 m tra le 8 e le 16.</li>
      <li><b>Innevamento</b>: penalità per i metri di portage tra la partenza e la quota neve stimata.</li>
      <li><b>Affollamento</b>: conta solo se scegli di evitare o preferire le gite frequentate (15% del punteggio).</li>
      <li><b>Pericolo valanghe: è un filtro, mai un voto.</b> «Zona critica» vuol dire che esposizione e quota della gita ricadono in un problema valanghivo del bollettino.</li>
    </ul></section>
  <section><h3>Quanto ci si può fidare</h3>
    <ul>
      <li><b>Neve: utile per ordinare, non precisa.</b> Sulla stagione 2025/26, non usata per allenarlo, il modello sbaglia il voto in media di <b>${n2(rating.mae)}</b> stelle, contro ${n2(baseline.mae)} dicendo sempre la media e ${n2(monthly.mae)} con la media del mese (correlazione di Spearman ${n2(rating.spearman)}).</li>
      <li>Tipo di neve: giusto nel ${pct(family.accuracy)} dei casi, contro ${pct(familyBase.accuracy)} dicendo sempre il tipo più frequente.</li>
      <li>Classifica provata a posteriori su ${n0(blend.days)} giorni: tra le prime 3 gite il ${pct(blend['precision@3'])} ha poi avuto neve da 4 stelle in su, contro il ${pct(random['precision@3'])} scegliendo a caso e il ${pct(popular['precision@3'])} scegliendo le più frequentate.</li>
      <li>Pericolo oltre il bollettino:<ul>${[1, 2, 3].map(horizonRow).join('')}</ul></li>
    </ul></section>
  <section><h3>Limiti</h3>
    <ul>
      <li>Il bollettino descrive una zona, non un pendio. I gradi stimati sono l'uscita di un modello, non un bollettino.</li>
      <li>Le relazioni sono sbilanciate verso le belle giornate e i voti sono soggettivi.</li>
      <li>Un solo punto meteo per zona, a 2000 m.</li>
      <li>La quota neve viene dalle relazioni recenti e non è prevista.</li>
    </ul></section>
  <section><h3>Aggiornamento dei dati</h3>
    <dl class="kv kv-wide">
      <div><dt>Dati generati</dt><dd>${esc(dateTime(meta.generated_at))}</dd></div>
      <div><dt>Ultimo bollettino AINEVA</dt><dd>valido ${esc(shortDay(src.bulletins?.latest_bulletin_day))}, pubblicato ${esc(dateTime(src.bulletins?.latest_publication))}</dd></div>
      <div><dt>Previsione meteo</dt><dd>scaricata ${esc(dateTime(src.weather?.forecast_fetched))}</dd></div>
      <div><dt>Relazioni Gulliver</dt><dd>ultima del ${esc(shortDay(src.gulliver?.latest_report_date))}, ${esc(GULLIVER_STATUS[src.gulliver?.status] || src.gulliver?.status || 'n.d.')}</dd></div>
    </dl></section>
  <section><h3>Fonti</h3>
    <p>Bollettini <a href="https://bollettini.aineva.it" target="_blank" rel="noopener">AINEVA</a> (open data) · meteo <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0) · micro-regioni <a href="https://www.avalanches.org" target="_blank" rel="noopener">EAWS</a> · itinerari e relazioni <a href="https://www.gulliver.it" target="_blank" rel="noopener">Gulliver</a>, su autorizzazione: i testi non sono ripubblicati · mappa © OpenStreetMap, OpenTopoMap.</p></section>`;
}
