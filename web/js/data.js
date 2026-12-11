// Loads the static JSON written by src/app_update.py (format: web/data/README.md).

import { normText } from './score.js';

export const store = {
  meta: null,
  routes: new Map(),          // id -> route
  observations: null,         // report id -> report, null when the file is unavailable
  zonesGeo: null,
  zoneNames: new Map(),
  zoneRegion: new Map(),
  days: [],                   // meta.days
  urlPrefix: 'https://www.gulliver.it/itinerari/',
};

const dayCache = new Map();   // day index -> Promise<{items, zones}>

async function getJSON(path) {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new Error(`${path}: JSON non valido`);
  }
}

/** Column-oriented table {cols, rows} to an array of objects. */
function rowsOf(table) {
  if (!Array.isArray(table?.cols) || !Array.isArray(table?.rows)) return [];
  const { cols } = table;
  return table.rows.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? null])));
}

// Zone ids encode the region: IT-21-* Piemonte, IT-23-* Valle d'Aosta.
export function regionOf(zoneId) {
  const known = store.zoneRegion.get(zoneId);
  if (known) return known;
  if (String(zoneId).startsWith('IT-23')) return "Valle d'Aosta";
  if (String(zoneId).startsWith('IT-21')) return 'Piemonte';
  return '';
}

export const zoneName = (id) => store.zoneNames.get(id) || id;
export const routeUrl = (route) => `${store.urlPrefix}${encodeURI(route.slug || '')}/`;

/** Required files: the page cannot work without them, so errors propagate. */
export async function loadCore() {
  const [meta, routes] = await Promise.all([getJSON('data/meta.json'), getJSON('data/routes.json')]);
  store.meta = meta;
  if (routes.url_prefix) store.urlPrefix = routes.url_prefix;
  for (const r of rowsOf(routes)) {
    r.search = normText(`${r.title} ${r.city || ''}`);
    store.routes.set(r.id, r);
  }
  store.days = Array.isArray(meta.days) && meta.days.length
    ? meta.days
    : [0, 1, 2].map((offset) => ({ offset, file: `day_${offset}.json` }));
}

/** Optional files: without them the map or the report list degrade, the ranking still works. */
export async function loadExtras() {
  const [obs, geo] = await Promise.all([
    getJSON('data/observations.json').catch(() => null),
    getJSON('data/zones.geojson').catch(() => null),
  ]);
  if (Array.isArray(obs?.reports)) store.observations = new Map(obs.reports.map((o) => [o.id, o]));
  if (Array.isArray(geo?.features)) {
    store.zonesGeo = geo;
    for (const { properties: p = {} } of geo.features) {
      if (p.region) store.zoneRegion.set(p.id, p.region);
      if (p.name) store.zoneNames.set(p.id, p.name);
    }
  }
}

export const isDayLoaded = (i) => dayCache.has(i);
export const forgetDay = (i) => dayCache.delete(i);

/** Routes of one day joined with their static data. Cached; a failed load is retried next time. */
export function loadDay(i) {
  if (dayCache.has(i)) return dayCache.get(i);
  const file = store.days[i]?.file || `day_${i}.json`;
  const promise = getJSON(`data/${file}`).then((json) => {
    const zones = json.zones || {};
    for (const [id, z] of Object.entries(zones)) if (z?.name && !store.zoneNames.has(id)) store.zoneNames.set(id, z.name);
    const items = [];
    rowsOf(json).forEach((row, idx) => {
      const route = store.routes.get(row.id);
      if (!route) return;
      items.push({ id: row.id, idx, route, row, zone: zones[route.zone] || null, region: regionOf(route.zone), search: route.search });
    });
    return { items, zones };
  });
  promise.catch(() => dayCache.delete(i));
  dayCache.set(i, promise);
  return promise;
}
