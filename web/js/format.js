// Italian labels, number/date formatting and inline SVG icons.

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const nf0 = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const n0 = (v, fallback = '–') => (isNum(v) ? nf0.format(v) : fallback);
export const n1 = (v, fallback = '–') => (isNum(v) ? nf1.format(v) : fallback);
export const n2 = (v, fallback = '–') => (isNum(v) ? nf2.format(v) : fallback);
export const pct = (v, fallback = '–') => (isNum(v) ? `${nf0.format(v * 100)}%` : fallback);
export const metres = (v, fallback = '–') => (isNum(v) ? `${nf0.format(v)} m` : fallback);
export const plural = (n, one, many) => `${n0(n)} ${n === 1 ? one : many}`;

// ---------- domain labels ----------

export const DANGER = { 1: 'Debole', 2: 'Moderato', 3: 'Marcato', 4: 'Forte', 5: 'Molto forte' };

const PROBLEM = {
  new_snow: 'Neve fresca',
  wind_slab: 'Neve ventata',
  persistent_weak_layers: 'Strati deboli persistenti',
  wet_snow: 'Neve bagnata',
  gliding_snow: 'Valanghe di slittamento',
  cornices: 'Cornici',
  no_distinct_avalanche_problem: 'Nessun problema evidente',
  favourable_situation: 'Situazione favorevole',
};
export const problemLabel = (type) => PROBLEM[type] || String(type || '').replace(/_/g, ' ');

export const TENDENCY = { steady: 'stabile', increasing: 'in aumento', decreasing: 'in diminuzione' };
export const PERIOD = { all: '', am: ' (mattino)', pm: ' (pomeriggio)' };

// Bulletins use English compass codes; routes use Italian words. ASPECTS is clockwise from north.
export const ASPECTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const ASPECT_IT = { N: 'N', NE: 'NE', E: 'E', SE: 'SE', S: 'S', SW: 'SO', W: 'O', NW: 'NO' };
export const EXPOSURE_SHORT = {
  Nord: 'N', 'Nord-Est': 'NE', Est: 'E', 'Sud-Est': 'SE', Sud: 'S', 'Sud-Ovest': 'SO', Ovest: 'O', 'Nord-Ovest': 'NO',
  Varie: 'Varie', Tutte: 'Tutte',
};
const EXPOSURE_ASPECT = {
  Nord: 'N', 'Nord-Est': 'NE', Est: 'E', 'Sud-Est': 'SE', Sud: 'S', 'Sud-Ovest': 'SW', Ovest: 'W', 'Nord-Ovest': 'NW',
};

export const GRADE_LABEL = {
  MS: 'medio sciatore', MSA: 'medio sciatore, alpinistico',
  BS: 'buon sciatore', BSA: 'buon sciatore, alpinistico',
  OS: 'ottimo sciatore', OSA: 'ottimo sciatore, alpinistico',
};

// The snow model predicts five families, each grouping some of Gulliver's snow categories.
export const SNOW_FAMILY = {
  powder: { label: 'Polverosa', cats: 'Polverosa' },
  spring: { label: 'Trasformata', cats: 'Primaverile / trasformata' },
  compact: { label: 'Farinosa compatta / ventata', cats: 'Farinosa compatta, farinosa ventata, crosta da rigelo portante' },
  crust: { label: 'Crosta', cats: 'Crosta da vento / sastrugi, crosta da rigelo non portante' },
  wet_heavy: { label: 'Bagnata / pesante', cats: 'Bagnata, polverosa pesante' },
};
export const familyLabel = (f) => SNOW_FAMILY[f]?.label ?? 'tipo n.d.';

export const CONFIDENCE = { high: 'alta', medium: 'media', low: 'bassa' };
export const COMPONENT = { snow: 'Neve', weather: 'Meteo', cover: 'Innevamento alla partenza' };

export function crowdLabel(crowd) {
  if (!isNum(crowd)) return null;
  if (crowd < 0.25) return 'poco frequentata';
  return crowd < 0.6 ? 'frequentata' : 'molto frequentata';
}

export function elevationRange(lo, hi) {
  if (lo == null && hi == null) return 'tutte le quote';
  if (lo == null) return `sotto ${n0(hi)} m`;
  if (hi == null) return `sopra ${n0(lo)} m`;
  return `${n0(lo)}–${n0(hi)} m`;
}

