// Leaflet map: bulletin zones coloured by danger (hatched when estimated) and numbered route markers.
// Leaflet comes from a CDN: when it or the zone file is missing the map shows a message and the
// list keeps working.

let L = null;
let map = null;
let zoneLayer = null;
let markerLayer = null;
let markers = new Map();
let selectedZone = '';
let dayIndex = 0;
let fitted = false;
let handlers = {};

export function initMap(el, geo, callbacks) {
  L = window.L;
  handlers = callbacks;
  if (!L) {
    el.innerHTML = '<p class="map-msg">Mappa non disponibile: la libreria cartografica non è stata caricata. La lista funziona comunque.</p>';
    return;
  }
  if (!Array.isArray(geo?.features)) {
    el.innerHTML = '<p class="map-msg">Mappa non disponibile: confini delle zone non caricati.</p>';
    return;
  }

  map = L.map(el, { minZoom: 6, maxZoom: 16, zoomSnap: 0.25 });
  L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17,
    subdomains: 'abc',
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, SRTM | © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
  }).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');

  zoneLayer = L.geoJSON(geo, {
    style: () => ({ weight: 1.2, color: '#334155', opacity: 0.7, fillOpacity: 0.45 }),
    onEachFeature: (feature, layer) => {
      const { id } = feature.properties;
      layer.on('click', (e) => handlers.zoneClick?.(id, e.latlng));
      layer.bindTooltip(() => handlers.zoneTooltip?.(id) ?? id, { sticky: true, direction: 'top', className: 'zone-tip' });
    },
  }).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  map.setView([45.4, 7.6], 8);
  fitToZones();
}

// A map created inside a hidden container has size 0: fit it the first time it becomes visible.
function fitToZones() {
  if (fitted || !map) return;
  const size = map.getSize();
  if (!size.x || !size.y) return;
  map.fitBounds(zoneLayer.getBounds(), { padding: [8, 8] });
  fitted = true;
}

// Classes, not Leaflet styles, so the EAWS colours and the hatch patterns live in the stylesheet.
function paintZones() {
  zoneLayer?.eachLayer((layer) => {
    const p = layer.feature.properties;
    const level = p.danger?.[dayIndex];
    const estimated = !!p.estimated?.[dayIndex];
    const cls = ['zone', level ? `d${level}` : 'dna', estimated ? 'est' : '', p.id === selectedZone ? 'sel' : '']
      .filter(Boolean).join(' ');
    layer._path?.setAttribute('class', `leaflet-interactive ${cls}`);
  });
}

export function showDay(i) { dayIndex = i; paintZones(); }
export function selectZone(id) { selectedZone = id || ''; paintZones(); }

export function openZonePopup(id, latlng, html) {
  if (!map) return;
  let at = latlng;
  if (!at) zoneLayer.eachLayer((l) => { if (l.feature.properties.id === id) at = l.getBounds().getCenter(); });
  if (at) L.popup({ maxWidth: 320 }).setLatLng(at).setContent(html).openOn(map);
}

/** @param items [{id, lat, lon, rank, title}] */
export function setMarkers(items, activeId) {
  if (!markerLayer) return;
  markerLayer.clearLayers();
  markers = new Map();
  for (const it of items) {
    if (typeof it.lat !== 'number' || typeof it.lon !== 'number') continue;
    const cls = ['mk', it.rank <= 3 ? 'mk-top' : '', it.id === activeId ? 'mk-on' : ''].filter(Boolean).join(' ');
    const icon = L.divIcon({ className: 'mk-wrap', html: `<span class="${cls}">${it.rank}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] });
    const marker = L.marker([it.lat, it.lon], { icon, title: `${it.rank}. ${it.title}`, riseOnHover: true, zIndexOffset: 1000 - it.rank });
    marker.on('click', () => handlers.markerClick?.(it.id));
    marker.addTo(markerLayer);
    markers.set(it.id, marker);
  }
}

export function highlightMarker(id, { pan = false, popupHtml = null } = {}) {
  if (!map) return;
  for (const [markerId, marker] of markers) {
    marker.getElement()?.querySelector('.mk')?.classList.toggle('mk-on', markerId === id);
    marker.setZIndexOffset(markerId === id ? 5000 : 0);
  }
  const marker = markers.get(id);
  if (!marker) return;
  if (pan || popupHtml) { map.invalidateSize(); fitted = true; }
  if (pan) map.setView(marker.getLatLng(), Math.max(map.getZoom(), 11), { animate: true });
  if (popupHtml) L.popup({ maxWidth: 300, offset: [0, -10] }).setLatLng(marker.getLatLng()).setContent(popupHtml).openOn(map);
}

/** Call after the map container changes size or becomes visible. */
export function refreshSize() {
  if (!map) return;
  setTimeout(() => { map.invalidateSize(); fitToZones(); }, 30);
}

export function closePopup() { map?.closePopup(); }
