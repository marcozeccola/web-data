// "Dove vado?" — ranks the ski-touring routes of the selected day in the browser.
// Data: web/data/*.json written by src/app_update.py. Nothing is sent anywhere.

import { GRADES, EXPOSURES, makePresets, scoreRow, excludeReason, normText, setDefaultWeights } from './js/score.js';
import { esc, isNum, n0, plural, DANGER, EXPOSURE_SHORT, GRADE_LABEL, ICON, localISO, longDay } from './js/format.js';
import { DEFAULTS, DROP_PRESETS, readState, writeState, gradesUpTo, panelFilterCount } from './js/state.js';
import { store, loadCore, loadExtras, loadDay, isDayLoaded, forgetDay, regionOf, zoneName } from './js/data.js';
import { routeCard, routeDetail, routePopup, zonePopup, zoneTooltip } from './js/views/route.js';
import { dayTabs, dayStatus, freshnessWarnings, footerText, mapLegend, infoContent } from './js/views/page.js';
import * as mapView from './js/map.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const PAGE_SIZE = 25;
const MAX_MARKERS = 75;
const TOP_PICKS = 3;
const TOMORROW_FROM_HOUR = 15;   // in the afternoon the question becomes "where do I go tomorrow?"
const NARROW = window.matchMedia('(max-width: 1023px)');

let presets = null;
let state = { ...DEFAULTS };
const ui = {
  dayIndex: 0,
  day: null,            // {items, zones} of the selected day
  result: [],           // listed items, in order
  matched: 0,           // items passing the filters before grouping by car park
  hidden: {},           // exclusion reason -> count
  clusters: new Map(),  // car park id -> matching items
  shown: PAGE_SIZE,
  open: new Set(),      // ids of expanded cards
  active: null,         // id highlighted in list and map
  view: 'list',         // narrow screens show either the list or the map
};

// The headless smoke check reads these attributes from the DOM.
function recordError(message) {
  const root = document.documentElement.dataset;
  root.jsErrors = String((Number(root.jsErrors) || 0) + 1);
  root.lastError = String(message).slice(0, 200);
}
window.addEventListener('error', (e) => recordError(e.message));
window.addEventListener('unhandledrejection', (e) => recordError(e.reason));

boot();

// ---------- startup ----------

async function boot() {
  fillIcons();
  try {
    await loadCore();
  } catch (e) {
    showFatal(e);
    return;
  }
  presets = makePresets(store.meta.weights);
  const def = presets.neve;
  setDefaultWeights({ snow: def.snow, weather: def.weather, cover: def.cover });
  await loadExtras();

  state = readState(presets);
  buildControls();
  bindEvents();
  renderFreshness();
  mapView.initMap($('#map'), store.zonesGeo, {
    zoneClick: openZonePopup,
    zoneTooltip: (id) => zoneTooltip(id, ui.day?.zones[id]),
    markerClick: (id) => setActive(id, { from: 'map' }),
  });
  $('#legend').innerHTML = mapLegend();

  await update();
  store.days.forEach((_, i) => { if (i !== ui.dayIndex) loadDay(i).catch(() => {}); });
  document.documentElement.dataset.ready = '1';
}

function fillIcons(root = document) {
  for (const slot of $$('.ic-slot', root)) slot.outerHTML = ICON[slot.dataset.icon] || '';
}

function showFatal(error) {
  $('#summary').innerHTML = `<div class="banner banner-error" role="alert">
    <p><b>Non riesco a caricare i dati.</b> ${esc(error?.message ?? error)}.</p>
    <p>Controlla la connessione o riprova tra poco. Il bollettino ufficiale è su <a href="https://bollettini.aineva.it" target="_blank" rel="noopener">bollettini.aineva.it</a>.</p>
    <button type="button" class="btn btn-primary" onclick="location.reload()">Riprova</button></div>`;
  document.documentElement.dataset.ready = 'error';
  recordError(`fatal: ${error?.message}`);
}

function selectedDayIndex() {
  if (state.d >= 0 && state.d < store.days.length) return state.d;
  const today = store.days.findIndex((d) => d.date === localISO(new Date()));
  if (today < 0) return 0;
  return new Date().getHours() >= TOMORROW_FROM_HOUR && store.days[today + 1] ? today + 1 : today;
}

function weights() {
  if (state.p === 'custom' && state.ws + state.ww + state.wc > 0) {
    return { snow: state.ws / 100, weather: state.ww / 100, cover: state.wc / 100 };
  }
  const { snow, weather, cover } = presets[state.p] || presets.neve;
  return { snow, weather, cover };
}

// ---------- controls ----------

