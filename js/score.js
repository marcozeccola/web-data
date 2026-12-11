// Route scoring and filtering: pure functions, no DOM.
//
// Default score (see web/data/README.md): 0.6·(snow − 1)/4 + 0.25·weather + 0.15·cover.
// Avalanche danger is deliberately never part of the score: it only filters routes out.

import { isNum } from './format.js';

export const GRADES = ['MS', 'MSA', 'BS', 'BSA', 'OS', 'OSA'];
export const EXPOSURES = ['Nord', 'Nord-Est', 'Est', 'Sud-Est', 'Sud', 'Sud-Ovest', 'Ovest', 'Nord-Ovest', 'Varie', 'Tutte'];

const COMPONENTS = ['snow', 'weather', 'cover'];

/** Share of the score given to crowding when the user wants to avoid or prefer busy routes. */
export const CROWD_WEIGHT = 0.15;

/** A missing component counts as neutral, so the route is neither rewarded nor buried. */
export const MISSING_VALUE = 0.5;

export function makePresets(metaWeights = {}) {
  const num = (v, fallback) => (isNum(v) ? v : fallback);
  return {
    neve: {
      label: 'La neve prima di tutto',
      snow: num(metaWeights.snow, 0.6), weather: num(metaWeights.weather, 0.25), cover: num(metaWeights.snow_cover, 0.15),
    },
    equi: { label: 'Equilibrato', snow: 0.45, weather: 0.35, cover: 0.2 },
    sole: { label: 'Voglio il bel tempo', snow: 0.35, weather: 0.5, cover: 0.15 },
    piedi: { label: 'Poco portage', snow: 0.45, weather: 0.2, cover: 0.35 },
    custom: { label: 'Personalizzato' },
  };
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/** Components on a 0–1 scale; null when the data file has no value. */
function components(row) {
  return {
    snow: isNum(row.snow) ? clamp01((row.snow - 1) / 4) : null,
    weather: isNum(row.weather) ? clamp01(row.weather) : null,
    cover: isNum(row.cover) ? clamp01(row.cover) : null,
  };
}

let defaultWeights = null;

/** Weights the data file's `score` column was computed with (meta.weights). */
export function setDefaultWeights(w) { defaultWeights = w; }

/**
 * Score of one route for one day.
 * @param row      route row of a day file
 * @param weights  {snow, weather, cover}, any positive scale: normalised to sum 1
 * @param crowdMode 'avoid' | 'any' | 'prefer'
 */
export function scoreRow(row, weights, crowdMode) {
  const c = components(row);
  const total = COMPONENTS.reduce((t, k) => t + Math.max(0, weights[k] || 0), 0);
  const missing = COMPONENTS.filter((k) => c[k] === null);

  let base = 0;
  const parts = COMPONENTS.map((k) => {
    const weight = total > 0 ? Math.max(0, weights[k] || 0) / total : 0;
    const used = c[k] ?? MISSING_VALUE;
    base += weight * used;
    return { key: k, weight, value: c[k], contrib: weight * used };
  });

  // Crowd modes blend in a fixed share of (1 − crowd) or crowd, keeping the score on 0–1.
  let crowdW = 0, crowdContrib = 0;
  if (crowdMode === 'avoid' || crowdMode === 'prefer') {
    crowdW = CROWD_WEIGHT;
    const value = isNum(row.crowd) ? (crowdMode === 'avoid' ? 1 - row.crowd : row.crowd) : MISSING_VALUE;
    crowdContrib = CROWD_WEIGHT * value;
    for (const p of parts) { p.weight *= 1 - CROWD_WEIGHT; p.contrib *= 1 - CROWD_WEIGHT; }
  }

  // The file's components are rounded to 2–3 decimals while its `score` was computed before
  // rounding, so recomputing alone drifts by up to ~0.002 and can swap near-ties. Anchoring on the
  // file score makes the default ranking identical to the server's; other weights shift it by the
  // recomputed difference. A gap above 0.01 means the two disagree: trust the components then.
  let anchor = 0;
  if (defaultWeights && isNum(row.score) && !missing.length) {
    const d = defaultWeights;
    const recomputed = (d.snow * c.snow + d.weather * c.weather + d.cover * c.cover) / (d.snow + d.weather + d.cover);
    anchor = row.score - recomputed;
    if (Math.abs(anchor) > 0.01) anchor = 0;
  }

  const score = total > 0 ? (base + anchor) * (1 - crowdW) + crowdContrib : null;
  return { score, parts, crowdW, crowdContrib, missing };
}

export function normText(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[’`´]/g, "'")
    .toLowerCase();
}

/**
 * Why a route is hidden, or null when it passes. Danger checks come last, so their counts mean
 * "would match every other filter but is hidden for safety", which is what the summary reports.
 */
export function excludeReason(item, f) {
  const r = item.route, d = item.row;
  if (f.q && !item.search.includes(f.q)) return 'q';
  if (f.zone && r.zone !== f.zone) return 'zone';
  if (f.region && item.region !== f.region) return 'region';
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
