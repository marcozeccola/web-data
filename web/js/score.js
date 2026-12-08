// Scoring and filtering. Pure functions, no DOM.
// Default score (data contract): 0.6·(snow−1)/4 + 0.25·weather + 0.15·cover; danger is never in it.

export const GRADES = ['MS', 'MSA', 'BS', 'BSA', 'OS', 'OSA'];
export const EXPOSURES = ['Nord', 'Nord-Est', 'Est', 'Sud-Est', 'Sud', 'Sud-Ovest', 'Ovest', 'Nord-Ovest', 'Varie', 'Tutte'];

// Weight of the crowd term in the two non-neutral modes (on the 0-1 score scale).
export const CROWD_W = 0.15;
// Value used for a missing (null) component.
export const MISSING_VALUE = 0.5;

export function makePresets(metaWeights) {
  const w = metaWeights || {};
  const def = {
    snow: num(w.snow, 0.6), weather: num(w.weather, 0.25), cover: num(w.snow_cover, 0.15),
  };
  return {
    neve: { label: 'La neve prima di tutto', ...def },
    equi: { label: 'Equilibrato', snow: 0.45, weather: 0.35, cover: 0.2 },
    sole: { label: 'Voglio il bel tempo', snow: 0.35, weather: 0.5, cover: 0.15 },
    piedi: { label: 'Poco portage', snow: 0.45, weather: 0.2, cover: 0.35 },
    custom: { label: 'Personalizza…' },
  };
}

function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }

/** Component values on 0-1 (null when missing). */
export function components(row) {
  return {
    snow: isNum(row.snow) ? clamp01((row.snow - 1) / 4) : null,
    weather: isNum(row.weather) ? clamp01(row.weather) : null,
    cover: isNum(row.cover) ? clamp01(row.cover) : null,
  };
}

/**
 * Score of one route row.
 * weights: {snow, weather, cover} (any positive scale, normalised to sum 1 over available components)
 * crowdMode: 'avoid' | 'any' | 'prefer'
 */
export function scoreRow(row, weights, crowdMode) {
  const c = components(row);
  const keys = ['snow', 'weather', 'cover'];
  let tot = 0;
  for (const k of keys) tot += Math.max(0, weights[k] || 0);
  const parts = [];
  let base = 0;
  const missing = [];
  for (const k of keys) {
    const w = Math.max(0, weights[k] || 0);
    const wn = tot > 0 ? w / tot : 0;
    // a missing component counts as neutral (0.5): neither rewarded nor buried
    const v = c[k] === null ? MISSING_VALUE : c[k];
    if (c[k] === null) missing.push(k);
    base += wn * v;
    parts.push({ key: k, weight: wn, value: c[k], used: v, contrib: wn * v });
  }
  // Crowd modes blend in a 15% crowd term so the score stays on 0-1:
  //   avoid: 0.85·base + 0.15·(1 − crowd)   prefer: 0.85·base + 0.15·crowd
  // (same ranking as base ∓ 0.176·crowd). "any" leaves the default score untouched.
  let crowdContrib = 0, crowdW = 0;
  if (crowdMode === 'avoid' || crowdMode === 'prefer') {
    crowdW = CROWD_W;
    const cv = isNum(row.crowd) ? (crowdMode === 'avoid' ? 1 - row.crowd : row.crowd) : MISSING_VALUE;
    crowdContrib = CROWD_W * cv;
    for (const p of parts) { p.weight *= 1 - CROWD_W; p.contrib *= 1 - CROWD_W; }
  }
  // Anchor on the file's `score` (computed from unrounded components): the shipped components are rounded
  // to 2-3 decimals, so recomputing alone drifts by up to ~0.002. With the default weights this makes the
  // browser score equal to the file's; other weights move it by the recomputed difference.
  let anchor = 0;
  if (defaults && isNum(row.score) && !missing.length) {
    const d = defaults, dt = d.snow + d.weather + d.cover;
    const def = (d.snow * c.snow + d.weather * c.weather + d.cover * c.cover) / dt;
    anchor = row.score - def;
    if (Math.abs(anchor) > 0.01) anchor = 0; // components and score disagree: trust the components
  }
  const score = tot > 0 ? (base + anchor) * (1 - crowdW) + crowdContrib : null;
  return { score, parts, crowdContrib, crowdW, missing, anchor };
}

let defaults = null;
/** Default weights (meta.weights), used to anchor on the file score. */
export function setDefaultWeights(w) { defaults = w; }

export function isNum(v) { return typeof v === 'number' && isFinite(v); }
function clamp01(x) { return Math.min(1, Math.max(0, x)); }

export function normText(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[’'`´]/g, "'").toLowerCase();
}

/**
 * Why an item is excluded (null = passes). Danger reasons are checked last, so their counts mean
 * "would match the other filters but is hidden for safety".
 */
export function excludeReason(it, f) {
  const r = it.route, d = it.row;
  if (f.q && !it.search.includes(f.q)) return 'q';
  if (f.zone && r.zone !== f.zone) return 'zone';
  if (f.region && it.region !== f.region) return 'region';
  if (!isNum(r.drop) || r.drop < f.dmin || r.drop > f.dmax) return 'drop';
  if (f.grades && !f.grades.has(r.grade)) return 'grade';
  if (f.expo && !f.expo.has(r.exposure)) return 'expo';
  if (f.smin > 0 && !(isNum(r.alt_start) && r.alt_start >= f.smin)) return 'smin';
  if (f.port >= 0 && !(isNum(d.portage) && d.portage <= f.port)) return 'port';
  if (!isNum(d.danger)) return f.unk ? null : 'unk';
  if (d.danger > f.pmax) return 'danger';
  if (f.core && d.core) return 'core';
  return null;
}