function buildControls() {
  $('#pmax').innerHTML = [1, 2, 3, 4, 5].map((level) => `
    <label title="Fino al grado ${level} – ${DANGER[level]}"><input type="radio" name="pmax" value="${level}"><span class="dg dg-${level}">${level}</span></label>`).join('');
  $('#drop').innerHTML = DROP_PRESETS.map((p) => `<option value="${p.value}">${p.label}</option>`).join('');
  $('#gmax').innerHTML = '<option value="">Qualsiasi</option>'
    + GRADES.map((g) => `<option value="${g}">Fino a ${g} · ${GRADE_LABEL[g]}</option>`).join('');
  $('#presets').innerHTML = Object.entries(presets).map(([key, p]) => `
    <label class="option"><input type="radio" name="p" value="${key}"><span>${esc(p.label)}</span></label>`).join('');
  $('#exposures').innerHTML = EXPOSURES.map((e) => `
    <button type="button" class="chip" data-exposure="${esc(e)}" aria-pressed="false" title="${esc(e)}">${esc(EXPOSURE_SHORT[e])}</button>`).join('');

  const byRegion = new Map();
  for (const [id, name] of [...store.zoneNames].sort((a, b) => a[1].localeCompare(b[1], 'it'))) {
    const region = regionOf(id) || 'Altro';
    if (!byRegion.has(region)) byRegion.set(region, []);
    byRegion.get(region).push(`<option value="${esc(id)}">${esc(name)}</option>`);
  }
  $('#zone-select').insertAdjacentHTML('beforeend', [...byRegion].sort()
    .map(([region, options]) => `<optgroup label="${esc(region)}">${options.join('')}</optgroup>`).join(''));

  syncControls();
}

/** Puts the state into every control; the only place that writes control values. */
function syncControls() {
  const form = $('#filter-form').elements;
  $$('input[name="pmax"]').forEach((r) => { r.checked = Number(r.value) === state.pmax; });
  $('#pmax').dataset.max = state.pmax;

  const drop = `${state.dmin}-${state.dmax}`;
  const dropSelect = $('#drop');
  dropSelect.querySelector('option[data-custom]')?.remove();
  if (!DROP_PRESETS.some((p) => p.value === drop)) {
    dropSelect.insertAdjacentHTML('beforeend', `<option value="${drop}" data-custom>${n0(state.dmin)} – ${n0(state.dmax)} m</option>`);
  }
  dropSelect.value = drop;
  $('#gmax').value = state.gmax;
  $('#q').value = state.q;
  $('#sort').value = state.sort;

  form.core.checked = !!state.core;
  form.unk.checked = !!state.unk;
  form.grp.checked = !!state.grp;
  form.reg.value = state.reg;
  form.z.value = state.z;
  form.smin.value = String(state.smin);
  form.port.value = String(state.port);
  $$('input[name="cr"]').forEach((r) => { r.checked = r.value === state.cr; });
  $$('input[name="p"]').forEach((r) => { r.checked = r.value === state.p; });

  const w = weights();
  form.ws.value = Math.round(w.snow * 100);
  form.ww.value = Math.round(w.weather * 100);
  form.wc.value = Math.round(w.cover * 100);
  $('#weights').hidden = state.p !== 'custom';
  $$('#weights output').forEach((o) => { o.textContent = `${o.nextElementSibling.value}`; });

  const exposures = new Set(state.exp ? state.exp.split(',') : []);
  $$('[data-exposure]').forEach((b) => b.setAttribute('aria-pressed', String(exposures.has(b.dataset.exposure))));

  const count = panelFilterCount(state);
  $('#filter-count').hidden = !count;
  $('#filter-count').textContent = count;
}

function setState(patch, { keepPage = false } = {}) {
  Object.assign(state, patch);
  if (!keepPage) ui.shown = PAGE_SIZE;
  writeState(state);
  syncControls();
  return update();
}

let debounceTimer = null;
function debounce(fn, ms = 150) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(fn, ms);
}

