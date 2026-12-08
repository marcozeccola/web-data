// Leaflet map: zones coloured by danger (hatched when estimated) and numbered markers for listed routes.
// Everything degrades to a message when Leaflet (CDN) or the geojson is unavailable.

let L = null, map = null, zoneLayer = null, markerLayer = null, markers = new Map(), selectedZone = '';
let handlers = { zoneClick: null, markerClick: null, zonePopup: null, markerPopup: null };

export function mapAvailable() { return !!map; }

export function initMap(el, geo, opts) {
  L = window.L;
  handlers = { ...handlers, ...opts };
  if (!L) { el.innerHTML = '<p class="map-msg">Mappa non disponibile (libreria cartografica non caricata: sei offline?). La lista funziona comunque.</p>'; return false; }
  if (!geo || !Array.isArray(geo.features)) { el.innerHTML = '<p class="map-msg">Mappa non disponibile: confini delle zone non caricati.</p>'; return false; }
  map = L.map(el, { zoomControl: true, scrollWheelZoom: true, minZoom: 6, maxZoom: 16, zoomSnap: 0.25, attributionControl: true });
  L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17, subdomains: 'abc',
    attribution: 'Mappa © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, SRTM | stile © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
  }).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  zoneLayer = L.geoJSON(geo, {
    style: () => ({ weight: 1.2, color: '#334', opacity: 0.75, fillOpacity: 0.5 }),
    onEachFeature: (f, layer) => {
      layer.on('click', (e) => { if (handlers.zoneClick) handlers.zoneClick(f.properties.id, e.latlng); });
      layer.bindTooltip(() => handlers.zoneTooltip ? handlers.zoneTooltip(f.properties.id) : f.properties.name, { sticky: true, direction: 'top', className: 'zone-tip' });
    },
  }).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  map.setView([45.4, 7.6], 8);
  fitIfVisible();
  return true;
}

// A map created inside a hidden container (phone "Lista" view) has size 0: fit when it first becomes visible.
let fitted = false;
function fitIfVisible() {
  if (fitted || !map) return;
  const s = map.getSize();
  if (!s.x || !s.y) return;
  try { map.fitBounds(zoneLayer.getBounds(), { padding: [8, 8] }); fitted = true; } catch (e) { /* keep default view */ }
}

/** Recolour zones for day index `di`. */
export function setDay(di) {
  if (!zoneLayer) return;
  zoneLayer.eachLayer((layer) => {
    const p = layer.feature.properties;
    const lv = Array.isArray(p.danger) ? p.danger[di] : null;
    const est = Array.isArray(p.estimated) ? !!p.estimated[di] : false;
    const cls = ['zone', lv ? `d${lv}` : 'dna', est ? 'est' : 'off', p.id === selectedZone ? 'sel' : ''].join(' ');
    if (layer._path) layer._path.setAttribute('class', 'leaflet-interactive ' + cls);
    layer.options.className = cls;
  });
}

export function selectZone(id, di) {
  selectedZone = id || '';
  setDay(di);
}

export function openZonePopup(id, latlng, html) {
  if (!map) return;
  let ll = latlng;
  if (!ll) zoneLayer.eachLayer((l) => { if (l.feature.properties.id === id) ll = l.getBounds().getCenter(); });
  if (ll) L.popup({ maxWidth: 320, className: 'pop' }).setLatLng(ll).setContent(html).openOn(map);
}

/** items: [{id, lat, lon, rank, title}] */
export function setMarkers(items, activeId) {
  if (!markerLayer) return;
  markerLayer.clearLayers();
  markers = new Map();
  for (const it of items) {
    if (typeof it.lat !== 'number' || typeof it.lon !== 'number') continue;
    const icon = L.divIcon({
      className: 'mk-wrap',
      html: `<span class="mk${it.rank <= 3 ? ' mk-top' : ''}${it.id === activeId ? ' mk-on' : ''}">${it.rank}</span>`,
      iconSize: [28, 28], iconAnchor: [14, 14],
    });
    const mk = L.marker([it.lat, it.lon], { icon, title: `${it.rank}. ${it.title}`, keyboard: true, riseOnHover: true, zIndexOffset: 1000 - it.rank });
    mk.on('click', () => { if (handlers.markerClick) handlers.markerClick(it.id); });
    mk.addTo(markerLayer);
    markers.set(it.id, mk);
  }
}

export function highlightMarker(id, { pan = false, popupHtml = null } = {}) {
  if (!map) return;
  for (const [mid, mk] of markers) {
    const el = mk.getElement && mk.getElement();
    if (el) el.querySelector('.mk')?.classList.toggle('mk-on', mid === id);
    mk.setZIndexOffset(mid === id ? 5000 : 0);
  }
  const mk = markers.get(id);
  if (mk && (pan || popupHtml)) { map.invalidateSize(); fitted = true; }
  if (mk && pan) map.setView(mk.getLatLng(), Math.max(map.getZoom(), 11), { animate: true });
  if (mk && popupHtml) L.popup({ maxWidth: 300, className: 'pop', offset: [0, -10] }).setLatLng(mk.getLatLng()).setContent(popupHtml).openOn(map);
}

export function refreshSize() { if (map) setTimeout(() => { map.invalidateSize(); fitIfVisible(); }, 30); }
export function closePopup() { if (map) map.closePopup(); }
