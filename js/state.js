// User choices (day, filters, sort). Kept in the URL hash so a link reproduces the same list, and
// in localStorage so the next visit starts where the user left off.

import { GRADES, EXPOSURES } from './score.js';

const STORE_KEY = 'dovevado.state.v2';

export const DROP_MIN = 200;
export const DROP_MAX = 2500;

export const DROP_PRESETS = [
  { value: `${DROP_MIN}-${DROP_MAX}`, label: 'Qualsiasi' },
  { value: `${DROP_MIN}-800`, label: 'Fino a 800 m' },
  { value: '800-1200', label: '800 – 1200 m' },
  { value: '1200-1600', label: '1200 – 1600 m' },
  { value: `1600-${DROP_MAX}`, label: 'Oltre 1600 m' },
];

export const DEFAULTS = Object.freeze({
  d: -1,                       // day index; -1 picks today, or tomorrow in the afternoon
  dmin: DROP_MIN, dmax: DROP_MAX,
  pmax: 2,                     // highest accepted danger level
  core: 0,                     // hide routes inside an avalanche problem's aspect and elevation
  unk: 0,                      // show routes whose danger is unknown
  gmax: '',                    // hardest accepted grade, '' = any
  cr: 'any',                   // crowding: avoid | any | prefer
  p: 'neve',                   // weight preset; 'custom' uses ws/ww/wc
  ws: 60, ww: 25, wc: 15,
  q: '', reg: '', z: '', exp: '',
  smin: 0,                     // lowest accepted start elevation
  port: -1,                    // longest accepted portage, -1 = any
  sort: 'score',
  grp: 1,                      // one route per starting point
});

const NUMERIC = new Set(Object.keys(DEFAULTS).filter((k) => typeof DEFAULTS[k] === 'number'));
const CHOICES = {
  cr: ['avoid', 'any', 'prefer'],
  sort: ['score', 'snow', 'weather', 'drop'],
  gmax: ['', ...GRADES],
};

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const keepKnown = (csv, allowed) => csv.split(',').filter((x) => allowed.includes(x)).join(',');

/** State from a query string. Unknown keys and invalid values fall back to the defaults. */
export function parseState(query, presets) {
  const params = new URLSearchParams(query);
  const s = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (!params.has(key)) continue;
    const raw = params.get(key);
    if (NUMERIC.has(key)) {
      const x = Number(raw);
      if (Number.isFinite(x)) s[key] = x;
    } else {
      s[key] = raw;
    }
  }
  for (const [key, allowed] of Object.entries(CHOICES)) if (!allowed.includes(s[key])) s[key] = DEFAULTS[key];
  if (!presets[s.p]) s.p = DEFAULTS.p;
  s.pmax = clamp(Math.round(s.pmax), 1, 5);
  s.dmin = clamp(s.dmin, DROP_MIN, DROP_MAX);
  s.dmax = clamp(s.dmax, DROP_MIN, DROP_MAX);
  if (s.dmin > s.dmax) [s.dmin, s.dmax] = [s.dmax, s.dmin];
  s.exp = keepKnown(s.exp, EXPOSURES);
  return s;
}

export function readState(presets) {
  let query = location.hash.slice(1);
  if (!query) {
    try { query = localStorage.getItem(STORE_KEY) || ''; } catch { /* storage disabled */ }
  }
  return parseState(query, presets);
}

/** Writes only what differs from the defaults, so shared links stay short. */
export function writeState(state) {
  const params = new URLSearchParams();
  for (const key of Object.keys(DEFAULTS)) if (state[key] !== DEFAULTS[key]) params.set(key, state[key]);
  const query = params.toString();
  history.replaceState(null, '', `${location.pathname}${location.search}${query ? `#${query}` : ''}`);
  try { localStorage.setItem(STORE_KEY, query); } catch { /* storage disabled */ }
}

/** Grades up to and including `gmax`, or null for "any". */
export function gradesUpTo(gmax) {
  const i = GRADES.indexOf(gmax);
  return i < 0 ? null : new Set(GRADES.slice(0, i + 1));
}

/** Number of filters that differ from the defaults inside the "Altri filtri" panel. */
export function panelFilterCount(s) {
  return [
    s.core, s.unk, s.cr !== DEFAULTS.cr, s.p !== DEFAULTS.p, s.reg, s.z, s.exp, s.smin, s.port >= 0, !s.grp,
  ].filter(Boolean).length;
}