function bindEvents() {
  $('#pmax').addEventListener('change', (e) => setState({ pmax: Number(e.target.value) }));
  $('#drop').addEventListener('change', (e) => {
    const [dmin, dmax] = e.target.value.split('-').map(Number);
    setState({ dmin, dmax });
  });
  $('#gmax').addEventListener('change', (e) => setState({ gmax: e.target.value }));
  $('#q').addEventListener('input', (e) => debounce(() => setState({ q: e.target.value.trim() ? e.target.value : '' }), 200));
  $('#sort').addEventListener('change', (e) => setState({ sort: e.target.value }));
  $('#more').addEventListener('click', () => { ui.shown += PAGE_SIZE; renderList(); });

  $('#days').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-day]');
    if (tab) selectDay(Number(tab.dataset.day));
  });
  $('#days').addEventListener('keydown', (e) => {
    const n = store.days.length;
    const next = { ArrowLeft: ui.dayIndex - 1, ArrowRight: ui.dayIndex + 1, Home: 0, End: n - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const target = (next + n) % n;
    selectDay(target).then(() => $(`[data-day="${target}"]`)?.focus());
  });

  bindFilterPanel();

  $('#open-info').addEventListener('click', () => {
    $('#info-body').innerHTML = infoContent(store.meta, store.routes.size, weights());
    $('#info').showModal();
  });
  for (const dialog of $$('dialog')) {
    dialog.addEventListener('click', (e) => {
      // A click on the backdrop lands on the <dialog> element itself.
      if (e.target === dialog || e.target.closest('[data-close]')) dialog.close();
    });
  }

  $('#view-toggle').addEventListener('click', () => setView(ui.view === 'list' ? 'map' : 'list'));
  NARROW.addEventListener('change', () => setView('list'));
  window.addEventListener('hashchange', () => { state = readState(presets); ui.shown = PAGE_SIZE; syncControls(); update(); });
  document.addEventListener('click', onAction);
}

function bindFilterPanel() {
  const panel = $('#filters');
  const form = $('#filter-form');
  $('#open-filters').addEventListener('click', () => panel.showModal());

  form.addEventListener('change', (e) => {
    const { name, value, checked } = e.target;
    if (['core', 'unk', 'grp'].includes(name)) setState({ [name]: checked ? 1 : 0 });
    else if (name === 'cr') setState({ cr: value });
    else if (name === 'smin' || name === 'port') setState({ [name]: Number(value) });
    else if (name === 'z') setState({ z: value });
    else if (name === 'reg') {
      // A zone from the other region would leave the list empty: drop it.
      const zoneElsewhere = state.z && value && regionOf(state.z) !== value;
      setState({ reg: value, ...(zoneElsewhere ? { z: '' } : {}) });
    } else if (name === 'p') {
      // Switching to "custom" starts the sliders from the preset that was selected.
      const patch = { p: value };
      if (value === 'custom' && state.p !== 'custom') {
        const w = weights();
        Object.assign(patch, { ws: Math.round(w.snow * 100), ww: Math.round(w.weather * 100), wc: Math.round(w.cover * 100) });
      }
      setState(patch);
    }
  });

  for (const key of ['ws', 'ww', 'wc']) {
    form.elements[key].addEventListener('input', (e) => {
      state[key] = Number(e.target.value);
      e.target.previousElementSibling.textContent = e.target.value;
      debounce(() => setState({}));
    });
  }

  $('#exposures').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-exposure]');
    if (!chip) return;
    const selected = new Set(state.exp ? state.exp.split(',') : []);
    if (selected.has(chip.dataset.exposure)) selected.delete(chip.dataset.exposure);
    else selected.add(chip.dataset.exposure);
    const all = selected.size === EXPOSURES.length;
    setState({ exp: all ? '' : EXPOSURES.filter((x) => selected.has(x)).join(',') });
  });

  $('#reset').addEventListener('click', resetFilters);
}

function resetFilters() {
  // Day and sort are not filters: keep them.
  state = { ...DEFAULTS, d: state.d, sort: state.sort };
  setState({});
  toast('Filtri azzerati');
}

function setView(view) {
  ui.view = view;
  $('#layout').dataset.view = view;
  const toggle = $('#view-toggle');
  toggle.setAttribute('aria-pressed', String(view === 'map'));
  toggle.innerHTML = view === 'map' ? `${ICON.list}<span>Lista</span>` : `${ICON.map}<span>Mappa</span>`;
  if (view === 'map') mapView.refreshSize();
  else window.scrollTo({ top: $('#results').offsetTop - 8 });
}

async function selectDay(i) {
  ui.open.clear();
  ui.active = null;
  await setState({ d: i });
}

// ---------- ranking ----------

let updateToken = 0;

async function update() {
  const token = ++updateToken;
  const di = selectedDayIndex();
  ui.dayIndex = di;
  $('#days').innerHTML = dayTabs(store.days, di);
  $('#results').setAttribute('aria-busy', 'true');
  if (!isDayLoaded(di)) $('#summary').innerHTML = '<p class="muted">Carico i dati del giorno…</p>';

  let day;
  try {
    day = await loadDay(di);
  } catch (e) {
    if (token === updateToken) showDayError(e);
    return;
  }
  // A newer update started while this day was loading: let that one render.
  if (token !== updateToken) return;

  ui.day = day;
  renderStatus();
  mapView.showDay(di);
  mapView.selectZone(state.z);
  rank();
  renderList();
  $('#results').setAttribute('aria-busy', 'false');
}

