// "Dove vado?" — static frontend. Reads web/data/*.json (see data/README.md), ranks routes in the browser.
import { GRADES, EXPOSURES, makePresets, scoreRow, excludeReason, normText, isNum, setDefaultWeights } from './js/score.js';
import {
  esc, n0, n1, n2, pct, m, DANGER, problemLabel, ASPECT_IT, EXPO_SHORT, FAMILY, familyLabel, CONF, COMPONENT,
  parseDate, localISO, shortDay, longDay, dateTime, relDay, sky, ICON, compass, sortAspects,
} from './js/format.js';
import * as Map_ from './js/map.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const PAGE = 25;
const MAX_MARKERS = 75;
const STORE_KEY = 'dovevado.state.v1';

// ---------- error capture (also lets the headless check read a count from the DOM) ----------
window.addEventListener('error', (e) => noteError(e.message));
window.addEventListener('unhandledrejection', (e) => noteError(String(e.reason)));
function noteError(msg) {
  const h = document.documentElement;
  h.dataset.jsErrors = String((+h.dataset.jsErrors || 0) + 1);
  h.dataset.lastError = String(msg).slice(0, 200);
}

// ---------- data ----------
const S = {
  meta: null, urlPrefix: 'https://www.gulliver.it/itinerari/', routes: new Map(), obs: null, geo: null,
  regionOf: new Map(), zoneNames: new Map(), days: [], dayCache: new Map(), presets: null,
};

async function getJSON(path) {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  try { return await res.json(); } catch (e) { throw new Error(`${path}: JSON non valido`); }
}
const table = (t) => {
  if (!t || !Array.isArray(t.cols) || !Array.isArray(t.rows)) return [];
  const cols = t.cols;
  return t.rows.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? null])));
};
const regionFromId = (z) => (String(z).startsWith('IT-23') ? "Valle d'Aosta" : String(z).startsWith('IT-21') ? 'Piemonte' : '');

function loadDay(i) {
  if (S.dayCache.has(i)) return S.dayCache.get(i);
  const dm = S.days[i];
  const p = getJSON('data/' + (dm && dm.file ? dm.file : `day_${i}.json`)).then((json) => {
    for (const [id, z] of Object.entries(json.zones || {})) if (z && z.name && !S.zoneNames.has(id)) S.zoneNames.set(id, z.name);
    const items = [];
    table(json).forEach((row, idx) => {
      const route = S.routes.get(row.id);
      if (!route) return;
      items.push({ id: row.id, idx, route, row, zone: (json.zones || {})[route.zone] || null, region: S.regionOf.get(route.zone) || regionFromId(route.zone), search: route._search });
    });
    return { json, items, zones: json.zones || {} };
  });
  p.catch(() => S.dayCache.delete(i));
  S.dayCache.set(i, p);
  return p;
}

// ---------- state (URL hash, mirrored in localStorage) ----------
const DEF = { d: -1, dmin: 200, dmax: 2500, pmax: 2, core: 0, unk: 0, g: '', cr: 'any', p: 'neve', ws: 60, ww: 25, wc: 15, q: '', reg: '', z: '', exp: '', smin: 0, port: -1, sort: 'score', grp: 1 };
const NUMERIC = new Set(['d', 'dmin', 'dmax', 'pmax', 'core', 'unk', 'ws', 'ww', 'wc', 'smin', 'port', 'grp']);
let state = { ...DEF };
const ui = { shown: PAGE, open: new Set(), active: null, view: 'list', result: [], clusters: new Map(), day: null, dayIndex: 0, loadErr: null };