// ---------- dates ----------
// Data files carry plain YYYY-MM-DD days in Europe/Rome; parsing them at local noon keeps the
// calendar day stable whatever the browser's time zone.

export function parseDate(s) {
  if (!s) return null;
  const [y, mo, d] = String(s).slice(0, 10).split('-').map(Number);
  return y && mo && d ? new Date(y, mo - 1, d, 12) : null;
}

export function localISO(d) {
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const formatDay = (s, opts) => parseDate(s)?.toLocaleDateString('it-IT', opts) ?? '–';

/** "sab 28 nov" */
export const shortDay = (s) => formatDay(s, { weekday: 'short', day: 'numeric', month: 'short' });
/** "28 nov" */
export const dayMonth = (s) => formatDay(s, { day: 'numeric', month: 'short' });
/** "sabato 28 novembre" */
export const longDay = (s) => formatDay(s, { weekday: 'long', day: 'numeric', month: 'long' });

/** Timestamp shown in Italian time; a timestamp without offset is taken as UTC. */
export function dateTime(iso) {
  if (!iso) return '–';
  const d = new Date(/(Z|[+-]\d\d:\d\d)$/.test(iso) ? iso : `${iso}Z`);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('it-IT', {
    timeZone: 'Europe/Rome', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

/** "Oggi", "Domani", "Dopodomani", "Ieri" or the weekday name. */
export function relativeDay(s, now = new Date()) {
  const d = parseDate(s);
  if (!d) return '–';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  const diff = Math.round((d - today) / 86_400_000);
  const named = { [-1]: 'Ieri', 0: 'Oggi', 1: 'Domani', 2: 'Dopodomani' }[diff];
  return named ?? d.toLocaleDateString('it-IT', { weekday: 'long' }).replace(/^./, (c) => c.toUpperCase());
}

/** Sky in plain words, from cloud cover and precipitation during the day. */
export function sky(w) {
  if (!w) return { key: 'na', label: 'meteo n.d.' };
  const { cloud, precip, snowfall } = w;
  if (isNum(snowfall) && snowfall >= 1) return { key: 'snow', label: `neve ${n0(snowfall)} cm` };
  if (isNum(precip) && precip >= 1) return { key: 'rain', label: `pioggia ${n1(precip)} mm` };
  if (!isNum(cloud)) return { key: 'na', label: 'nuvolosità n.d.' };
  if (cloud < 20) return { key: 'sun', label: 'sereno' };
  if (cloud < 50) return { key: 'part', label: 'poco nuvoloso' };
  if (cloud < 80) return { key: 'part', label: 'nuvoloso' };
  return { key: 'cloud', label: 'coperto' };
}

// ---------- icons ----------

const svg = (body, cls = 'ic') => `<svg viewBox="0 0 20 20" aria-hidden="true" class="${cls}">${body}</svg>`;
const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';

export const ICON = {
  sun: svg(`<circle cx="10" cy="10" r="3.6" fill="currentColor"/><path d="M10 1.8v2.4M10 15.8v2.4M1.8 10h2.4M15.8 10h2.4M4.2 4.2l1.7 1.7M14.1 14.1l1.7 1.7M4.2 15.8l1.7-1.7M14.1 5.9l1.7-1.7" ${STROKE}/>`),
  part: svg(`<circle cx="7.5" cy="7.5" r="3" fill="currentColor"/><path d="M6.5 17h8.2a3 3 0 0 0 .3-6 4.2 4.2 0 0 0-8 1.2A2.4 2.4 0 0 0 6.5 17z" fill="#fff" stroke="currentColor" stroke-width="1.5"/>`),
  cloud: svg(`<path d="M5.5 16h9.2a3.3 3.3 0 0 0 .3-6.6 4.8 4.8 0 0 0-9.2 1.3A2.7 2.7 0 0 0 5.5 16z" ${STROKE}/>`),
  snow: svg(`<path d="M10 2v16M3.1 6l13.8 8M3.1 14l13.8-8" ${STROKE}/>`),
  rain: svg(`<path d="M5.5 12h9.2a3.3 3.3 0 0 0 .3-6.6 4.8 4.8 0 0 0-9.2 1.3A2.7 2.7 0 0 0 5.5 12z" ${STROKE}/><path d="m7 14.5-1 2.5M10.5 14.5l-1 2.5M14 14.5l-1 2.5" ${STROKE}/>`),
  na: svg('<circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2 2"/>'),
  wind: svg(`<path d="M2 8h10a2.5 2.5 0 1 0-2.5-2.5M2 12h13a2.5 2.5 0 1 1-2.5 2.5" ${STROKE}/>`),
  boot: svg(`<path d="M6 2.5h5v7.2l4.6 2.3c.9.5 1.4 1.3 1.4 2.3V16H3v-3.3L6 11zM3 18h14" ${STROKE}/>`),
  warn: svg('<path d="M10 2.2 1.6 17.4h16.8z" fill="currentColor"/><path d="M10 8v4.4M10 14.6v.1" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/>'),
  check: svg(`<path d="m4 10.5 4 4 8-9" ${STROKE} stroke-width="2"/>`),
  info: svg(`<circle cx="10" cy="10" r="8" ${STROKE}/><path d="M10 9v5M10 6.2v.1" ${STROKE} stroke-width="1.9"/>`),
  search: svg(`<circle cx="8.5" cy="8.5" r="5.8" ${STROKE}/><path d="m13 13 4.5 4.5" ${STROKE}/>`),
  sliders: svg(`<path d="M3 5h14M3 10h14M3 15h14" ${STROKE}/><circle cx="7" cy="5" r="1.8" fill="#fff" stroke="currentColor" stroke-width="1.6"/><circle cx="13" cy="10" r="1.8" fill="#fff" stroke="currentColor" stroke-width="1.6"/><circle cx="8" cy="15" r="1.8" fill="#fff" stroke="currentColor" stroke-width="1.6"/>`),
  map: svg(`<path d="m2.5 5 5-2 5 2 5-2v12l-5 2-5-2-5 2zM7.5 3v12M12.5 5v12" ${STROKE}/>`),
  list: svg(`<path d="M7 5h10M7 10h10M7 15h10M3 5h.1M3 10h.1M3 15h.1" ${STROKE} stroke-width="1.8"/>`),
  close: svg(`<path d="m5 5 10 10M15 5 5 15" ${STROKE} stroke-width="1.8"/>`),
  chevron: svg(`<path d="m5 7.5 5 5 5-5" ${STROKE} stroke-width="1.8"/>`, 'ic chev'),
  ext: svg(`<path d="M8 4H4v12h12v-4M11 3h6v6M17 3l-8 8" ${STROKE}/>`, 'ic ic-sm'),
  pin: svg(`<path d="M10 18s5.5-5.4 5.5-9.5a5.5 5.5 0 0 0-11 0C4.5 12.6 10 18 10 18z" ${STROKE}/><circle cx="10" cy="8.5" r="2" fill="currentColor"/>`),
};

export const sortAspects = (list) => [...(list || [])].sort((a, b) => ASPECTS.indexOf(a) - ASPECTS.indexOf(b));

/** Compass rose with the problem's aspects filled in and a dot on the route's main aspect. */
export function compass(aspects, routeExposure, size = 56) {
  const on = new Set(aspects || []);
  const r = 28, c = 32;
  const rad = (deg) => ((deg - 90) * Math.PI) / 180;
  const point = (deg, radius) => `${(c + radius * Math.cos(rad(deg))).toFixed(1)} ${(c + radius * Math.sin(rad(deg))).toFixed(1)}`;

  const sectors = ASPECTS.map((a, i) => {
    const from = point(i * 45 - 22.5, r), to = point(i * 45 + 22.5, r);
    return `<path d="M${c} ${c}L${from}A${r} ${r} 0 0 1 ${to}Z" class="${on.has(a) ? 'on' : 'off'}"/>`;
  }).join('');

  const routeAspect = EXPOSURE_ASPECT[routeExposure];
  const dot = routeAspect ? (() => {
    const [x, y] = point(ASPECTS.indexOf(routeAspect) * 45, 17).split(' ');
    return `<circle cx="${x}" cy="${y}" r="4.2" class="me"/>`;
  })() : '';

  const label = sortAspects([...on]).map((a) => ASPECT_IT[a]).join(', ') || 'nessuna';
  return `<svg class="compass" viewBox="0 0 64 64" width="${size}" height="${size}" role="img" aria-label="Esposizioni del problema: ${esc(label)}">`
    + `${sectors}<text x="32" y="9.5" text-anchor="middle" class="cn">N</text>${dot}</svg>`;
}