function showDayError(error) {
  ui.day = null;
  $('#status').innerHTML = '';
  $('#list').innerHTML = '';
  $('#more').hidden = true;
  $('#summary').innerHTML = `<div class="banner banner-error" role="alert">
    <p><b>Dati di questo giorno non disponibili.</b> ${esc(error.message)}.</p>
    <button type="button" class="btn btn-outline" data-act="retry-day">Riprova</button></div>`;
  mapView.setMarkers([]);
}

const SORTERS = {
  score: (a, b) => desc(a.s.score, b.s.score),
  snow: (a, b) => desc(a.row.snow, b.row.snow) || desc(a.s.score, b.s.score),
  weather: (a, b) => desc(a.row.weather, b.row.weather) || desc(a.s.score, b.s.score),
  drop: (a, b) => a.route.drop - b.route.drop || desc(a.s.score, b.s.score),
};
// Missing values sort last.
const desc = (a, b) => (isNum(b) ? b : -Infinity) - (isNum(a) ? a : -Infinity);

function rank() {
  const filters = {
    q: normText(state.q.trim()),
    zone: state.z,
    region: state.reg,
    dmin: state.dmin,
    dmax: state.dmax,
    grades: gradesUpTo(state.gmax),
    expo: state.exp ? new Set(state.exp.split(',')) : null,
    smin: state.smin,
    port: state.port,
    unk: !!state.unk,
    pmax: state.pmax,
    core: !!state.core,
  };
  const w = weights();
  const hidden = {};
  const matched = [];
  for (const item of ui.day.items) {
    const reason = excludeReason(item, filters);
    if (reason) { hidden[reason] = (hidden[reason] || 0) + 1; continue; }
    item.s = scoreRow(item.row, w, state.cr);
    matched.push(item);
  }
  // Ties keep the file order, which is the server's ranking.
  matched.sort((a, b) => SORTERS[state.sort](a, b) || a.idx - b.idx);

  const clusters = new Map();
  for (const item of matched) {
    const c = item.route.cluster;
    if (c == null) continue;
    if (!clusters.has(c)) clusters.set(c, []);
    clusters.get(c).push(item);
  }

  let result = matched;
  if (state.grp) {
    const seen = new Set();
    result = matched.filter((item) => {
      const c = item.route.cluster;
      if (c == null) return true;
      if (seen.has(c)) return false;
      seen.add(c);
      return true;
    });
  }
  Object.assign(ui, { result, matched: matched.length, hidden, clusters });
}

const siblingsOf = (item) => (ui.clusters.get(item.route.cluster) || []).filter((x) => x.id !== item.id);

// ---------- rendering ----------

function renderStatus() {
  const accuracy = (h) => store.meta.models?.danger?.horizon_test_2025_26
    ?.find((r) => r.horizon === h && /model/.test(r.method))?.accuracy;
  const { kind, html } = dayStatus(store.days[ui.dayIndex], ui.day.zones, accuracy);
  const status = $('#status');
  status.className = `status status-${kind}`;
  status.innerHTML = html;
}

function summaryHtml() {
  const { result, matched, hidden } = ui;
  const when = longDay(store.days[ui.dayIndex].date);
  const safety = [
    hidden.danger && `${n0(hidden.danger)} con pericolo oltre il grado ${state.pmax}`,
    hidden.core && `${n0(hidden.core)} in zona critica`,
    hidden.unk && `${n0(hidden.unk)} senza dato di pericolo`,
  ].filter(Boolean);
  const safetyLine = safety.length ? `<p class="summary-hidden">Nascoste per sicurezza: ${safety.join(' · ')}.</p>` : '';
  const caution = state.pmax >= 3
    ? '<p class="summary-caution">Dal grado 3 servono esperienza e scelte di itinerario molto prudenti.</p>' : '';

  if (!result.length) {
    return `<h2>Nessuna gita per ${esc(when)}</h2>${safetyLine}
      <p class="muted">Prova ad allargare dislivello, difficoltà o zona${state.q ? ', o cambia la ricerca' : ''}.</p>
      <button type="button" class="btn btn-outline btn-sm" data-act="reset">Azzera i filtri</button>`;
  }
  const grouped = state.grp && matched > result.length
    ? `<p class="summary-hidden">In elenco una gita per parcheggio: ${n0(result.length)}. Le altre sono nel dettaglio di ogni gita.</p>` : '';
  return `<h2>${plural(matched, 'gita', 'gite')} per ${esc(when)}</h2>${grouped}${safetyLine}${caution}`;
}