function parseState(src) {
  const p = new URLSearchParams(src);
  const s = { ...DEF };
  for (const k of Object.keys(DEF)) {
    if (!p.has(k)) continue;
    const v = p.get(k);
    if (NUMERIC.has(k)) { const x = Number(v); if (isFinite(x)) s[k] = x; } else s[k] = v;
  }
  s.pmax = Math.min(5, Math.max(1, Math.round(s.pmax)));
  s.dmin = clampN(s.dmin, 200, 2500); s.dmax = clampN(s.dmax, 200, 2500);
  if (s.dmin > s.dmax) [s.dmin, s.dmax] = [s.dmax, s.dmin];
  if (!['avoid', 'any', 'prefer'].includes(s.cr)) s.cr = 'any';
  if (!['score', 'snow', 'weather', 'drop'].includes(s.sort)) s.sort = 'score';
  if (!S.presets[s.p]) s.p = 'neve';
  s.g = s.g.split(',').filter((g) => GRADES.includes(g)).join(',');
  s.exp = s.exp.split(',').filter((e) => EXPOSURES.includes(e)).join(',');
  return s;
}
const clampN = (x, a, b) => Math.min(b, Math.max(a, x));
function readState() {
  let src = location.hash.replace(/^#/, '');
  if (!src) { try { src = localStorage.getItem(STORE_KEY) || ''; } catch (e) { /* storage blocked */ } }
  return parseState(src);
}
function writeState() {
  const p = new URLSearchParams();
  for (const k of Object.keys(DEF)) if (state[k] !== DEF[k]) p.set(k, state[k]);
  const str = p.toString();
  const url = location.pathname + location.search + (str ? '#' + str : '');
  history.replaceState(null, '', url);
  try { localStorage.setItem(STORE_KEY, str); } catch (e) { /* ignore */ }
}
function defaultDay() {
  const today = localISO(new Date());
  const idx = S.days.findIndex((d) => d.date === today);
  if (idx >= 0) {
    // in the evening the question is "where tomorrow?"
    if (new Date().getHours() >= 15 && S.days[idx + 1]) return idx + 1;
    return idx;
  }
  return 0;
}
const dayIdx = () => (state.d >= 0 && state.d < S.days.length ? state.d : defaultDay());

function weights() {
  if (state.p === 'custom' && state.ws + state.ww + state.wc > 0) return { snow: state.ws / 100, weather: state.ww / 100, cover: state.wc / 100 };
  const p = S.presets[state.p] || S.presets.neve;
  return { snow: p.snow, weather: p.weather, cover: p.cover };
}

// ---------- boot ----------
boot();

async function boot() {
  try {
    const [meta, routes] = await Promise.all([getJSON('data/meta.json'), getJSON('data/routes.json')]);
    S.meta = meta;
    if (routes.url_prefix) S.urlPrefix = routes.url_prefix;
    for (const r of table(routes)) {
      r._search = normText(`${r.title} ${r.city || ''}`);
      S.routes.set(r.id, r);
    }
    S.days = Array.isArray(meta.days) && meta.days.length ? meta.days : [0, 1, 2].map((o) => ({ offset: o, file: `day_${o}.json` }));
  } catch (e) {
    fatal(e);
    return;
  }
  S.presets = makePresets(S.meta.weights);
  setDefaultWeights({ snow: S.presets.neve.snow, weather: S.presets.neve.weather, cover: S.presets.neve.cover });
  const [obs, geo] = await Promise.all([
    getJSON('data/observations.json').catch(() => null),
    getJSON('data/zones.geojson').catch(() => null),
  ]);
  if (obs && Array.isArray(obs.reports)) S.obs = new Map(obs.reports.map((o) => [o.id, o]));
  if (geo && Array.isArray(geo.features)) {
    S.geo = geo;
    for (const f of geo.features) {
      const p = f.properties || {};
      if (p.region) S.regionOf.set(p.id, p.region);
      if (p.name) S.zoneNames.set(p.id, p.name);
    }
  }
  state = readState();
  buildStaticUI();
  renderFreshness();
  Map_.initMap($('#map'), S.geo, {
    zoneClick: onZoneClick,
    markerClick: (id) => setActive(id, 'map'),
    zoneTooltip: zoneTooltip,
  });
  renderLegend();
  window.addEventListener('hashchange', () => { state = readState(); syncControls(); ui.shown = PAGE; update(); });
  await update();
  // warm the cache of the other days
  S.days.forEach((_, i) => { if (i !== dayIdx()) loadDay(i).catch(() => {}); });
  document.documentElement.dataset.ready = '1';
}

function fatal(e) {
  const box = $('#results');
  $('#list').innerHTML = '';
  $('#summary').innerHTML = `<div class="banner banner-err" role="alert">
    <strong>Non riesco a caricare i dati.</strong>
    <p>${esc(e && e.message ? e.message : e)}. Controlla la connessione o riprova tra poco; se il problema continua, i dati potrebbero essere in aggiornamento.</p>
    <p>Nel frattempo il bollettino ufficiale è su <a href="https://bollettini.aineva.it" target="_blank" rel="noopener">bollettini.aineva.it</a>.</p>
    <button type="button" class="btn btn-primary" onclick="location.reload()">Riprova</button></div>`;
  box.setAttribute('aria-busy', 'false');
  document.documentElement.dataset.ready = 'error';
  noteError('fatal: ' + (e && e.message));
}

// ---------- static UI ----------
function buildStaticUI() {
  // days
  renderDayTabs();
  // presets
  $('#preset-seg').innerHTML = Object.entries(S.presets).map(([k, p]) =>
    `<label><input type="radio" name="p" value="${k}"><span>${esc(p.label)}</span></label>`).join('');
  // grades
  const GT = { MS: 'medio sciatore', MSA: 'medio sciatore, alpinistico', BS: 'buon sciatore', BSA: 'buon sciatore, alpinistico', OS: 'ottimo sciatore', OSA: 'ottimo sciatore, alpinistico' };
  $('#grades').innerHTML = GRADES.map((g) => `<button type="button" class="chip" data-grade="${g}" title="${GT[g]}" aria-pressed="false">${g}</button>`).join('');
  $('#expo').innerHTML = EXPOSURES.map((e) => `<button type="button" class="chip" data-expo="${esc(e)}" aria-pressed="false" title="${esc(e)}">${esc(EXPO_SHORT[e])}</button>`).join('');
  // zones grouped by region
  const byReg = {};
  for (const [id, name] of [...S.zoneNames.entries()].sort((a, b) => a[1].localeCompare(b[1], 'it'))) {
    const r = S.regionOf.get(id) || regionFromId(id) || 'Altro';
    (byReg[r] = byReg[r] || []).push([id, name]);
  }
  $('#z').insertAdjacentHTML('beforeend', Object.entries(byReg).sort().map(([r, zs]) =>
    `<optgroup label="${esc(r)}">${zs.map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('')}</optgroup>`).join(''));
  syncControls();
  bindControls();
}

function renderDayTabs() {
  const di = dayIdx();
  $('#days').innerHTML = S.days.map((d, i) => {
    const k = dayKind(d);
    return `<button type="button" role="tab" class="day" data-day="${i}" aria-selected="${i === di}" tabindex="${i === di ? 0 : -1}">
      <span class="day-rel">${esc(d.date ? relDay(d.date) : ['Oggi', 'Domani', 'Dopodomani'][i] || `Giorno ${i}`)}</span>
      <span class="day-date">${esc(d.date ? shortDay(d.date) : '')}${d.is_weekend ? ' <span class="wk" title="fine settimana">weekend</span>' : ''}</span>
      <span class="day-src src-${k.key}"><span class="lg-only">${esc(k.short)}</span><span class="sm-only">${esc(k.tiny)}</span></span>
    </button>`;
  }).join('');
}

/** Danger source of a day from the counts in meta.days (or the zone objects when loaded). */
function dayKind(dm, zones) {
  let off = dm.official_zones, est = dm.estimated_zones, miss = dm.missing_zones, methods = dm.estimated_methods || {};
  if (zones) {
    off = 0; est = 0; miss = 0; methods = {};
    for (const z of Object.values(zones)) {
      const dg = z && z.danger;
      if (!dg) miss++;
      else if (dg.estimated) { est++; methods[dg.method] = (methods[dg.method] || 0) + 1; } else off++;
    }
  }
  off = off || 0; est = est || 0; miss = miss || 0;
  const rough = methods.weather_only || 0;
  let key, short, tiny;
  if (est === 0 && miss === 0 && off > 0) { key = 'off'; short = 'Bollettino ufficiale'; tiny = 'Ufficiale'; }
  else if (off === 0 && est > 0) { key = rough ? 'rough' : 'est'; short = rough === est ? 'Stima grezza' : 'Stima del modello'; tiny = rough === est ? 'Stima grezza' : 'Stima'; }
  else if (off > 0 && est > 0) { key = 'mix'; short = 'Ufficiale + stima'; tiny = 'Misto'; }
  else { key = 'na'; short = 'Pericolo n.d.'; tiny = 'n.d.'; }
  return { key, short, tiny, off, est, miss, rough, methods };
}

function syncControls() {
  const f = $('#filter-form');
  f.dmin.value = state.dmin; f.dmax.value = state.dmax;
  $$('input[name="pmax"]').forEach((r) => (r.checked = +r.value === state.pmax));
  f.core.checked = !!state.core; f.unk.checked = !!state.unk;
  $$('input[name="cr"]').forEach((r) => (r.checked = r.value === state.cr));
  $$('input[name="p"]').forEach((r) => (r.checked = r.value === state.p));
  const w = weights();
  f.ws.value = Math.round(w.snow * 100); f.ww.value = Math.round(w.weather * 100); f.wc.value = Math.round(w.cover * 100);
  $('#weights').hidden = state.p !== 'custom';
  const gs = new Set(state.g ? state.g.split(',') : []);
  $$('[data-grade]').forEach((b) => b.setAttribute('aria-pressed', String(gs.has(b.dataset.grade))));
  const es = new Set(state.exp ? state.exp.split(',') : []);
  $$('[data-expo]').forEach((b) => b.setAttribute('aria-pressed', String(es.has(b.dataset.expo))));
  f.reg.value = state.reg; f.z.value = state.z; f.smin.value = String(state.smin); f.port.value = String(state.port);
  f.grp.checked = !!state.grp;
  $('#q').value = state.q;
  $('#sort').value = state.sort;
  renderDayTabs();
  renderControlTexts();
}

function renderControlTexts() {
  $('#drop-out').textContent = state.dmin <= 200 && state.dmax >= 2500 ? 'qualsiasi dislivello'
    : state.dmin <= 200 ? `fino a ${n0(state.dmax)} m` : state.dmax >= 2500 ? `da ${n0(state.dmin)} m in su` : `da ${n0(state.dmin)} a ${n0(state.dmax)} m`;
  $$('[data-drop]').forEach((b) => { const [a, z] = b.dataset.drop.split('-').map(Number); b.setAttribute('aria-pressed', String(a === state.dmin && z === state.dmax)); });
  const pm = state.pmax;
  $('#pmax-hint').innerHTML = `Mostro le gite fino al grado <b>${pm} – ${DANGER[pm].toLowerCase()}</b>${pm >= 3 ? '. <span class="warn-text">Dal grado 3 servono esperienza e scelte di itinerario molto prudenti.</span>' : '.'}`;
  const w = weights(); const t = (w.snow + w.weather + w.cover) || 1;
  $('#weights-hint').textContent = `Neve ${pct(w.snow / t)} · meteo ${pct(w.weather / t)} · innevamento ${pct(w.cover / t)}`;
  $$('#weights output').forEach((o) => (o.textContent = o.previousElementSibling.value));
  // badge with number of active filters
  const active = (state.dmin !== DEF.dmin || state.dmax !== DEF.dmax ? 1 : 0) + (state.pmax !== DEF.pmax ? 1 : 0) + state.core + state.unk
    + (state.g ? 1 : 0) + (state.reg ? 1 : 0) + (state.z ? 1 : 0) + (state.exp ? 1 : 0) + (state.smin ? 1 : 0) + (state.port >= 0 ? 1 : 0) + (state.cr !== 'any' ? 1 : 0);
  const fc = $('#filter-count'); fc.hidden = !active; fc.textContent = active;
  const more = (state.reg ? 1 : 0) + (state.z ? 1 : 0) + (state.exp ? 1 : 0) + (state.smin ? 1 : 0) + (state.port >= 0 ? 1 : 0) + (state.grp ? 0 : 1);
  $('#more-count').textContent = more ? `(${more} attivi)` : '';
  if (more && !$('#more').dataset.touched) $('#more').open = true;
}

function setState(patch, { resetPage = true } = {}) {
  Object.assign(state, patch);
  if (state.dmin > state.dmax) [state.dmin, state.dmax] = [state.dmax, state.dmin];
  if (resetPage) ui.shown = PAGE;
  writeState();
  renderControlTexts();
  return update();
}

function bindControls() {
  const f = $('#filter-form');
  // dual range: keep thumbs ordered
  const onDrop = (e) => {
    let a = +f.dmin.value, b = +f.dmax.value;
    if (a > b) { if (e.target === f.dmin) b = a; else a = b; f.dmin.value = a; f.dmax.value = b; }
    state.dmin = a; state.dmax = b;
    renderControlTexts();
    debounced(() => setState({ dmin: a, dmax: b }));
  };
  f.dmin.addEventListener('input', onDrop); f.dmax.addEventListener('input', onDrop);
  $('#drop-presets').addEventListener('click', (e) => {
    const b = e.target.closest('[data-drop]'); if (!b) return;
    const [a, z] = b.dataset.drop.split('-').map(Number);
    const off = state.dmin === a && state.dmax === z;
    f.dmin.value = off ? 200 : a; f.dmax.value = off ? 2500 : z;
    setState({ dmin: off ? 200 : a, dmax: off ? 2500 : z });
  });
  f.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'pmax') setState({ pmax: +t.value });
    else if (t.name === 'core') setState({ core: t.checked ? 1 : 0 });
    else if (t.name === 'unk') setState({ unk: t.checked ? 1 : 0 });
    else if (t.name === 'cr') setState({ cr: t.value });
    else if (t.name === 'p') {
      const patch = { p: t.value };
      if (t.value === 'custom' && state.p !== 'custom') { const w = weights(); Object.assign(patch, { ws: Math.round(w.snow * 100), ww: Math.round(w.weather * 100), wc: Math.round(w.cover * 100) }); }
      $('#weights').hidden = t.value !== 'custom';
      setState(patch); syncControls();
    } else if (t.name === 'reg') {
      const patch = { reg: t.value };
      if (state.z && t.value && (S.regionOf.get(state.z) || regionFromId(state.z)) !== t.value) { patch.z = ''; f.z.value = ''; }
      setState(patch);
    } else if (t.name === 'z') { setState({ z: t.value }); Map_.selectZone(t.value, ui.dayIndex); }
    else if (t.name === 'smin') setState({ smin: +t.value });
    else if (t.name === 'port') setState({ port: +t.value });
    else if (t.name === 'grp') setState({ grp: t.checked ? 1 : 0 });
  });
  ['ws', 'ww', 'wc'].forEach((k) => f[k].addEventListener('input', () => {
    state[k] = +f[k].value; renderControlTexts(); debounced(() => setState({}));
  }));
  const toggleSet = (key, val) => {
    const all = key === 'g' ? GRADES : EXPOSURES;
    const cur = new Set(state[key] ? state[key].split(',') : []);
    if (cur.has(val)) cur.delete(val); else cur.add(val);
    const v = cur.size === 0 || cur.size === all.length ? '' : all.filter((x) => cur.has(x)).join(',');
    setState({ [key]: v }); syncControls();
  };
  $('#grades').addEventListener('click', (e) => { const b = e.target.closest('[data-grade]'); if (b) toggleSet('g', b.dataset.grade); });
  $('#expo').addEventListener('click', (e) => { const b = e.target.closest('[data-expo]'); if (b) toggleSet('exp', b.dataset.expo); });
  $('#more').addEventListener('toggle', () => ($('#more').dataset.touched = '1'));
  $('#reset').addEventListener('click', () => {
    const keep = { d: state.d, sort: state.sort, p: state.p, ws: state.ws, ww: state.ww, wc: state.wc, cr: state.cr };
    state = { ...DEF, ...keep }; syncControls(); setState({}); Map_.selectZone('', ui.dayIndex); toast('Filtri azzerati');
  });
  $('#q').addEventListener('input', (e) => { state.q = e.target.value; debounced(() => setState({ q: e.target.value.trim() ? e.target.value : '' }), 180); });
  $('#sort').addEventListener('change', (e) => setState({ sort: e.target.value }));
  $('#days').addEventListener('click', (e) => { const b = e.target.closest('[data-day]'); if (b) selectDay(+b.dataset.day); });
  $('#days').addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const n = S.days.length, i = dayIdx();
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + n) % n;
    e.preventDefault(); selectDay(j).then(() => $(`[data-day="${j}"]`)?.focus());
  });
  $('#more-btn').addEventListener('click', () => { ui.shown += PAGE; renderList(); });
  // mobile: filters drawer and list/map switch
  const openF = () => { document.body.classList.add('filters-open'); $('#filters').focus?.(); $('#close-filters').focus(); };
  const closeF = () => { document.body.classList.remove('filters-open'); $('#open-filters').focus(); };
  $('#open-filters').addEventListener('click', openF);
  $('#close-filters').addEventListener('click', closeF);
  $('#apply-filters').addEventListener('click', closeF);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('filters-open')) closeF(); });
  $$('.viewswitch button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  // info dialog
  $('#btn-info').addEventListener('click', openInfo);
  $('#close-info').addEventListener('click', () => $('#info').close());
  $('#info').addEventListener('click', (e) => { if (e.target === $('#info')) $('#info').close(); });
  // delegated actions (cards, popups)
  document.addEventListener('click', onAction);
}

