import sys
import os
from datetime import datetime, timedelta, timezone
import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

import database
database.is_db_online = lambda: False

from main import app
from routers import geolocation as geo_router
from routers import parental as parental_router
from services.auth_helper import create_access_token, deterministic_user_id


@pytest.fixture(autouse=True)
def reset_state():
    geo_router.cached_locations.clear()
    parental_router.children_db.clear()
    parental_router.location_db.clear()
    parental_router.location_history_db.clear()
    parental_router.geofences_db.clear()
    yield


client = TestClient(app)


def _login_parent(email: str) -> dict:
    uid = deterministic_user_id(email)
    tok = create_access_token(uid, email, role="PARENT")
    return {
        "user_id": uid,
        "email": email,
        "headers": {
            "Authorization": f"Bearer {tok}",
            "X-Parent-Id": str(uid),
            "X-Parent-Email": email,
        },
    }


def test_geolocation_no_hardcoded_coords_when_empty():
    parent = _login_parent("geo.empty@gmail.com")
    geojson_res = client.get("/api/v1/geolocation/geojson", headers=parent["headers"])
    assert geojson_res.status_code == 200
    data = geojson_res.json()
    assert data["status"] == "no_data"
    assert data["geojson"]["type"] == "FeatureCollection"
    assert data["geojson"]["features"] == []

    map_res = client.get("/api/v1/geolocation/map?basemap=street", headers=parent["headers"])
    assert map_res.status_code == 200
    assert map_res.json()["status"] == "no_data"
    assert "Waiting for authentic GPS coordinates" in map_res.json()["html"]


def test_geolocation_gps_accuracy_history_geojson_and_leafmap_rendering():
    parent = _login_parent("geo.parent@gmail.com")
    t1 = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    t2 = datetime.now(timezone.utc).isoformat()

    p1 = client.post(
        "/api/v1/geolocation/current",
        headers=parent["headers"],
        json={
            "latitude": 19.0760,
            "longitude": 72.8777,
            "accuracy": 18.5,
            "provider": "gps",
            "timestamp": t1,
            "city": "Mumbai",
            "country": "India",
        },
    )
    assert p1.status_code == 200

    p2 = client.post(
        "/api/v1/geolocation/current",
        headers=parent["headers"],
        json={
            "latitude": 19.0820,
            "longitude": 72.8810,
            "accuracy": 9.2,
            "provider": "gps",
            "timestamp": t2,
            "city": "Mumbai",
            "country": "India",
        },
    )
    assert p2.status_code == 200

    gj_res = client.get("/api/v1/geolocation/geojson", headers=parent["headers"])
    assert gj_res.status_code == 200
    gj_body = gj_res.json()
    assert gj_body["status"] == "success"
    features = gj_body["geojson"]["features"]
    roles = {f["properties"]["role"] for f in features}
    assert {"current", "previous", "comparison_vector", "history", "history_path"}.issubset(roles)

    current_feat = next(f for f in features if f["properties"]["role"] == "current")
    assert current_feat["geometry"]["coordinates"] == [72.8810, 19.0820]
    assert current_feat["properties"]["accuracy"] == 9.2
    assert gj_body["comparison"]["distance_meters"] > 500

    for basemap in ("street", "satellite"):
        map_res = client.get(f"/api/v1/geolocation/map?basemap={basemap}&zoom=16", headers=parent["headers"])
        assert map_res.status_code == 200
        mdata = map_res.json()
        assert mdata["status"] == "success"
        assert mdata["basemap"] == basemap
        assert "leaflet" in mdata["html"].lower()
        assert "19.082" in mdata["html"]
        assert "aepttasMap" in mdata["html"]


