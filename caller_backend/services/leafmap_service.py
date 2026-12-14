# caller_backend/services/leafmap_service.py
"""
Reusable Leafmap Geospatial Visualization Service for Aepttas Shield.
Shared by both the Geolocation Module and Parental Control Module.
"""

import html as html_lib
import json
import logging
import math
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import folium
import leafmap.foliumap as leafmap

logger = logging.getLogger("unified_backend.leafmap_service")

ESRI_SATELLITE_TILES = (
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
)
ESRI_SATELLITE_ATTR = "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics"


def is_valid_coords(lat: Any, lon: Any) -> bool:
    """Validate latitude/longitude numeric bounds."""
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (TypeError, ValueError):
        return False
    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
        return False
    return -90.0 <= lat_f <= 90.0 and -180.0 <= lon_f <= 180.0


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute distance in meters between two WGS84 coordinates."""
    r_earth = 6371000.0
    phi1 = math.radians(float(lat1))
    phi2 = math.radians(float(lat2))
    dphi = math.radians(float(lat2) - float(lat1))
    dlambda = math.radians(float(lon2) - float(lon1))
    a = (
        math.sin(dphi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    return r_earth * c


def _parse_iso_seconds_diff(ts_new: Optional[str], ts_old: Optional[str]) -> Optional[float]:
    if not ts_new or not ts_old:
        return None
    try:
        dt_new = datetime.fromisoformat(str(ts_new).replace("Z", "+00:00"))
        dt_old = datetime.fromisoformat(str(ts_old).replace("Z", "+00:00"))
        if dt_new.tzinfo is None:
            dt_new = dt_new.replace(tzinfo=timezone.utc)
        if dt_old.tzinfo is None:
            dt_old = dt_old.replace(tzinfo=timezone.utc)
        return abs((dt_new - dt_old).total_seconds())
    except Exception:
        return None


def _normalize_point(point: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not point or not isinstance(point, dict):
        return None
    lat = point.get("latitude")
    lon = point.get("longitude")
    if not is_valid_coords(lat, lon):
        return None
    lat_f = float(lat)
    lon_f = float(lon)
    acc = point.get("accuracy")
    if acc is None:
        acc = point.get("accuracy_meters")
    try:
        acc_f = max(0.0, float(acc)) if acc is not None else None
    except (TypeError, ValueError):
        acc_f = None

    return {
        "latitude": lat_f,
        "longitude": lon_f,
        "accuracy": acc_f,
        "timestamp": point.get("timestamp") or point.get("updated_at") or point.get("recorded_at") or point.get("created_at"),
        "provider": point.get("provider") or "gps",
        "city": point.get("city"),
        "country": point.get("country"),
        "address": point.get("address") or point.get("current_address"),
        "is_mock_location": bool(point.get("is_mock_location", False)),
        "is_spoofed": bool(point.get("is_spoofed", False)),
        "is_stale": bool(point.get("is_stale", False)),
        "battery_percentage": point.get("battery_percentage"),
        "label": point.get("label") or point.get("device_name") or point.get("child_name"),
    }


def _find_previous_distinct(
    current: Optional[Dict[str, Any]],
    history: List[Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    if not current or not history:
        return None
    for item in history:
        norm = _normalize_point(item)
        if not norm:
            continue
        same_coords = (
            abs(norm["latitude"] - current["latitude"]) < 1e-6
            and abs(norm["longitude"] - current["longitude"]) < 1e-6
        )
        same_ts = norm.get("timestamp") and current.get("timestamp") and norm["timestamp"] == current["timestamp"]
        if not (same_coords and same_ts):
            return norm
    return None


def build_geojson_feature_collection(
    current: Optional[Dict[str, Any]] = None,
    history: Optional[List[Dict[str, Any]]] = None,
    previous: Optional[Dict[str, Any]] = None,
    geofence: Optional[Dict[str, Any]] = None,
    max_history: int = 50,
) -> Dict[str, Any]:
    """
    Build an RFC 7946 GeoJSON FeatureCollection representing current location,
    optional previous location comparison, historical points/path, and optional geofence.
    """
    features: List[Dict[str, Any]] = []
    norm_current = _normalize_point(current)
    raw_history = history or []
    norm_history: List[Dict[str, Any]] = []
    for h in raw_history[:max_history]:
        nh = _normalize_point(h)
        if nh:
            norm_history.append(nh)

    if norm_current is None and norm_history:
        norm_current = norm_history[0]

    norm_prev = _normalize_point(previous) or _find_previous_distinct(norm_current, norm_history)

    if norm_current:
        features.append({
            "type": "Feature",
            "geometry": {
                "type": "Point",
                "coordinates": [norm_current["longitude"], norm_current["latitude"]],
            },
            "properties": {
                "role": "current",
                "label": norm_current.get("label") or "Current Location",
                "latitude": norm_current["latitude"],
                "longitude": norm_current["longitude"],
                "accuracy": norm_current["accuracy"],
                "timestamp": norm_current["timestamp"],
                "provider": norm_current["provider"],
                "city": norm_current["city"],
                "country": norm_current["country"],
                "address": norm_current["address"],
                "is_mock_location": norm_current["is_mock_location"],
                "is_spoofed": norm_current["is_spoofed"],
                "is_stale": norm_current["is_stale"],
                "battery_percentage": norm_current["battery_percentage"],
            },
        })

    if norm_prev:
        dist_m = round(
            haversine_meters(
                norm_prev["latitude"],
                norm_prev["longitude"],
                norm_current["latitude"],
                norm_current["longitude"],
            ),
            2,
        ) if norm_current else 0.0
        dt_sec = _parse_iso_seconds_diff(
            norm_current.get("timestamp") if norm_current else None,
            norm_prev.get("timestamp"),
        )
        features.append({
            "type": "Feature",
            "geometry": {
                "type": "Point",
                "coordinates": [norm_prev["longitude"], norm_prev["latitude"]],
            },
            "properties": {
                "role": "previous",
                "label": "Previous Location",
                "latitude": norm_prev["latitude"],
                "longitude": norm_prev["longitude"],
                "accuracy": norm_prev["accuracy"],
                "timestamp": norm_prev["timestamp"],
                "address": norm_prev["address"],
                "distance_from_current_meters": dist_m,
                "time_delta_seconds": round(dt_sec, 1) if dt_sec is not None else None,
            },
        })

        if norm_current and (
            abs(norm_prev["latitude"] - norm_current["latitude"]) > 1e-7
            or abs(norm_prev["longitude"] - norm_current["longitude"]) > 1e-7
        ):
            features.append({
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": [
                        [norm_prev["longitude"], norm_prev["latitude"]],
                        [norm_current["longitude"], norm_current["latitude"]],
                    ],
                },
                "properties": {
                    "role": "comparison_vector",
                    "distance_meters": dist_m,
                    "time_delta_seconds": round(dt_sec, 1) if dt_sec is not None else None,
                },
            })

    # History markers + path (oldest -> newest for path direction)
    for idx, pt in enumerate(norm_history):
        features.append({
            "type": "Feature",
            "geometry": {
                "type": "Point",
                "coordinates": [pt["longitude"], pt["latitude"]],
            },
            "properties": {
                "role": "history",
                "history_index": idx,
                "latitude": pt["latitude"],
                "longitude": pt["longitude"],
                "accuracy": pt["accuracy"],
                "timestamp": pt["timestamp"],
                "address": pt["address"],
                "is_spoofed": pt["is_spoofed"],
                "is_mock_location": pt["is_mock_location"],
            },
        })

    if len(norm_history) >= 2:
        ordered = list(reversed(norm_history))
        path_coords = [[p["longitude"], p["latitude"]] for p in ordered]
        features.append({
            "type": "Feature",
            "geometry": {
                "type": "LineString",
                "coordinates": path_coords,
            },
            "properties": {
                "role": "history_path",
                "point_count": len(path_coords),
            },
        })

    if geofence and is_valid_coords(geofence.get("latitude"), geofence.get("longitude")):
        features.append({
            "type": "Feature",
            "geometry": {
                "type": "Point",
                "coordinates": [float(geofence["longitude"]), float(geofence["latitude"])],
            },
            "properties": {
                "role": "geofence",
                "name": geofence.get("name") or "Safe Zone",
                "radius_meters": float(geofence.get("radius_meters") or 120.0),
            },
        })

    return {
        "type": "FeatureCollection",
        "features": features,
    }


def _render_waiting_html(title: str, message: str) -> str:
    safe_title = html_lib.escape(title)
    safe_msg = html_lib.escape(message)
    return f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <style>
    html, body {{
      margin: 0; padding: 0; width: 100%; height: 100%;
      background: #0f172a; color: #e2e8f0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex; align-items: center; justify-content: center;
    }}
    .card {{
      text-align: center; padding: 20px; max-width: 300px;
      background: rgba(30, 41, 59, 0.85); border: 1px solid #334155; border-radius: 14px;
    }}
    .dot {{
      width: 14px; height: 14px; border-radius: 7px; background: #06b6d4;
      margin: 0 auto 12px auto; box-shadow: 0 0 12px #06b6d4;
    }}
    h3 {{ margin: 0 0 6px 0; font-size: 15px; color: #f8fafc; }}
    p {{ margin: 0; font-size: 12px; color: #94a3b8; line-height: 1.45; }}
  </style>
</head>
<body>
  <div class="card">
    <div class="dot"></div>
    <h3>{safe_title}</h3>
    <p>{safe_msg}</p>
  </div>
</body>
</html>"""