let _deb = null;
function debounced(fn, ms = 120) { clearTimeout(_deb); _deb = setTimeout(fn, ms); }

function setView(v) {
  ui.view = v;
  $('#layout').dataset.view = v;
  $$('.viewswitch button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === v)));
  if (v === 'map') Map_.refreshSize();
}

async function selectDay(i) {
  ui.open.clear(); ui.active = null;
  await setState({ d: i });
  renderDayTabs();
}

// ---------- compute + render ----------
let _upd = 0;
async function update() {
  const token = ++_upd;
  const di = dayIdx();
  ui.dayIndex = di;
  renderDayTabs();
  $('#results').setAttribute('aria-busy', 'true');
  let day;
  try {
    if (!S.dayCache.has(di)) $('#summary').innerHTML = '<p class="loading">Carico i dati del giorno…</p>';
    day = await loadDay(di);
  } catch (e) {
    if (token !== _upd) return;
    ui.day = null;
    $('#list').innerHTML = '';
    $('#more-btn').hidden = true;
    $('#day-status').innerHTML = '';
    $('#summary').innerHTML = `<div class="banner banner-err" role="alert"><strong>Dati di questo giorno non disponibili.</strong>
      <p>${esc(e.message)}. Prova un altro giorno o ricarica la pagina.</p>
      <button type="button" class="btn btn-outline" data-act="retry-day">Riprova</button></div>`;
    Map_.setMarkers([]);
    return;
  }
  if (token !== _upd) return;
  ui.day = day;
  renderDayStatus(di, day);
  Map_.setDay(di);
  Map_.selectZone(state.z, di);
  compute();
  renderList();
  $('#results').setAttribute('aria-busy', 'false');
}

function filterSpec() {
  return {
    q: normText(state.q.trim()), zone: state.z, region: state.reg, dmin: state.dmin, dmax: state.dmax,
    grades: state.g ? new Set(state.g.split(',')) : null, expo: state.exp ? new Set(state.exp.split(',')) : null,
    smin: state.smin, port: state.port, unk: !!state.unk, pmax: state.pmax, core: !!state.core,
  };
}

function compute() {
  const f = filterSpec(), w = weights();
  const counts = {}; const out = [];
  for (const it of ui.day.items) {
    const why = excludeReason(it, f);
    if (why) { counts[why] = (counts[why] || 0) + 1; continue; }
    it.s = scoreRow(it.row, w, state.cr);
    out.push(it);
  }
  const by = {
    score: (a, b) => cmpDesc(a.s.score, b.s.score) || a.idx - b.idx,
    snow: (a, b) => cmpDesc(a.row.snow, b.row.snow) || cmpDesc(a.s.score, b.s.score) || a.idx - b.idx,
    weather: (a, b) => cmpDesc(a.row.weather, b.row.weather) || cmpDesc(a.s.score, b.s.score) || a.idx - b.idx,
    drop: (a, b) => (a.route.drop - b.route.drop) || cmpDesc(a.s.score, b.s.score) || a.idx - b.idx,
  }[state.sort];
  out.sort(by);
  const clusters = new Map();
  for (const it of out) {
    const c = it.route.cluster;
    if (c === null || c === undefined) continue;
    if (!clusters.has(c)) clusters.set(c, []);
    clusters.get(c).push(it);
  }
  let list = out;
  if (state.grp) {
    const seen = new Set(); list = [];
    for (const it of out) {
      const c = it.route.cluster;
      if (c !== null && c !== undefined) { if (seen.has(c)) continue; seen.add(c); }
      list.push(it);
    }
  }
  ui.result = list; ui.matched = out.length; ui.clusters = clusters; ui.counts = counts;
}
const cmpDesc = (a, b) => (isNum(b) ? b : -Infinity) - (isNum(a) ? a : -Infinity);

function renderDayStatus(di, day) {
  const dm = S.days[di];
  const k = dayKind(dm, day.zones);
  const zs = Object.values(day.zones).filter((z) => z && z.danger);
  const pubs = zs.filter((z) => !z.danger.estimated && z.danger.published).map((z) => z.danger.published).sort();
  const hor = zs.filter((z) => z.danger.estimated && z.danger.method === 'horizon');
  const hs = [...new Set(hor.map((z) => z.danger.horizon).filter(isNum))].sort();
  const src = [...new Set(hor.map((z) => z.danger.source_date).filter(Boolean))].sort();
  const acc = (h) => { const r = ((S.meta.models || {}).danger || {}).horizon_test_2025_26 || []; const x = r.find((q) => q.horizon === h && /model/.test(q.method)); return x ? pct(x.accuracy) : null; };
  let title, body = [];
  const dateTxt = dm.date ? longDay(dm.date) : '';
  if (k.key === 'off') {
    title = `Pericolo valanghe: <b>bollettino ufficiale AINEVA</b>`;
    if (pubs.length) body.push(`Pubblicato ${esc(dateTime(pubs[pubs.length - 1]))}.`);
  } else if (k.key === 'est' || k.key === 'rough') {
    title = `Pericolo valanghe: <b>stima del modello</b>, non è un bollettino`;
  } else if (k.key === 'mix') {
    title = `Pericolo valanghe: <b>${zn(k.off)} con bollettino ufficiale, ${k.est} ${k.est === 1 ? 'stimata' : 'stimate'}</b>`;
  } else {
    title = `Pericolo valanghe <b>non disponibile</b> per questo giorno`;
  }
  if (hor.length) {
    const accs = hs.map((h) => (acc(h) ? `${acc(h)} a +${h} ${h === 1 ? 'giorno' : 'giorni'}` : null)).filter(Boolean);
    body.push(`${k.key === 'mix' ? `In ${zn(hor.length)} il` : 'Il'} bollettino per ${esc(dateTxt)} non è ancora uscito (AINEVA lo pubblica verso le 17 del giorno prima): il grado è stimato a partire dall'ultimo bollettino${src.length ? ` (${esc(src.map(shortDay).join(', '))})` : ''} e <b>non scende mai sotto l'ultimo grado pubblicato</b>.${accs.length ? ` Nei test il modello indovina il grado in questa percentuale di casi: ${accs.join(', ')}.` : ''}`);
  }
  if (k.rough) body.push(`<span class="warn-text">In ${zn(k.rough)} non c'è un bollettino negli ultimi 7 giorni: stima <b>grezza</b> dal solo meteo (giusta circa 6 volte su 10), un unico grado per tutte le quote e nessun problema valanghivo noto.</span>`);
  if (k.miss) body.push(`<span class="warn-text">${zn(k.miss)} senza dato di pericolo: ${k.miss === 1 ? 'le sue' : 'le loro'} gite sono nascoste, a meno di scegliere «Mostra anche le gite con pericolo non disponibile».</span>`);
  if (k.key === 'off' && dm.date && dm.date < localISO(new Date())) body.push('<span class="warn-text">Questo giorno è già passato.</span>');
  $('#day-status').className = `day-status ds-${k.key}`;
  // on a phone the explanation is collapsed so the list stays near the top; warnings stay visible
  const wide = window.matchMedia('(min-width: 760px)').matches;
  const warnTxt = (k.rough || k.miss) ? '<p class="ds-warn warn-text">Attenzione: ' + [k.rough ? `stima grezza in ${zn(k.rough)}` : '', k.miss ? `pericolo n.d. in ${zn(k.miss)}` : ''].filter(Boolean).join(', ') + '.</p>' : '';
  $('#day-status').innerHTML = `<div class="ds-icon" aria-hidden="true">${k.key === 'off' ? '✓' : '≈'}</div><div><p class="ds-title">${title}</p>${body.length
    ? (wide || k.key === 'off' ? `<p class="ds-body">${body.join(' ')}</p>` : `${warnTxt}<details class="ds-more"><summary>Come è stimato</summary><p class="ds-body">${body.join(' ')}</p></details>`)
    : ''}</div>`;
}

const zn = (n) => (n === 1 ? '1 zona' : `${n} zone`);

function renderList() {
  const list = ui.result, di = ui.dayIndex, dm = S.days[di];
  const c = ui.counts || {};
  const total = ui.day.items.length;
  const hiddenSafety = [];
  if (c.danger) hiddenSafety.push(`${n0(c.danger)} con pericolo oltre il ${state.pmax}`);
  if (c.core) hiddenSafety.push(`${n0(c.core)} nella zona critica di un problema`);
  if (c.unk) hiddenSafety.push(`${n0(c.unk)} con pericolo non disponibile`);
  const grouped = state.grp && ui.matched > list.length;
  const when = dm.date ? longDay(dm.date) : '';
  $('#summary').innerHTML = list.length
    ? `<h2 class="sum-title">${state.sort === 'score' ? 'Le migliori gite per' : 'Gite per'} <span>${esc(when)}</span></h2>
       <p class="sum-line"><b>${n0(grouped ? list.length : ui.matched)}</b> ${grouped ? `punti di partenza (${n0(ui.matched)} gite)` : 'gite'} su ${n0(total)} rispettano i filtri${state.q ? ` e la ricerca «${esc(state.q)}»` : ''}.
       ${hiddenSafety.length ? `<span class="sum-safety">Nascoste per il pericolo: ${hiddenSafety.join(' · ')}.</span>` : ''}</p>`
    : `<h2 class="sum-title">Nessuna gita per <span>${esc(when)}</span> con questi filtri</h2>
       <p class="sum-line">${hiddenSafety.length ? `Nascoste per il pericolo: ${hiddenSafety.join(' · ')}. ` : ''}Prova ad allargare il dislivello, le difficoltà o la zona${state.q ? ', o cambia la ricerca' : ''}.</p>
       <button type="button" class="btn btn-outline" data-act="reset">Azzera i filtri</button>`;
  const shown = list.slice(0, ui.shown);
  const html = [];
  shown.forEach((it, i) => {
    if (i === 3 && state.sort === 'score' && shown.length > 3) html.push('<li class="sep" role="presentation"><span>Altre gite</span></li>');
    html.push(card(it, i + 1));
  });
  $('#list').innerHTML = html.join('');
  $('#list').classList.toggle('ranked', state.sort === 'score');
  const rest = list.length - shown.length;
  $('#more-btn').hidden = rest <= 0;
  $('#more-btn').textContent = `Mostra altre ${Math.min(PAGE, rest)} (ne restano ${n0(rest)})`;
  for (const id of ui.open) { const el = $(`#r-${id}`); if (el) openDetail(el, id, false); }
  Map_.setMarkers(shown.slice(0, MAX_MARKERS).map((it, i) => ({ id: it.id, lat: it.route.lat, lon: it.route.lon, rank: i + 1, title: it.route.title })), ui.active);
}

// ---------- card ----------
function dangerInfo(it) {
  const dg = it.zone && it.zone.danger;
  return { level: it.row.danger, est: !!(dg && dg.estimated), method: dg ? dg.method : null };
}
function dangerBadge(level, est, method, big = false) {
  if (!isNum(level)) return `<span class="dgb dgb-na${big ? ' big' : ''}"><span class="dg dg-na" aria-hidden="true">?</span><span class="dgl">Pericolo<br><b>n.d.</b></span></span>`;
  const tag = est ? (method === 'weather_only' ? 'stima grezza' : 'stima') : 'bollettino';
  return `<span class="dgb${est ? ' is-est' : ''}${big ? ' big' : ''}" title="Grado di pericolo ${level} – ${DANGER[level]}${est ? ' (stimato)' : ''}">
    <span class="dg dg-${level}" aria-hidden="true">${level}</span><span class="dgl"><span class="sr">Grado di pericolo </span><b>${level} ${DANGER[level]}</b><br><span class="dgt">${tag}</span></span></span>`;
}
function snowBlock(r) {
  const v = r.snow;
  return `<div class="snow" title="Neve attesa (1–5)">
    <div class="snow-v"><span class="sr">Neve attesa </span><b>${n1(v)}</b><span class="of">/5</span></div>
    <span class="snowbar" style="--v:${isNum(v) ? (v / 5).toFixed(3) : 0}" aria-hidden="true"></span>
    <div class="snow-t">${esc(familyLabel(r.type))}${isNum(r.type_p) ? ` <span class="muted">${pct(r.type_p)}</span>` : ''}</div>
    <div class="conf conf-${esc(r.conf || 'low')}">affidabilità ${esc(CONF[r.conf] || 'n.d.')}</div></div>`;
}
function crowdLabel(c) {
  if (!isNum(c)) return null;
  return c < 0.25 ? ['poco frequentata', 1] : c < 0.6 ? ['frequentata', 2] : ['molto frequentata', 3];
}
function weatherChip(z) {
  const w = z && z.weather;
  if (!w) return `<span class="chip-i">${ICON.na}meteo n.d.</span>`;
  const sk = sky(w);
  const bits = [sk.label];
  if (isNum(w.t)) bits.push(`${n0(w.t)}°C`);
  return `<span class="chip-i wx-${sk.key}" title="Meteo della zona a 2000 m, 8–16">${ICON[sk.key] || ''}${esc(bits.join(', '))}${isNum(w.gust) && w.gust >= 40 ? `<span class="windy">${ICON.wind}raffiche ${n0(w.gust)} km/h</span>` : ''}</span>`;
}
function card(it, rank) {
  const r = it.route, d = it.row, dg = dangerInfo(it);
  const zoneName = S.zoneNames.get(r.zone) || r.zone;
  const cl = crowdLabel(d.crowd);
  const sib = state.grp ? (ui.clusters.get(r.cluster) || []).length - 1 : 0;
  const portage = isNum(d.portage)
    ? (d.portage > 0 ? `<span class="chip-i chip-port">${ICON.boot}portage ${n0(d.portage)} m</span>` : `<span class="chip-i chip-ok">sci ai piedi dall'auto</span>`) : '';
  const thin = isNum(d.cover) && d.cover === 0 && isNum(d.portage) && d.portage > 0 ? '<span class="chip-i chip-warn">poca neve: quota neve vicina alla vetta</span>' : '';
  const core = d.core ? `<span class="core-flag" title="Esposizione e quota della gita ricadono in un problema valanghivo">${ICON.warn}<span>zona critica: ${esc((d.core_problems || []).map(problemLabel).join(', ') || 'problema valanghivo')}</span></span>` : '';
  const score = it.s && isNum(it.s.score) ? Math.round(it.s.score * 100) : null;
  return `<li class="card${rank <= 3 && state.sort === 'score' ? ' top' : ''}${ui.active === it.id ? ' active' : ''}" id="r-${it.id}" data-id="${it.id}" data-score="${it.s && isNum(it.s.score) ? it.s.score.toFixed(6) : ''}">
  <div class="card-grid">
    <div class="rank" aria-hidden="true"><span class="rank-n">${rank}</span>${score !== null ? `<span class="rank-s" title="Punteggio complessivo">${score}</span>` : ''}</div>
    <div class="card-head">
      <h3 class="title"><button type="button" class="title-btn" data-act="toggle" data-id="${it.id}" aria-expanded="false" aria-controls="d-${it.id}"><span class="sr">${rank}. </span>${esc(r.title)}</button></h3>
      <p class="where">${esc(zoneName)} <span class="muted">· ${esc(it.region || '')}${r.city ? ` · ${esc(r.city)}` : ''}</span></p>
      <ul class="facts">
        <li><span class="k">Dislivello</span> <b>${m(r.drop)}</b></li>
        <li><span class="k">Quota</span> ${n0(r.alt_start)}→${n0(r.alt_top)} m</li>
        <li><span class="k">Esposizione</span> ${esc(r.exposure || '–')}</li>
        <li><span class="k">Difficoltà</span> <b>${esc(r.grade || '–')}</b></li>
      </ul>
    </div>
    <div class="key">${snowBlock(d)}${dangerBadge(dg.level, dg.est, dg.method)}</div>
    <div class="chips">
      ${core}${weatherChip(it.zone)}${portage}${thin}
      ${cl ? `<span class="chip-i crowd-${cl[1]}" title="Affollamento atteso">${ICON.people}${cl[0]}</span>` : ''}
      ${sib > 0 ? `<span class="chip-i chip-sib">+${sib} dallo stesso parcheggio</span>` : ''}
    </div>
  </div>
  <div class="detail" id="d-${it.id}" hidden></div>
</li>`;
}

// ---------- detail ----------
function openDetail(li, id, toggle = true) {
  const det = $('.detail', li), btn = $('.title-btn', li);
  const willOpen = toggle ? det.hidden : true;
  if (!willOpen) { det.hidden = true; btn.setAttribute('aria-expanded', 'false'); ui.open.delete(id); li.classList.remove('open'); return; }
  const it = ui.result.find((x) => x.id === id) || ui.day.items.find((x) => x.id === id);
  if (!it) return;
  if (!it.s) it.s = scoreRow(it.row, weights(), state.cr);
  det.innerHTML = detail(it);
  det.hidden = false; btn.setAttribute('aria-expanded', 'true'); ui.open.add(id); li.classList.add('open');
}

function detail(it) {
  const r = it.route, d = it.row, z = it.zone || {}, dg = z.danger, w = z.weather, s = it.s;
  const sec = [];
  // why here
  const rows = s.parts.map((p) => {
    const val = p.key === 'snow' ? `${n1(d.snow)}/5` : p.value === null ? 'n.d.' : n2(p.value);
    return `<tr><th scope="row">${COMPONENT[p.key]}</th><td>${val}</td><td>${pct(p.weight)}</td>
      <td class="bar-c"><span class="bar" style="--v:${(p.contrib).toFixed(3)}"></span><span class="pts">+${n1(p.contrib * 100)}${p.value === null ? ' <span class="muted">(dato mancante: valore neutro)</span>' : ''}</span></td></tr>`;
  }).join('');
  const crowdRow = s.crowdW
    ? `<tr><th scope="row">${state.cr === 'avoid' ? 'Tranquillità' : 'Frequentazione'} <span class="muted">(${state.cr === 'avoid' ? 'evita le gite affollate' : 'preferisci gite frequentate'})</span></th>
      <td>${isNum(d.crowd) ? n2(state.cr === 'avoid' ? 1 - d.crowd : d.crowd) : 'n.d.'}</td><td>${pct(s.crowdW)}</td>
      <td class="bar-c"><span class="bar" style="--v:${s.crowdContrib.toFixed(3)}"></span><span class="pts">+${n1(s.crowdContrib * 100)}</span></td></tr>` : '';
  sec.push(`<section><h4>Perché è in questa posizione</h4>
    <table class="bk"><thead><tr><th>Voce</th><th>Valore</th><th>Peso</th><th>Punti</th></tr></thead><tbody>${rows}${crowdRow}</tbody>
    <tfoot><tr><th scope="row">Punteggio</th><td colspan="3"><b>${isNum(s.score) ? n1(s.score * 100) : 'n.d.'}</b> su 100</td></tr></tfoot></table>
    <p class="note">Il pericolo valanghe non entra nel punteggio: è solo un filtro. La neve tiene già conto un po' del sole del giorno (è l'ingresso più utile del modello), oltre alla voce Meteo.${s.missing.length ? ` Dati mancanti: ${s.missing.map((k) => COMPONENT[k].toLowerCase()).join(', ')}; contano come valore neutro (0,50).` : ''}${Math.abs(s.anchor || 0) >= 0.0005 ? ' Piccole differenze nella somma dipendono dagli arrotondamenti.' : ''}</p></section>`);
  // snow
  const fam = FAMILY[d.type];
  const obsTxt = isNum(d.snow_obs)
    ? `combinata con quanto suggeriscono le relazioni recenti (<b>${n1(d.snow_obs)}</b>): ${n0(d.obs_n)} relazion${d.obs_n === 1 ? 'e' : 'i'}, la più recente di ${d.obs_age === 0 ? 'oggi' : d.obs_age === 1 ? 'un giorno prima' : `${n0(d.obs_age)} giorni prima`}, peso complessivo ${n2(d.obs_weight)} (1 = una relazione fresca proprio su questa gita, senza cambi di tempo).`
    : 'nessuna relazione recente abbastanza vicina e simile: la stima viene quasi solo dal modello.';
  sec.push(`<section><h4>Neve</h4>
    <p>Neve attesa in alto: <b>${n1(d.snow)}/5</b>, probabilmente <b>${esc(familyLabel(d.type).toLowerCase())}</b>${isNum(d.type_p) ? ` (probabilità ${pct(d.type_p)})` : ''}.${fam ? ` <span class="muted">Categorie Gulliver del gruppo: ${esc(fam.cats)}.</span>` : ''}</p>
    <p>Stima del modello (meteo dei giorni precedenti, quota, esposizione) <b>${n1(d.snow_model)}</b>, ${obsTxt} Affidabilità: <b>${esc(CONF[d.conf] || 'n.d.')}</b>.</p></section>`);
  // danger
  sec.push(`<section><h4>Pericolo valanghe <span class="muted">· ${esc(z.name || r.zone)}</span></h4>${dangerDetail(it)}</section>`);
  // weather
  if (w) {
    const sk = sky(w);
    sec.push(`<section><h4>Meteo del giorno <span class="muted">· zona, 2000 m, ore 8–16</span></h4>
    <dl class="wx">
      <div><dt>Cielo</dt><dd>${ICON[sk.key] || ''} ${esc(sk.label)}${isNum(w.cloud) ? `, nuvole ${n0(w.cloud)}%` : ''}</dd></div>
      <div><dt>Sole</dt><dd>${n1(w.sun_h)} h su ${n1(w.day_h)} h di luce</dd></div>
      <div><dt>Vento</dt><dd>${n0(w.wind)} km/h, raffiche ${n0(w.gust)} km/h</dd></div>
      <div><dt>Precipitazioni</dt><dd>${n1(w.precip)} mm${isNum(w.snowfall) && w.snowfall > 0 ? `, neve fresca ${n1(w.snowfall)} cm` : ''}</dd></div>
      <div><dt>Temperatura</dt><dd>${n1(w.t)}°C (min ${n1(w.t_min)}, max ${n1(w.t_max)})</dd></div>
      <div><dt>Zero termico</dt><dd>${m(w.fzl)}</dd></div>
    </dl>
    <p class="note">Previsione Open-Meteo per il centro della zona, senza correzioni: un solo punto per zona.${w.model_input === 'archive' ? '' : ''}</p></section>`);
  } else sec.push('<section><h4>Meteo del giorno</h4><p>Dati meteo non disponibili per questa zona.</p></section>');
  // snow cover
  const sl = z.snow_line;
  const slSrc = sl ? { zone_reports: `dalle relazioni della zona degli ultimi 10 giorni (${n0(sl.n)})`, nearby_reports: `dalle relazioni delle zone vicine (${n0(sl.n)})`, monthly_median: 'mediana delle relazioni dello stesso mese negli inverni passati: nessuna relazione recente' }[sl.source] || esc(sl.source) : '';
  sec.push(`<section><h4>Innevamento alla partenza</h4>
    <p>${sl && isNum(sl.m) ? `Quota neve stimata <b>${m(sl.m)}</b>, ${slSrc}. ` : 'Quota neve non disponibile. '}Partenza a ${m(r.alt_start)}: ${isNum(d.portage) ? (d.portage > 0 ? `circa <b>${n0(d.portage)} m di portage</b>.` : '<b>sci ai piedi dall\'auto</b>.') : 'portage n.d.'}
    ${isNum(d.cover) && d.cover === 0 && d.portage > 0 ? ' <span class="warn-text">La quota neve è vicina alla vetta: poca neve sulla gita.</span>' : ''}</p>
    <p class="note">La quota neve non è prevista: è la stessa per i tre giorni.</p></section>`);
  // observations
  sec.push(`<section><h4>Relazioni recenti usate</h4>${obsList(d, r)}</section>`);
  // crowd
  const cl = crowdLabel(d.crowd);
  sec.push(`<section><h4>Affollamento</h4><p>${cl ? `Attesa: <b>${cl[0]}</b> (${n2(d.crowd)} su una scala 0–1, per un ${S.days[ui.dayIndex].is_weekend ? 'giorno di weekend' : 'giorno feriale'}).` : 'n.d.'}
    ${isNum(r.rps) ? `In media ${n1(r.rps)} relazioni per inverno su questa gita, ${n1(r.cluster_rps)} sul suo punto di partenza; ${n0(r.recent_7d)} relazioni negli ultimi 7 giorni.` : ''} Le festività non sono considerate.</p></section>`);
  // siblings
  const sib = (ui.clusters.get(r.cluster) || []).filter((x) => x.id !== it.id);
  if (sib.length) {
    sec.push(`<section><h4>Altre gite dallo stesso parcheggio <span class="muted">(che rispettano i filtri)</span></h4><ul class="sibs">${sib.slice(0, 12).map((x) =>
      `<li><a href="${esc(routeUrl(x.route))}" target="_blank" rel="noopener">${esc(x.route.title)}</a> <span class="muted">· ${m(x.route.drop)} · ${esc(x.route.grade)} · neve ${n1(x.row.snow)} · pericolo ${isNum(x.row.danger) ? x.row.danger : 'n.d.'}${x.row.core ? ' (zona critica)' : ''}</span></li>`).join('')}${sib.length > 12 ? `<li class="muted">e altre ${sib.length - 12}</li>` : ''}</ul></section>`);
  }
  // links
  sec.push(`<div class="links">
    <a class="btn btn-primary" href="${esc(routeUrl(r))}" target="_blank" rel="noopener">Itinerario su Gulliver ${ICON.ext}</a>
    <button type="button" class="btn btn-outline" data-act="locate" data-id="${it.id}">${ICON.pin} Sulla mappa</button>
    <a class="btn btn-ghost" href="https://bollettini.aineva.it" target="_blank" rel="noopener">Bollettino AINEVA ${ICON.ext}</a></div>`);
  return `<div class="detail-in">${sec.join('')}</div>`;
}
const routeUrl = (r) => S.urlPrefix + encodeURI(r.slug || '') + '/';

function bandText(b) {
  const [lo, hi] = b;
  if (lo == null && hi == null) return 'tutte le quote';
  if (lo == null) return `sotto ${n0(hi)} m`;
  if (hi == null) return `sopra ${n0(lo)} m`;
  return `${n0(lo)}–${n0(hi)} m`;
}
const PERIOD = { all: '', am: ' (mattino)', pm: ' (pomeriggio)' };
const TEND = { steady: 'stabile', increasing: 'in aumento', decreasing: 'in diminuzione' };
const overlaps = (lo, hi, a, b) => (lo == null || b >= lo) && (hi == null || a <= hi);

function dangerDetail(it) {
  const r = it.route, d = it.row, dg = it.zone && it.zone.danger;
  if (!dg) return '<p>Nessun dato di pericolo per questa zona e questo giorno (nessuna stima possibile). <b>Consulta il bollettino ufficiale.</b></p>';
  const est = dg.estimated;
  const lv = d.danger;
  let h = `<div class="dg-head">${dangerBadge(lv, est, dg.method, true)}<p>${isNum(lv) ? `Grado alla quota della gita (${n0(r.alt_start)}–${n0(r.alt_top)} m): <b>${lv} – ${DANGER[lv].toLowerCase()}</b>. Massimo della zona: ${dg.max ?? 'n.d.'}.` : 'Grado alla quota della gita non disponibile.'}
    ${dg.tendency ? ` Tendenza: ${TEND[dg.tendency] || esc(dg.tendency)}.` : ''}</p></div>`;
  if (!est) h += `<p class="src-line">Fonte: <b>bollettino ufficiale AINEVA</b> valido ${esc(shortDay(dg.source_date))}${dg.published ? `, pubblicato ${esc(dateTime(dg.published))}` : ''}.</p>`;
  else if (dg.method === 'weather_only') h += `<p class="src-line warn-text">Fonte: <b>stima grezza dal solo meteo</b> (nessun bollettino negli ultimi 7 giorni; giusta circa 6 volte su 10). Non è un bollettino.${dg.last_official ? ` Ultimo bollettino: ${esc(shortDay(dg.last_official.date))}, grado ${dg.last_official.max}; la stima non scende sotto.` : ''}</p>`;
  else h += `<p class="src-line">Fonte: <b>stima del modello</b>, ${isNum(dg.horizon) ? `${dg.horizon} ${dg.horizon === 1 ? 'giorno' : 'giorni'} dopo` : 'dopo'} l'ultimo bollettino${dg.last_official ? ` (${esc(shortDay(dg.last_official.date))}, grado massimo ${dg.last_official.max})` : ''}. Non è un bollettino; non scende mai sotto l'ultimo grado pubblicato.${isNum(dg.model_level) && dg.model_level !== dg.max ? ` Il modello da solo direbbe ${dg.model_level}.` : ''}</p>`;
  if (est && Array.isArray(dg.proba)) {
    h += `<div class="proba" role="img" aria-label="Probabilità del modello per grado: ${dg.proba.map((p, i) => `${i + 1}: ${pct(p)}`).join(', ')}">${dg.proba.map((p, i) =>
      `<div class="pb"><span class="pb-bar dg-${i + 1}" style="--v:${(p || 0).toFixed(3)}"></span><span class="pb-l">${i + 1}</span><span class="pb-p">${pct(p)}</span></div>`).join('')}</div>`;
  }
  if (Array.isArray(dg.bands) && dg.bands.length) {
    h += `<p class="lbl">Grado per fascia di quota</p><ul class="bands">${dg.bands.map((b) => {
      const touch = isNum(r.alt_start) && isNum(r.alt_top) && overlaps(b[0], b[1], r.alt_start, r.alt_top);
      return `<li class="${touch ? 'touch' : ''}"><span class="dg dg-${b[2] || 'na'} sm">${b[2] ?? '?'}</span> ${bandText(b)}${PERIOD[b[3]] || ''}${touch ? ' <span class="muted">← la gita passa qui</span>' : ''}</li>`;
    }).join('')}</ul>`;
  }
  const probs = Array.isArray(dg.problems) ? dg.problems : [];
  if (probs.length) {
    h += `<p class="lbl">Problemi valanghivi${est && dg.problems_from ? ` <span class="muted">(dal bollettino del ${esc(shortDay(dg.problems_from))})</span>` : ''}</p><ul class="probs">${probs.map((p) => {
      const inCore = (d.core_problems || []).includes(p.type), inElev = (d.problems || []).includes(p.type);
      const el = p.lo == null && p.hi == null ? 'tutte le quote' : p.lo == null ? `sotto ${n0(p.hi)} m` : p.hi == null ? `sopra ${n0(p.lo)} m` : `${n0(p.lo)}–${n0(p.hi)} m`;
      const verdict = inCore ? '<b class="warn-text">La gita ci ricade: esposizione e quota.</b>' : inElev ? 'Quota sì, esposizione principale no.' : 'Fuori dalla quota del problema.';
      return `<li class="${inCore ? 'core' : ''}">${compass(p.aspects, r.exposure, 56)}<div><b>${esc(problemLabel(p.type))}</b><br>
        <span class="muted">Esposizioni ${esc(sortAspects(p.aspects).map((a) => ASPECT_IT[a] || a).join(', ') || 'n.d.')} · ${el}${PERIOD[p.period] || ''}</span><br>${verdict}</div></li>`;
    }).join('')}</ul>
    <p class="note">Il punto sulla rosa indica l'esposizione principale della gita${['Varie', 'Tutte'].includes(r.exposure) ? ' (qui «' + esc(r.exposure) + '»: conta come dentro ogni esposizione)' : ''}.</p>`;
  } else h += `<p>${dg.method === 'weather_only' ? 'Nessun problema valanghivo noto (la stima grezza non li fornisce).' : 'Nessun problema valanghivo indicato.'}</p>`;
  return h;
}

function obsList(d, r) {
  const ids = Array.isArray(d.obs_ids) ? d.obs_ids : [];
  if (!ids.length) return '<p>Nessuna relazione recente vicina e simile: la stima viene dal modello.</p>';
  if (!S.obs) return '<p>Elenco relazioni non disponibile.</p>';
  const dayDate = parseDate(S.days[ui.dayIndex].date);
  return `<ul class="obs">${ids.map((id) => {
    const o = S.obs.get(id);
    if (!o) return `<li class="muted">Relazione ${esc(id)} non più nell'elenco.</li>`;
    const rt = S.routes.get(o.route_id);
    const age = dayDate && parseDate(o.date) ? Math.round((dayDate - parseDate(o.date)) / 86400000) : null;
    const stars = isNum(o.rating) ? `<span class="stars" aria-label="${o.rating} stelle su 5">${'★'.repeat(o.rating)}${'☆'.repeat(5 - o.rating)}</span>` : '<span class="muted">senza voto</span>';
    const av = o.avalanche_obs && o.avalanche_obs !== 'Nessuno';
    return `<li><div class="obs-h"><b>${esc(shortDay(o.date))}</b>${isNum(age) ? ` <span class="muted">(${age === 0 ? 'stesso giorno' : age > 0 ? `${age} gg prima` : ''})</span>` : ''} · ${stars}</div>
      <div>${o.route_id === r.id ? '<b>Questa gita</b>' : rt ? esc(rt.title) : '<span class="muted">itinerario non in elenco</span>'}${rt && o.route_id !== r.id ? ` <span class="muted">· ${esc(S.zoneNames.get(o.zone) || o.zone)}</span>` : ''}</div>
      <div>Neve in alto: <b>${esc(o.snow_top || 'n.d.')}</b>${o.snow_low ? `, in basso: ${esc(o.snow_low)}` : ''}${isNum(o.snow_line) ? ` · quota neve ${m(o.snow_line)}` : ''}</div>
      <div class="${av ? 'warn-text' : 'muted'}">Valanghe: ${esc(o.avalanche_obs || 'n.d.')}</div>
      ${o.url ? `<a href="${esc(o.url)}" target="_blank" rel="noopener">Leggi la relazione su Gulliver ${ICON.ext}</a>` : ''}</li>`;
  }).join('')}</ul><p class="note">Solo dati strutturati: il testo delle relazioni è su Gulliver.</p>`;
}

// ---------- actions / map interplay ----------
function onAction(e) {
  const a = e.target.closest('[data-act]');
  if (!a) return;
  const act = a.dataset.act, id = a.dataset.id ? +a.dataset.id : null;
  if (act === 'toggle') {
    const li = a.closest('.card'); openDetail(li, id);
    setActive(id, 'list');
  } else if (act === 'locate') {
    setActive(id, 'list');
    if (ui.view !== 'map' && window.matchMedia('(max-width: 1179px)').matches) setView('map');
    Map_.highlightMarker(id, { pan: true, popupHtml: markerPopup(id) });
  } else if (act === 'goto') {
    Map_.closePopup();
    if (ui.view === 'map') setView('list');
    setActive(id, 'map', true);
  } else if (act === 'zone-filter') {
    const z = a.dataset.zone;
    Map_.closePopup();
    setState({ z: state.z === z ? '' : z }).then(() => { syncControls(); Map_.selectZone(state.z, ui.dayIndex); toast(state.z ? `Solo la zona ${S.zoneNames.get(z) || z}` : 'Tutte le zone'); });
    if (ui.view === 'map' && state.z) setView('list');
  } else if (act === 'reset') $('#reset').click();
  else if (act === 'retry-day') { S.dayCache.delete(ui.dayIndex); update(); }
}

function setActive(id, from, scroll = from === 'map') {
  ui.active = id;
  $$('.card.active').forEach((c) => c.classList.remove('active'));
  const li = $(`#r-${id}`);
  if (li) {
    li.classList.add('active');
    if (scroll) {
      const narrowMap = ui.view === 'map' && window.matchMedia('(max-width: 1179px)').matches;
      if (!narrowMap) li.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (!narrowMap) $('.title-btn', li).focus({ preventScroll: true });
    }
  }
  if (from === 'map') {
    const narrowMap = ui.view === 'map' && window.matchMedia('(max-width: 1179px)').matches;
    Map_.highlightMarker(id, { popupHtml: narrowMap || !li ? markerPopup(id) : null });
  } else Map_.highlightMarker(id);
}

