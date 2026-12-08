// Labels, formatting and small SVG helpers (Italian UI).

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const nf0 = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const isNum = (v) => typeof v === 'number' && isFinite(v);
export const n0 = (v, d = '–') => (isNum(v) ? nf0.format(v) : d);
export const n1 = (v, d = '–') => (isNum(v) ? nf1.format(v) : d);
export const n2 = (v, d = '–') => (isNum(v) ? nf2.format(v) : d);
export const pct = (v, d = '–') => (isNum(v) ? nf0.format(v * 100) + '%' : d);
export const m = (v, d = '–') => (isNum(v) ? nf0.format(v) + ' m' : d);

export const DANGER = { 1: 'Debole', 2: 'Moderato', 3: 'Marcato', 4: 'Forte', 5: 'Molto forte' };

export const PROBLEM = {
  new_snow: 'Neve fresca',
  wind_slab: 'Neve ventata',
  persistent_weak_layers: 'Strati deboli persistenti',
  wet_snow: 'Neve bagnata',
  gliding_snow: 'Valanghe di slittamento',
  cornices: 'Cornici',
  no_distinct_avalanche_problem: 'Nessun problema evidente',
  favourable_situation: 'Situazione favorevole',
};
export const problemLabel = (t) => PROBLEM[t] || String(t || '').replace(/_/g, ' ');

export const ASPECTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const ASPECT_IT = { N: 'N', NE: 'NE', E: 'E', SE: 'SE', S: 'S', SW: 'SO', W: 'O', NW: 'NO' };
export const EXPO_SHORT = {
  Nord: 'N', 'Nord-Est': 'NE', Est: 'E', 'Sud-Est': 'SE', Sud: 'S', 'Sud-Ovest': 'SO', Ovest: 'O', 'Nord-Ovest': 'NO',
  Varie: 'varie', Tutte: 'tutte',
};
export const EXPO_ASPECT = {
  Nord: 'N', 'Nord-Est': 'NE', Est: 'E', 'Sud-Est': 'SE', Sud: 'S', 'Sud-Ovest': 'SW', Ovest: 'W', 'Nord-Ovest': 'NW',
};

export const FAMILY = {
  powder: { label: 'Polverosa', cats: 'Polverosa' },
  spring: { label: 'Trasformata', cats: 'Primaverile / trasformata' },
  compact: { label: 'Farinosa compatta / ventata', cats: 'Farinosa compatta, farinosa ventata, crosta da rigelo portante' },
  crust: { label: 'Crosta', cats: 'Crosta da vento / sastrugi, crosta da rigelo non portante' },
  wet_heavy: { label: 'Bagnata / pesante', cats: 'Bagnata, polverosa pesante' },
};
export const familyLabel = (f) => (FAMILY[f] ? FAMILY[f].label : 'tipo di neve n.d.');

export const CONF = { high: 'alta', medium: 'media', low: 'bassa' };

export const COMPONENT = { snow: 'Neve', weather: 'Meteo', cover: 'Innevamento alla partenza' };

export const WEEKDAY_IT = { Mon: 'lunedì', Tue: 'martedì', Wed: 'mercoledì', Thu: 'giovedì', Fri: 'venerdì', Sat: 'sabato', Sun: 'domenica' };