def test_parental_unauthorized_and_forbidden_access_rejected():
    parent_a = _login_parent("parent.a@gmail.com")
    parent_b = _login_parent("parent.b@gmail.com")

    child_res = client.post(
        "/api/child",
        headers=parent_a["headers"],
        json={
            "name": "Kid Alpha",
            "age": 10,
            "parent_id": parent_a["user_id"],
            "parent_email": parent_a["email"],
        },
    )
    assert child_res.status_code == 200
    child_id = child_res.json()["child_id"]

    client.post(
        "/api/location/telemetry",
        headers=parent_a["headers"],
        json={"child_id": child_id, "latitude": 37.7749, "longitude": -122.4194, "battery_percentage": 88},
    )

    # Unauthenticated request -> 401
    for path in (
        f"/api/location/{child_id}/live",
        f"/api/location/{child_id}/history",
        f"/api/location/{child_id}/geojson",
        f"/api/location/{child_id}/map",
    ):
        r = client.get(path)
        assert r.status_code == 401

    # Forged token -> 401
    r_bad = client.get(
        f"/api/location/{child_id}/live",
        headers={"Authorization": "Bearer forged-token"},
    )
    assert r_bad.status_code == 401

    # Different authenticated parent -> 403
    for path in (
        f"/api/location/{child_id}/live",
        f"/api/location/{child_id}/history",
        f"/api/location/{child_id}/geojson",
        f"/api/location/{child_id}/map",
    ):
        r_forbid = client.get(path, headers=parent_b["headers"])
        assert r_forbid.status_code == 403


def test_parental_authorized_multiple_children_and_stale_location():
    parent = _login_parent("family.parent@gmail.com")

    c1 = client.post(
        "/api/child",
        headers=parent["headers"],
        json={"name": "Child One", "age": 9, "parent_id": parent["user_id"], "parent_email": parent["email"]},
    ).json()["child_id"]
    c2 = client.post(
        "/api/child",
        headers=parent["headers"],
        json={"name": "Child Two", "age": 13, "parent_id": parent["user_id"], "parent_email": parent["email"]},
    ).json()["child_id"]

    client.post(
        "/api/location/telemetry",
        headers=parent["headers"],
        json={"child_id": c1, "latitude": 28.6139, "longitude": 77.2090, "accuracy": 7.0, "battery_percentage": 82},
    )
    client.post(
        "/api/location/telemetry",
        headers=parent["headers"],
        json={"child_id": c2, "latitude": 51.5074, "longitude": -0.1278, "accuracy": 14.0, "battery_percentage": 64},
    )

    live1 = client.get(f"/api/location/{c1}/live", headers=parent["headers"])
    live2 = client.get(f"/api/location/{c2}/live", headers=parent["headers"])
    assert live1.status_code == 200
    assert live2.status_code == 200
    assert live1.json()["latitude"] == pytest.approx(28.6139)
    assert live2.json()["latitude"] == pytest.approx(51.5074)
    assert live1.json()["accuracy"] == pytest.approx(7.0)
    assert live1.json()["is_stale"] is False

    # Child 1 Leafmap & GeoJSON
    map1 = client.get(f"/api/location/{c1}/map?basemap=satellite&geofence_radius=200", headers=parent["headers"])
    assert map1.status_code == 200
    assert map1.json()["child_id"] == c1
    assert "28.6139" in map1.json()["html"]
    assert "Child One" in map1.json()["html"]

    # Child 2 history
    hist2 = client.get(f"/api/location/{c2}/history", headers=parent["headers"])
    assert hist2.status_code == 200
    assert hist2.json()["total"] == 1
    assert hist2.json()["history"][0]["latitude"] == pytest.approx(51.5074)

    # Simulate stale location (>300s old) and verify actual timestamp is preserved
    stale_ts = (datetime.now(timezone.utc) - timedelta(minutes=20)).isoformat()
    parental_router.location_db[c1]["updated_at"] = stale_ts
    stale_res = client.get(f"/api/location/{c1}/live", headers=parent["headers"])
    assert stale_res.status_code == 200
    assert stale_res.json()["is_stale"] is True
    assert stale_res.json()["updated_at"] == stale_ts