function markerPopup(id) {
  const i = ui.result.findIndex((x) => x.id === id);
  const it = ui.result[i];
  if (!it) return '';
  const dg = dangerInfo(it);
  return `<div class="pop-in"><p class="pop-t"><b>${i + 1}.</b> ${esc(it.route.title)}</p>
    <p>${m(it.route.drop)} · ${esc(it.route.grade)} · ${esc(it.route.exposure)}</p>
    <p>Neve <b>${n1(it.row.snow)}/5</b> · pericolo <span class="dg dg-${dg.level || 'na'} sm">${dg.level ?? '?'}</span>${dg.est ? ' stima' : ''}${it.row.core ? ' · <b>zona critica</b>' : ''}</p>
    <button type="button" class="btn btn-outline btn-sm" data-act="goto" data-id="${id}">Vedi nella lista</button></div>`;
}

function zoneTooltip(id) {
  const z = ui.day && ui.day.zones[id];
  const name = S.zoneNames.get(id) || id;
  if (!z || !z.danger) return `${esc(name)}: pericolo n.d.`;
  return `<b>${esc(name)}</b>: grado ${z.danger.max ?? '?'}${z.danger.estimated ? ' (stima)' : ''}`;
}

function onZoneClick(id, latlng) {
  const z = ui.day && ui.day.zones[id];
  const name = S.zoneNames.get(id) || id;
  const dg = z && z.danger, w = z && z.weather, sl = z && z.snow_line;
  const sk = sky(w);
  const n = ui.day ? ui.day.items.filter((x) => x.route.zone === id).length : 0;
  const html = `<div class="pop-in"><p class="pop-t"><b>${esc(name)}</b> <span class="muted">· ${esc(S.regionOf.get(id) || regionFromId(id))}</span></p>
    ${dg ? `<p>${dangerBadge(dg.max, dg.estimated, dg.method)}</p>
      ${Array.isArray(dg.bands) && dg.bands.length > 1 ? `<p class="muted">${dg.bands.map((b) => `${bandText(b)}${PERIOD[b[3]] || ''}: ${b[2]}`).join(' · ')}</p>` : ''}
      ${dg.problems && dg.problems.length ? `<p>Problemi: ${dg.problems.map((p) => esc(problemLabel(p.type))).join(', ')}</p>` : ''}` : '<p>Pericolo non disponibile.</p>'}
    ${w ? `<p>${ICON[sk.key] || ''} ${esc(sk.label)}, ${n1(w.t)}°C a 2000 m, raffiche ${n0(w.gust)} km/h, zero termico ${m(w.fzl)}</p>` : ''}
    ${sl && isNum(sl.m) ? `<p>Quota neve circa ${m(sl.m)}</p>` : ''}
    <button type="button" class="btn btn-primary btn-sm" data-act="zone-filter" data-zone="${esc(id)}">${state.z === id ? 'Mostra tutte le zone' : `Mostra solo questa zona (${n0(n)} gite)`}</button></div>`;
  Map_.openZonePopup(id, latlng, html);
}