function renderList() {
  const shown = ui.result.slice(0, ui.shown);
  $('#summary').innerHTML = summaryHtml();
  const ranked = state.sort === 'score';
  $('#list').innerHTML = shown.map((item, i) => routeCard(item, i + 1, {
    highlight: ranked && i < TOP_PICKS,
    active: ui.active === item.id,
    siblings: state.grp ? siblingsOf(item).length : 0,
    crowdMode: state.cr,
  })).join('');

  for (const id of ui.open) {
    const card = $(`#r-${id}`);
    if (card) toggleDetail(card, id, true);
  }

  const rest = ui.result.length - shown.length;
  const more = $('#more');
  more.hidden = rest <= 0;
  more.textContent = `Mostra altre ${Math.min(PAGE_SIZE, rest)} (ne restano ${n0(rest)})`;
  $('#apply').textContent = ui.matched ? `Mostra ${plural(ui.matched, 'gita', 'gite')}` : 'Nessuna gita: chiudi';

  mapView.setMarkers(shown.slice(0, MAX_MARKERS).map((item, i) => ({
    id: item.id, lat: item.route.lat, lon: item.route.lon, rank: i + 1, title: item.route.title,
  })), ui.active);
}

function toggleDetail(card, id, forceOpen = false) {
  const panel = $('.detail', card);
  const open = forceOpen || panel.hidden;
  card.classList.toggle('open', open);
  $$('[data-act="toggle"]', card).forEach((b) => b.setAttribute('aria-expanded', String(open)));
  if (!open) {
    panel.hidden = true;
    ui.open.delete(id);
    return;
  }
  const item = ui.result.find((x) => x.id === id);
  if (!item) return;
  panel.innerHTML = routeDetail(item, { crowdMode: state.cr, day: store.days[ui.dayIndex], siblings: siblingsOf(item) });
  panel.hidden = false;
  ui.open.add(id);
}

function renderFreshness() {
  const warnings = freshnessWarnings(store.meta);
  const box = $('#stale');
  box.hidden = !warnings.length;
  box.innerHTML = warnings.map((w) => `<p>${w}</p>`).join('');
  $('#footer-data').textContent = footerText(store.meta);
}

// ---------- list ↔ map ----------

function onAction(e) {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const id = el.dataset.id ? Number(el.dataset.id) : null;
  switch (el.dataset.act) {
    case 'toggle':
      toggleDetail(el.closest('.card'), id);
      setActive(id, { from: 'list' });
      break;
    case 'locate':
      setActive(id, { from: 'list' });
      if (NARROW.matches) setView('map');
      mapView.highlightMarker(id, { pan: true, popupHtml: popupFor(id) });
      break;
    case 'goto':
      mapView.closePopup();
      if (ui.view === 'map') setView('list');
      setActive(id, { from: 'map', scroll: true });
      break;
    case 'zone-filter': {
      const zone = state.z === el.dataset.zone ? '' : el.dataset.zone;
      mapView.closePopup();
      setState({ z: zone }).then(() => toast(zone ? `Solo la zona ${zoneName(zone)}` : 'Tutte le zone'));
      if (zone && ui.view === 'map') setView('list');
      break;
    }
    case 'reset':
      resetFilters();
      break;
    case 'retry-day':
      forgetDay(ui.dayIndex);
      update();
      break;
    default:
  }
}

function setActive(id, { from, scroll = from === 'map' }) {
  ui.active = id;
  $$('.card.active').forEach((c) => c.classList.remove('active'));
  const card = $(`#r-${id}`);
  card?.classList.add('active');
  const mapOnly = ui.view === 'map' && NARROW.matches;
  if (card && scroll && !mapOnly) {
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('.title-btn', card).focus({ preventScroll: true });
  }
  // From the map, a popup is needed only when the card is not on screen next to it.
  const needsPopup = from === 'map' && (mapOnly || !card);
  mapView.highlightMarker(id, { popupHtml: needsPopup ? popupFor(id) : null });
}

function popupFor(id) {
  const i = ui.result.findIndex((x) => x.id === id);
  return i < 0 ? '' : routePopup(ui.result[i], i + 1);
}

function openZonePopup(id, latlng) {
  const routeCount = ui.day ? ui.day.items.filter((x) => x.route.zone === id).length : 0;
  mapView.openZonePopup(id, latlng, zonePopup(id, ui.day?.zones[id], {
    routeCount, region: regionOf(id), selected: state.z === id,
  }));
}

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 1800);
}
