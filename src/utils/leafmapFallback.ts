export interface LeafmapPoint {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  timestamp?: string | null;
  label?: string | null;
}

export interface ClientLeafmapOptions {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  timestamp?: string | null;
  basemap: 'street' | 'satellite';
  zoom?: number;
  markerLabel?: string;
  geofenceRadius?: number | null;
  previous?: LeafmapPoint | null;
  history?: any[];
}

const isValidCoord = (lat: any, lon: any): boolean =>
  typeof lat === 'number' &&
  typeof lon === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lon) &&
  Math.abs(lat) <= 90 &&
  Math.abs(lon) <= 180 &&
  !(lat === 0 && lon === 0);

const escapeHtml = (value: string): string =>
  String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * Generates an interactive Leaflet + GeoJSON map HTML matching the Python Leafmap schema
 * so both Geolocation and Parental Control stay interactive offline or prior to backend redeploy.
 */
export function buildClientLeafmapHtml(opts: ClientLeafmapOptions): string | null {
  if (!isValidCoord(opts.latitude, opts.longitude)) {
    return null;
  }

  const features: any[] = [];
  const label = escapeHtml(opts.markerLabel || 'Live Device');
  const accuracy = typeof opts.accuracy === 'number' && opts.accuracy > 0 ? opts.accuracy : 25;
  const zoom = opts.zoom ?? 15;

  features.push({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [opts.longitude, opts.latitude] },
    properties: {
      role: 'current',
      label,
      accuracy,
      timestamp: opts.timestamp || '',
    },
  });

  if (opts.previous && isValidCoord(opts.previous.latitude, opts.previous.longitude)) {
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [opts.previous.longitude, opts.previous.latitude] },
      properties: {
        role: 'previous',
        label: 'Previous Location',
        timestamp: opts.previous.timestamp || '',
      },
    });
    features.push({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [
          [opts.previous.longitude, opts.previous.latitude],
          [opts.longitude, opts.latitude],
        ],
      },
      properties: { role: 'comparison_vector' },
    });
  }

  const trailCoords: number[][] = [];
  if (Array.isArray(opts.history)) {
    for (const pt of opts.history) {
      const hLat = typeof pt?.latitude === 'number' ? pt.latitude : parseFloat(pt?.latitude);
      const hLon = typeof pt?.longitude === 'number' ? pt.longitude : parseFloat(pt?.longitude);
      if (isValidCoord(hLat, hLon)) {
        trailCoords.push([hLon, hLat]);
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [hLon, hLat] },
          properties: {
            role: 'history',
            timestamp: pt?.updated_at || pt?.timestamp || '',
            accuracy: pt?.accuracy ?? null,
          },
        });
      }
    }
  }
  if (trailCoords.length >= 2) {
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: trailCoords },
      properties: { role: 'history_path' },
    });
  }

  const geojson = { type: 'FeatureCollection', features };
  const payloadJson = JSON.stringify({
    lat: opts.latitude,
    lon: opts.longitude,
    accuracy,
    geofenceRadius: typeof opts.geofenceRadius === 'number' && opts.geofenceRadius > 0 ? opts.geofenceRadius : null,
    basemap: opts.basemap,
    zoom,
    label,
    timestamp: opts.timestamp || '',
    geojson,
  }).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    html, body, #map { margin: 0; padding: 0; width: 100%; height: 100%; background: #0f172a; }
    .aepttas-badge { font-family: -apple-system, sans-serif; font-size: 12px; color: #0f172a; }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    (function() {
      var cfg = ${payloadJson};
      if (typeof L === 'undefined') {
        document.getElementById('map').innerHTML =
          '<div style="color:#cbd5e1;padding:20px;font-family:sans-serif;text-align:center;">' +
          '<b>' + cfg.label + '</b><br/>' + cfg.lat.toFixed(5) + ', ' + cfg.lon.toFixed(5) + '</div>';
        return;
      }

      var map = L.map('map', { zoomControl: false, attributionControl: false }).setView([cfg.lat, cfg.lon], cfg.zoom);
      var streetLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 });
      var satLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 });

      if (cfg.basemap === 'satellite') {
        satLayer.addTo(map);
      } else {
        streetLayer.addTo(map);
      }
      L.control.layers({ 'Street': streetLayer, 'Satellite': satLayer }, null, { position: 'topright' }).addTo(map);

      if (cfg.accuracy && cfg.accuracy > 0) {
        L.circle([cfg.lat, cfg.lon], {
          radius: cfg.accuracy,
          color: '#06b6d4',
          fillColor: '#06b6d4',
          fillOpacity: 0.14,
          weight: 1.5
        }).addTo(map);
      }

      if (cfg.geofenceRadius) {
        L.circle([cfg.lat, cfg.lon], {
          radius: cfg.geofenceRadius,
          color: '#22c55e',
          fillColor: '#22c55e',
          fillOpacity: 0.10,
          dashArray: '6,4',
          weight: 2
        }).addTo(map);
      }

      L.geoJSON(cfg.geojson, {
        style: function(feature) {
          if (feature.properties && feature.properties.role === 'comparison_vector') {
            return { color: '#f59e0b', weight: 2.5, dashArray: '5,5' };
          }
          return { color: '#8b5cf6', weight: 3, opacity: 0.8 };
        },
        pointToLayer: function(feature, latlng) {
          var role = feature.properties && feature.properties.role;
          if (role === 'current') {
            return L.circleMarker(latlng, { radius: 8, color: '#ffffff', weight: 2.5, fillColor: '#06b6d4', fillOpacity: 1 });
          }
          if (role === 'previous') {
            return L.circleMarker(latlng, { radius: 6, color: '#ffffff', weight: 1.5, fillColor: '#f59e0b', fillOpacity: 0.9 });
          }
          return L.circleMarker(latlng, { radius: 4, color: '#8b5cf6', weight: 1, fillColor: '#a78bfa', fillOpacity: 0.75 });
        },
        onEachFeature: function(feature, layer) {
          var p = feature.properties || {};
          if (p.role === 'current') {
            layer.bindPopup('<div class="aepttas-badge"><b>' + cfg.label + '</b><br/>' +
              cfg.lat.toFixed(5) + ', ' + cfg.lon.toFixed(5) + '<br/>Accuracy: ±' + Math.round(cfg.accuracy) + 'm</div>');
          } else if (p.role === 'previous') {
            layer.bindPopup('<div class="aepttas-badge"><b>Previous Fix</b><br/>' + (p.timestamp || '') + '</div>');
          }
        }
      }).addTo(map);

      window.aepttasMap = {
        zoomIn: function() { map.zoomIn(); },
        zoomOut: function() { map.zoomOut(); },
        recenter: function(lat, lon, z) { map.setView([lat || cfg.lat, lon || cfg.lon], z || cfg.zoom); },
        setBasemap: function(mode) {
          if (mode === 'satellite') {
            if (map.hasLayer(streetLayer)) map.removeLayer(streetLayer);
            if (!map.hasLayer(satLayer)) satLayer.addTo(map);
          } else {
            if (map.hasLayer(satLayer)) map.removeLayer(satLayer);
            if (!map.hasLayer(streetLayer)) streetLayer.addTo(map);
          }
        }
      };
    })();
  </script>
</body>
</html>`;
}