function renderLegend() {
  $('#legend').innerHTML = `<span class="lg-t">Grado di pericolo massimo della zona</span>
    ${[1, 2, 3, 4, 5].map((l) => `<span class="lg"><span class="dg dg-${l} sm">${l}</span>${DANGER[l]}</span>`).join('')}
    <span class="lg"><span class="sw sw-est"></span>tratteggio = stima</span><span class="lg"><span class="mk mk-lg">1</span>gite in lista</span>`;
}

// ---------- freshness + info ----------
function renderFreshness() {
  const meta = S.meta, src = meta.sources || {};
  const gen = new Date(meta.generated_at);
  const ageH = isNaN(gen) ? null : (Date.now() - gen) / 3600000;
  $('#foot-gen').textContent = `Dati generati ${dateTime(meta.generated_at)}. Ultimo bollettino: ${shortDay((src.bulletins || {}).latest_bulletin_day)}. Ultima relazione Gulliver: ${shortDay((src.gulliver || {}).latest_report_date)}.`;
  const warn = [];
  if (ageH === null) warn.push('Non so quando sono stati generati i dati.');
  else if (ageH > 24) warn.push(`<b>Dati vecchi:</b> generati ${esc(dateTime(meta.generated_at))}, più di ${ageH > 48 ? n0(ageH / 24) + ' giorni' : 'un giorno'} fa. Bollettino e previsioni potrebbero essere superati: controlla il bollettino ufficiale.`);
  if ((src.gulliver || {}).status === 'error') warn.push('Le ultime relazioni Gulliver non sono state scaricate: la neve si basa su relazioni meno recenti.');
  if ((src.bulletins || {}).errors > 0) warn.push('Alcuni bollettini non sono stati scaricati in questo aggiornamento.');
  if ((src.weather || {}).archive_ok === false) warn.push('Archivio meteo non disponibile: per i giorni passati è stata usata la previsione.');
  const box = $('#stale');
  box.hidden = !warn.length;
  box.innerHTML = warn.map((x) => `<p>${x}</p>`).join('');
}