def generate_leafmap_html(
    current: Optional[Dict[str, Any]] = None,
    history: Optional[List[Dict[str, Any]]] = None,
    previous: Optional[Dict[str, Any]] = None,
    geofence: Optional[Dict[str, Any]] = None,
    basemap: str = "street",
    zoom: int = 15,
    title: str = "Aepttas Shield Map",
    show_history: bool = True,
    fit_bounds: bool = False,
) -> Tuple[str, Dict[str, Any]]:
    """
    Generate an interactive Leafmap (Folium backend) HTML map and accompanying GeoJSON FeatureCollection.
    Does not use hardcoded coordinates when no live/cached data exists.
    """
    geojson_fc = build_geojson_feature_collection(
        current=current,
        history=history if show_history else None,
        previous=previous,
        geofence=geofence,
    )

    norm_current = _normalize_point(current)
    norm_history = [_normalize_point(h) for h in (history or [])]
    norm_history = [h for h in norm_history if h is not None]

    center_point = norm_current or (norm_history[0] if norm_history else None)
    if center_point is None:
        return (
            _render_waiting_html(title, "Waiting for authentic GPS coordinates from device."),
            geojson_fc,
        )

    lat = center_point["latitude"]
    lon = center_point["longitude"]
    clamped_zoom = max(2, min(19, int(zoom or 15)))
    selected_basemap = (basemap or "street").strip().lower()

    # Initialize Leafmap Folium Map centered on live coordinates
    m = leafmap.Map(
        center=[lat, lon],
        zoom=clamped_zoom,
        draw_control=False,
        measure_control=False,
        fullscreen_control=False,
        search_control=False,
        locate_control=False,
        layers_control=False,
    )

    # Configure base tile layers for Street and Satellite switching
    if selected_basemap == "satellite":
        folium.TileLayer(
            tiles=ESRI_SATELLITE_TILES,
            attr=ESRI_SATELLITE_ATTR,
            name="Satellite",
            overlay=False,
            control=True,
            show=True,
        ).add_to(m)
        folium.TileLayer(
            tiles="OpenStreetMap",
            name="Street",
            overlay=False,
            control=True,
            show=False,
        ).add_to(m)
    else:
        folium.TileLayer(
            tiles="OpenStreetMap",
            name="Street",
            overlay=False,
            control=True,
            show=True,
        ).add_to(m)
        folium.TileLayer(
            tiles=ESRI_SATELLITE_TILES,
            attr=ESRI_SATELLITE_ATTR,
            name="Satellite",
            overlay=False,
            control=True,
            show=False,
        ).add_to(m)

    # Embed GeoJSON layer via Folium GeoJson for standard geospatial overlay
    geojson_layer = folium.GeoJson(
        data=geojson_fc,
        name="Geolocation GeoJSON",
        style_function=lambda feat: {
            "color": "#f59e0b"
            if feat.get("properties", {}).get("role") == "comparison_vector"
            else "#8b5cf6",
            "weight": 3,
            "opacity": 0.75,
            "dashArray": "6, 6"
            if feat.get("properties", {}).get("role") == "comparison_vector"
            else None,
        },
        marker=folium.CircleMarker(
            radius=5,
            color="#8b5cf6",
            fill=True,
            fill_color="#8b5cf6",
            fill_opacity=0.7,
        ),
    )
    geojson_layer.add_to(m)

    # Accuracy circle around current point
    if center_point.get("accuracy") and center_point["accuracy"] > 0:
        folium.Circle(
            location=[lat, lon],
            radius=min(float(center_point["accuracy"]), 5000.0),
            color="#06b6d4",
            weight=1.5,
            fill=True,
            fill_color="#06b6d4",
            fill_opacity=0.14,
            tooltip=f"GPS Accuracy: ±{round(center_point['accuracy'])}m",
        ).add_to(m)

    # Optional Geofence zone circle (Parental Control)
    if geofence and is_valid_coords(geofence.get("latitude"), geofence.get("longitude")):
        gf_lat = float(geofence["latitude"])
        gf_lon = float(geofence["longitude"])
        gf_rad = max(10.0, float(geofence.get("radius_meters") or 120.0))
        gf_name = html_lib.escape(str(geofence.get("name") or "Safe Zone"))
        folium.Circle(
            location=[gf_lat, gf_lon],
            radius=gf_rad,
            color="#10b981",
            weight=2,
            fill=True,
            fill_color="#10b981",
            fill_opacity=0.15,
            tooltip=f"{gf_name} ({int(gf_rad)}m)",
        ).add_to(m)

    bounds_points: List[List[float]] = [[lat, lon]]

    # History trail & markers
    if show_history and norm_history:
        trail_coords = [[h["latitude"], h["longitude"]] for h in reversed(norm_history)]
        if len(trail_coords) >= 2:
            folium.PolyLine(
                locations=trail_coords,
                color="#8b5cf6",
                weight=3,
                opacity=0.75,
                tooltip="Location History Path",
            ).add_to(m)
        for idx, pt in enumerate(norm_history[:25]):
            bounds_points.append([pt["latitude"], pt["longitude"]])
            pt_ts = html_lib.escape(str(pt.get("timestamp") or "Unknown time"))
            pt_acc = f"±{round(pt['accuracy'])}m" if pt.get("accuracy") is not None else "N/A"
            pt_color = "#ef4444" if pt.get("is_spoofed") else "#8b5cf6"
            folium.CircleMarker(
                location=[pt["latitude"], pt["longitude"]],
                radius=5,
                color=pt_color,
                fill=True,
                fill_color=pt_color,
                fill_opacity=0.85,
                popup=folium.Popup(
                    f"<b>History #{idx + 1}</b><br/>Lat: {pt['latitude']:.5f}<br/>Lon: {pt['longitude']:.5f}<br/>Accuracy: {pt_acc}<br/>Time: {pt_ts}",
                    max_width=220,
                ),
            ).add_to(m)

    # Previous location comparison marker
    norm_prev = _normalize_point(previous) or _find_previous_distinct(center_point, norm_history)
    if norm_prev:
        bounds_points.append([norm_prev["latitude"], norm_prev["longitude"]])
        dist_m = round(
            haversine_meters(norm_prev["latitude"], norm_prev["longitude"], lat, lon),
            1,
        )
        folium.PolyLine(
            locations=[[norm_prev["latitude"], norm_prev["longitude"]], [lat, lon]],
            color="#f59e0b",
            weight=2.5,
            dash_array="6, 6",
            opacity=0.9,
            tooltip=f"Moved {dist_m}m from previous fix",
        ).add_to(m)
        prev_ts = html_lib.escape(str(norm_prev.get("timestamp") or "Previous"))
        folium.CircleMarker(
            location=[norm_prev["latitude"], norm_prev["longitude"]],
            radius=7,
            color="#f59e0b",
            fill=True,
            fill_color="#f59e0b",
            fill_opacity=0.9,
            popup=folium.Popup(
                f"<b>Previous Location</b><br/>Lat: {norm_prev['latitude']:.5f}<br/>Lon: {norm_prev['longitude']:.5f}<br/>Time: {prev_ts}<br/>Delta: {dist_m}m",
                max_width=220,
            ),
        ).add_to(m)

    # Current location marker
    label_txt = html_lib.escape(str(center_point.get("label") or title))
    addr_txt = html_lib.escape(str(center_point.get("address") or f"{lat:.5f}, {lon:.5f}"))
    ts_txt = html_lib.escape(str(center_point.get("timestamp") or "Live"))
    acc_txt = f"±{round(center_point['accuracy'])}m" if center_point.get("accuracy") is not None else "N/A"
    stale_badge = "<br/><span style='color:#f59e0b;font-weight:bold;'>STALE / CACHED LOCATION</span>" if center_point.get("is_stale") else ""
    spoof_badge = "<br/><span style='color:#ef4444;font-weight:bold;'>MOCK / SPOOFED GPS</span>" if (center_point.get("is_spoofed") or center_point.get("is_mock_location")) else ""

    marker_color = "red" if (center_point.get("is_spoofed") or center_point.get("is_mock_location")) else ("orange" if center_point.get("is_stale") else "blue")
    folium.Marker(
        location=[lat, lon],
        tooltip=f"{label_txt} ({lat:.4f}, {lon:.4f})",
        popup=folium.Popup(
            f"<b>{label_txt}</b><br/>{addr_txt}<br/>Lat: {lat:.6f}<br/>Lon: {lon:.6f}<br/>Accuracy: {acc_txt}<br/>Updated: {ts_txt}{stale_badge}{spoof_badge}",
            max_width=240,
        ),
        icon=folium.Icon(color=marker_color, icon="info-sign"),
    ).add_to(m)

    folium.LayerControl(position="topright", collapsed=True).add_to(m)

    if fit_bounds and len(bounds_points) >= 2:
        try:
            m.fit_bounds(bounds_points, padding=(24, 24))
        except Exception:
            pass

    rendered_html = m.to_html()

    # Inject responsive mobile styling and JS bridge for zoom/recenter controls from React Native WebView
    map_var = m.get_name()
    bridge_script = f"""
<style>
  html, body {{ margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #0b1120; }}
  .folium-map {{ width: 100% !important; height: 100% !important; }}
</style>
<script>
  window.aepttasMap = {{
    getMap: function() {{ return window['{map_var}']; }},
    zoomIn: function() {{ var mp = this.getMap(); if (mp) mp.zoomIn(); }},
    zoomOut: function() {{ var mp = this.getMap(); if (mp) mp.zoomOut(); }},
    recenter: function(lat, lon, z) {{
      var mp = this.getMap();
      if (mp) mp.setView([lat !== undefined ? lat : {lat}, lon !== undefined ? lon : {lon}], z !== undefined ? z : {clamped_zoom});
    }}
  }};
</script>
"""
    if "</body>" in rendered_html:
        rendered_html = rendered_html.replace("</body>", bridge_script + "\n</body>")
    else:
        rendered_html = rendered_html + bridge_script

    return rendered_html, geojson_fc