export function parseDate(s) {
  if (!s) return null;
  const [y, mo, d] = String(s).slice(0, 10).split('-').map(Number);
  if (!y || !mo || !d) return null;
  return new Date(y, mo - 1, d, 12, 0, 0);
}
export function localISO(d) {
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/** "sab 28 nov" */
export function shortDay(s) {
  const d = parseDate(s);
  return d ? d.toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' }) : '–';
}
/** "sabato 28 novembre" */
export function longDay(s) {
  const d = parseDate(s);
  return d ? d.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' }) : '–';
}
export function dateTime(iso) {
  if (!iso) return '–';
  const d = new Date(String(iso).replace(/(\+\d\d:\d\d|Z)?$/, (z) => z || 'Z'));
  if (isNaN(d)) return String(iso);
  return d.toLocaleString('it-IT', { timeZone: 'Europe/Rome', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
/** Relative label of a date vs. the real current local date. */
export function relDay(s, now = new Date()) {
  const d = parseDate(s);
  if (!d) return '–';
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  const diff = Math.round((d - t) / 86400000);
  if (diff === 0) return 'Oggi';
  if (diff === 1) return 'Domani';
  if (diff === 2) return 'Dopodomani';
  if (diff === -1) return 'Ieri';
  return d.toLocaleDateString('it-IT', { weekday: 'long' }).replace(/^./, (c) => c.toUpperCase());
}

/** Plain-words sky from cloud cover and precipitation. */
export function sky(w) {
  if (!w) return { key: 'na', label: 'meteo n.d.' };
  const { cloud, precip, snowfall } = w;
  if (isNum(snowfall) && snowfall >= 1) return { key: 'snow', label: `nevicate (${n0(snowfall)} cm)` };
  if (isNum(precip) && precip >= 1) return { key: 'rain', label: `precipitazioni (${n1(precip)} mm)` };
  if (!isNum(cloud)) return { key: 'na', label: 'nuvolosità n.d.' };
  if (cloud < 20) return { key: 'sun', label: 'sereno' };
  if (cloud < 50) return { key: 'part', label: 'poco nuvoloso' };
  if (cloud < 80) return { key: 'part', label: 'nuvoloso' };
  return { key: 'cloud', label: 'coperto' };
}

export const ICON = {
  sun: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><circle cx="10" cy="10" r="3.6" fill="currentColor"/><path d="M10 1.8v2.4M10 15.8v2.4M1.8 10h2.4M15.8 10h2.4M4.2 4.2l1.7 1.7M14.1 14.1l1.7 1.7M4.2 15.8l1.7-1.7M14.1 5.9l1.7-1.7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  part: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><circle cx="7.5" cy="7.5" r="3" fill="currentColor"/><path d="M7.5 1.5v1.6M1.5 7.5h1.6M3.3 3.3l1.1 1.1M11.7 3.3l-1.1 1.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M6.5 17h8.2a3 3 0 0 0 .3-6 4.2 4.2 0 0 0-8 1.2A2.4 2.4 0 0 0 6.5 17z" fill="var(--surface)" stroke="currentColor" stroke-width="1.5"/></svg>',
  cloud: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><path d="M5.5 16h9.2a3.3 3.3 0 0 0 .3-6.6 4.8 4.8 0 0 0-9.2 1.3A2.7 2.7 0 0 0 5.5 16z" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  snow: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><path d="M10 2v16M3.1 6l13.8 8M3.1 14l13.8-8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  rain: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><path d="M5.5 12h9.2a3.3 3.3 0 0 0 .3-6.6 4.8 4.8 0 0 0-9.2 1.3A2.7 2.7 0 0 0 5.5 12z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m7 14.5-1 2.5M10.5 14.5l-1 2.5M14 14.5l-1 2.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  na: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2 2"/></svg>',
  wind: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><path d="M2 8h10a2.5 2.5 0 1 0-2.5-2.5M2 12h13a2.5 2.5 0 1 1-2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  people: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><circle cx="7" cy="6" r="2.6" fill="currentColor"/><path d="M2 16.5c0-3 2.2-5 5-5s5 2 5 5z" fill="currentColor"/><circle cx="14" cy="7" r="2.1" fill="currentColor" opacity=".6"/><path d="M12.8 11.8c.4-.1.8-.2 1.2-.2 2.4 0 4 1.7 4 4.4h-3.6" fill="currentColor" opacity=".6"/></svg>',
  boot: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><path d="M6 2.5h5v7.2l4.6 2.3c.9.5 1.4 1.3 1.4 2.3V16H3v-3.3L6 11z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M3 18h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  warn: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><path d="M10 2.2 1.6 17.4h16.8z" fill="currentColor"/><path d="M10 8v4.4M10 14.6v.1" stroke="var(--warn-ink, #000)" stroke-width="1.9" stroke-linecap="round"/></svg>',
  ext: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic ic-sm"><path d="M8 4H4v12h12v-4M11 3h6v6M17 3l-8 8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  pin: '<svg viewBox="0 0 20 20" aria-hidden="true" class="ic"><path d="M10 18s5.5-5.4 5.5-9.5a5.5 5.5 0 0 0-11 0C4.5 12.6 10 18 10 18z" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="10" cy="8.5" r="2" fill="currentColor"/></svg>',
};

export const sortAspects = (a) => [...(a || [])].sort((x, y) => ASPECTS.indexOf(x) - ASPECTS.indexOf(y));

/** Compass rose: highlighted sectors (problem aspects) and an optional route aspect marker. */
export function compass(aspects, routeAspect, size = 64) {
  const set = new Set(sortAspects(aspects));
  const r = 28, c = 32;
  let s = `<svg class="compass" viewBox="0 0 64 64" width="${size}" height="${size}" role="img" aria-label="Esposizioni del problema: ${esc([...set].map((a) => ASPECT_IT[a] || a).join(', ') || 'nessuna')}">`;
  ASPECTS.forEach((a, i) => {
    const a0 = ((i * 45 - 22.5 - 90) * Math.PI) / 180, a1 = ((i * 45 + 22.5 - 90) * Math.PI) / 180;
    const x0 = c + r * Math.cos(a0), y0 = c + r * Math.sin(a0), x1 = c + r * Math.cos(a1), y1 = c + r * Math.sin(a1);
    s += `<path d="M${c} ${c}L${x0.toFixed(1)} ${y0.toFixed(1)}A${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}Z" class="${set.has(a) ? 'on' : 'off'}"/>`;
  });
  s += `<text x="32" y="9.5" text-anchor="middle" class="cn">N</text>`;
  if (routeAspect && EXPO_ASPECT[routeAspect]) {
    const i = ASPECTS.indexOf(EXPO_ASPECT[routeAspect]);
    const a = ((i * 45 - 90) * Math.PI) / 180;
    s += `<circle cx="${(c + 17 * Math.cos(a)).toFixed(1)}" cy="${(c + 17 * Math.sin(a)).toFixed(1)}" r="4.2" class="me"/>`;
  }
  return s + '</svg>';
}