function openInfo() {
  const meta = S.meta, src = meta.sources || {}, mod = meta.models || {};
  const sn = ((mod.snow || {}).test_2025_26) || {};
  const get = (k) => sn[k] || {};
  const base = get('rating: baseline: training mean'), monthly = get('rating: baseline: monthly mean'), rm = get('rating: rating model');
  const famB = get('family: baseline: most frequent family'), famM = get('family: type model');
  const hz = ((mod.danger || {}).horizon_test_2025_26) || [];
  const hzRow = (h) => { const a = hz.find((x) => x.horizon === h && /model/.test(x.method)), b = hz.find((x) => x.horizon === h && /last/.test(x.method)); return a ? `<li>+${h} ${h === 1 ? 'giorno' : 'giorni'}: grado giusto nel <b>${pct(a.accuracy)}</b> dei casi${b ? ` (ripetere l'ultimo grado pubblicato: ${pct(b.accuracy)})` : ''}</li>` : ''; };
  const rb = mod.ranking_backtest || [];
  const rk = (k) => rb.find((x) => x.method === k) || {};
  const blend = rk('blend'), rnd = rk('random'), pop = rk('popularity');
  const w = weights(), t = w.snow + w.weather + w.cover || 1;
  $('#info-body').innerHTML = `
  <section><h3>In breve</h3>
    <p>Per ogni giorno la pagina ordina circa ${n0(S.routes.size)} itinerari Gulliver di Piemonte e Valle d'Aosta secondo la <b>neve attesa</b>, il <b>meteo</b> e l'<b>innevamento alla partenza</b>, e nasconde quelli oltre il <b>grado di pericolo</b> che scegli. È un aiuto per restringere la scelta, non una garanzia: <b>non sostituisce il bollettino ufficiale né le decisioni sul terreno.</b> <a href="https://bollettini.aineva.it" target="_blank" rel="noopener">Bollettino AINEVA ↗</a></p></section>
  <section><h3>Come si calcola il punteggio</h3>
    <p class="formula">punteggio = ${pct(w.snow / t)} × neve + ${pct(w.weather / t)} × meteo + ${pct(w.cover / t)} × innevamento</p>
    <p>Con «Evita le gite affollate» il punteggio diventa 85% × quello sopra + 15% × tranquillità (1 − affollamento); con «Preferisco gite frequentate» 85% + 15% × affollamento. Ogni voce va da 0 a 1; il punteggio mostrato è su 100.</p>
    <ul>
      <li><b>Neve</b> (1–5, riportata su 0–1): un modello allenato su ${n0((mod.snow || {}).n_reports)} relazioni Gulliver (meteo dei giorni precedenti, quota, esposizione, periodo), combinato con le relazioni degli ultimi 10 giorni di gite vicine e simili. Le relazioni contano meno se sono vecchie, lontane, con esposizione o quota diverse, o se da allora ha nevicato, piovuto o fatto caldo.</li>
      <li><b>Meteo</b> (0–1): nuvolosità, raffiche, precipitazioni e temperatura a 2000 m tra le 8 e le 16.</li>
      <li><b>Innevamento</b> (0–1): penalità per i metri di portage tra la partenza e la quota neve stimata (zero quando la quota neve è vicina alla vetta).</li>
      <li><b>Affollamento</b>: relazioni per inverno della gita e del suo parcheggio, quota di gite nel weekend, relazioni degli ultimi 7 giorni. Conta solo se scegli «evita» o «preferisco».</li>
      <li><b>Pericolo valanghe: è un filtro, mai un voto.</b> Grado del bollettino alla quota della gita; «zona critica» quando esposizione e quota della gita ricadono in un problema valanghivo. Le gite con pericolo non disponibile restano nascoste se non chiedi di mostrarle.</li>
    </ul></section>
  <section><h3>Quanto ci si può fidare</h3>
    <ul>
      <li><b>Neve: utile per ordinare, lontano dall'essere preciso.</b> Sulla stagione 2025/26 (non usata per allenarlo) il modello sbaglia il voto in media di <b>${n2(rm.mae)}</b> stelle, contro ${n2(base.mae)} di chi dicesse sempre la media e ${n2(monthly.mae)} con la media del mese: è solo un po' meglio. La correlazione con i voti reali è debole (Spearman ${n2(rm.spearman)}).</li>
      <li>Tipo di neve: indovinato nel ${pct(famM.accuracy)} dei casi, contro ${pct(famB.accuracy)} dicendo sempre il tipo più frequente.</li>
      <li>Classifica, provata a posteriori su ${n0(blend.days)} giorni: tra le prime 3 gite consigliate il ${pct(blend['precision@3'])} ha poi avuto neve da 4 stelle in su, contro il ${pct(rnd['precision@3'])} scegliendo a caso e il ${pct(pop['precision@3'])} scegliendo le più frequentate.</li>
      <li>Pericolo stimato oltre il bollettino:<ul>${[1, 2, 3].map(hzRow).join('')}</ul> La stima non scende mai sotto l'ultimo grado pubblicato. Dove non c'è un bollettino da 7 giorni c'è solo una stima grezza dal meteo (circa 6 volte su 10).</li>
    </ul></section>
  <section><h3>Limiti</h3>
    <ul>
      <li>Scala regionale: il bollettino descrive una zona, non un pendio. I gradi stimati sono l'uscita di un modello, non un bollettino.</li>
      <li>Le relazioni sono distorte verso le giornate belle e i voti sono soggettivi.</li>
      <li>Un solo punto meteo per zona, a 2000 m, previsione non corretta.</li>
      <li>La quota neve viene dalle relazioni recenti (o dalla mediana del mese) e non è prevista.</li>
      <li>Festività non considerate nell'affollamento.</li>
    </ul></section>
  <section><h3>Aggiornamento dei dati</h3>
    <dl class="fresh">
      <div><dt>Dati generati</dt><dd>${esc(dateTime(meta.generated_at))}</dd></div>
      <div><dt>Ultimo bollettino AINEVA</dt><dd>valido ${esc(shortDay((src.bulletins || {}).latest_bulletin_day))}, pubblicato ${esc(dateTime((src.bulletins || {}).latest_publication))}</dd></div>
      <div><dt>Previsione meteo</dt><dd>scaricata ${esc(dateTime((src.weather || {}).forecast_fetched))}${(src.weather || {}).archive_ok === false ? ' (archivio non disponibile)' : ''}</dd></div>
      <div><dt>Relazioni Gulliver</dt><dd>ultima del ${esc(shortDay((src.gulliver || {}).latest_report_date))}, stato: ${esc({ ok: 'aggiornate', cached: 'dalla copia locale', error: 'errore nel download', 'stopped at the page limit': 'parziali (limite pagine)' }[(src.gulliver || {}).status] || (src.gulliver || {}).status || 'n.d.')}</dd></div>
    </dl>
    <p class="note">AINEVA pubblica il bollettino del giorno dopo verso le 17: prima di allora il pericolo di domani è stimato.</p></section>
  <section><h3>Fonti</h3>
    <p>Bollettini <a href="https://bollettini.aineva.it" target="_blank" rel="noopener">AINEVA</a> (open data) · meteo <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0) · micro-regioni <a href="https://www.avalanches.org" target="_blank" rel="noopener">EAWS</a> · itinerari e relazioni <a href="https://www.gulliver.it" target="_blank" rel="noopener">Gulliver</a>, su autorizzazione: i testi non sono ripubblicati, solo categorie e link · mappa © OpenStreetMap, OpenTopoMap (CC-BY-SA), Leaflet.</p></section>`;
  const dlg = $('#info');
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
}

let _toastT = null;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(_toastT); _toastT = setTimeout(() => (t.hidden = true), 1800);
}
