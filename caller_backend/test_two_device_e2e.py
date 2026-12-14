"""
Standalone 2-Device End-to-End Integration Test for Parental Control (`caller_backend/routers/parental.py`).

Tests the complete Parent (Device A) <-> Child (Device B) pipeline via FastAPI TestClient:
  1) Pairing code generation & child linking
  2) Child app usage sync (50m total) verified identically on Device A & Device B
  3) Parent daily screen time limit update (120 -> 180) verified on Device B dashboard & policy
  4) Parent app blocking (com.flipkart.android) verified inside Device B policy blocked_packages
  5) Parent active unlink code retrieval + Child unlink submission -> unlinked == True
"""

import os
import sys
import types
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import declarative_base

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_BACKEND = os.path.join(_ROOT, "caller_backend")
if _BACKEND not in sys.path:
    sys.path.insert(0, _BACKEND)

_HAS_LIVE_DRIVER = True
try:
    import psycopg2  # noqa: F401
    from database import get_db  # noqa: E402
except ModuleNotFoundError:
    _HAS_LIVE_DRIVER = False
    stub_db = types.ModuleType("database")
    stub_db.Base = declarative_base()
    stub_db.engine = None
    stub_db.SessionLocal = None
    stub_db.is_db_online = lambda: False

    def get_db():  # type: ignore
        yield None

    stub_db.get_db = get_db
    sys.modules["database"] = stub_db

try:
    import folium  # noqa: F401
except ModuleNotFoundError:
    stub_folium = types.ModuleType("folium")
    sys.modules["folium"] = stub_folium

try:
    import leafmap.foliumap  # noqa: F401
except ModuleNotFoundError:
    stub_leafmap = types.ModuleType("leafmap")
    stub_leafmap_foliumap = types.ModuleType("leafmap.foliumap")
    stub_leafmap.foliumap = stub_leafmap_foliumap
    sys.modules["leafmap"] = stub_leafmap
    sys.modules["leafmap.foliumap"] = stub_leafmap_foliumap

from fastapi.testclient import TestClient  # noqa: E402
from main import app  # noqa: E402
import routers.parental as parental_router  # noqa: E402


class _MockResult:
    def __init__(self, rows: Optional[List[tuple]] = None, rowcount: int = 0):
        self._rows = rows or []
        self.rowcount = rowcount

    def fetchone(self) -> Optional[tuple]:
        return self._rows[0] if self._rows else None

    def fetchall(self) -> List[tuple]:
        return list(self._rows)

    def scalar(self) -> Any:
        row = self.fetchone()
        return row[0] if row else None


class MockPgStore:
    def __init__(self) -> None:
        self.pairing: List[Dict[str, Any]] = []
        self.screentime: Dict[tuple, Dict[str, Any]] = {}
        self.apps: Dict[tuple, Dict[str, Any]] = {}
        self.unlink_codes: Dict[int, Dict[str, Any]] = {}
        self.filter_rules: Dict[tuple, bool] = {}
        self._next_pairing_id = 100
        self._next_st_id = 1


class MockPgSession:
    """In-memory relational DB session faithful to apt.* PostgreSQL queries used in parental.py."""

    def __init__(self, store: MockPgStore) -> None:
        self.store = store

    def commit(self) -> None:
        pass

    def rollback(self) -> None:
        pass

    def close(self) -> None:
        pass

    def execute(self, clause: Any, params: Optional[Dict[str, Any]] = None) -> _MockResult:
        sql = " ".join(str(clause).split())
        p = params or {}
        upper = sql.upper()
        today = date.today()
        now_utc = datetime.now(timezone.utc)

        if upper.startswith("ALTER TABLE") or upper.startswith("CREATE TABLE") or upper.startswith("CREATE UNIQUE INDEX"):
            return _MockResult()

        # --- apt.apt_device_pairing_b ---
        if "FROM APT.APT_DEVICE_PAIRING_B" in upper:
            if "WHERE LINKING_CODE = :CODE" in upper:
                code = p.get("code")
                digits = p.get("digits")
                matches = [
                    r for r in self.store.pairing
                    if r["linking_code"] == code or r["linking_code"].replace("-", "") == digits
                ]
                if matches:
                    latest = matches[-1]
                    return _MockResult([(latest["parent_id"], latest.get("child_id"))])
                return _MockResult([])

        if "INSERT INTO APT.APT_DEVICE_PAIRING_B" in upper:
            code = p.get("code")
            existing = next((r for r in self.store.pairing if r["linking_code"] == code), None)
            if existing:
                existing["parent_id"] = p.get("pid", existing["parent_id"])
                if "cid" in p:
                    existing["child_id"] = p["cid"]
                if "dev_name" in p:
                    existing["device_name"] = p["dev_name"]
                existing["status"] = "COMPLETED" if "COMPLETED" in upper else "PENDING"
                existing["is_active"] = True
                existing["child_consent_given"] = "COMPLETED" in upper
            else:
                self.store._next_pairing_id += 1
                self.store.pairing.append({
                    "pairing_id": self.store._next_pairing_id,
                    "parent_id": p.get("pid"),
                    "child_id": p.get("cid"),
                    "linking_code": code,
                    "device_name": p.get("dev_name"),
                    "status": "COMPLETED" if "COMPLETED" in upper else "PENDING",
                    "pairing_status": "PENDING",
                    "child_consent_given": "COMPLETED" in upper,
                    "is_active": True,
                })
            return _MockResult(rowcount=1)

        if "UPDATE APT.APT_DEVICE_PAIRING_B" in upper:
            cid = p.get("cid")
            count = 0
            for r in self.store.pairing:
                if r.get("child_id") == cid:
                    r["pairing_status"] = "UNLINKED"
                    r["status"] = "UNLINKED"
                    r["is_active"] = False
                    r["child_consent_given"] = False
                    count += 1
            return _MockResult(rowcount=count)

        # --- apt.apt_screen_time_b ---
        if "SELECT SCREEN_TIME_ID FROM APT.APT_SCREEN_TIME_B" in upper:
            cid = p.get("cid")
            rows = [(v["screen_time_id"],) for (c, _), v in self.store.screentime.items() if c == cid]
            return _MockResult(rows[:1])

        if "FROM APT.APT_SCREEN_TIME_B" in upper and upper.startswith("SELECT"):
            cid = p.get("cid")
            candidates = [v for (c, _), v in self.store.screentime.items() if c == cid]
            candidates.sort(key=lambda r: (r["record_date"] == today, r["screen_time_id"]), reverse=True)
            if candidates:
                r = candidates[0]
                return _MockResult([(r["daily_limit_minutes"], r["minutes_used_today"], r["is_locked_remotely"])])
            return _MockResult([])

        if "UPDATE APT.APT_SCREEN_TIME_B" in upper:
            cid = p.get("cid")
            row = self.store.screentime.get((cid, today))
            if not row:
                return _MockResult(rowcount=0)
            if "lim" in p:
                row["daily_limit_minutes"] = int(p["lim"])
            if "used" in p:
                row["minutes_used"] = int(p["used"])
                row["minutes_used_today"] = int(p["used"])
            if "locked" in p:
                row["is_locked_remotely"] = bool(p["locked"])
            return _MockResult(rowcount=1)

        if "INSERT INTO APT.APT_SCREEN_TIME_B" in upper:
            cid = p.get("cid")
            existing = self.store.screentime.get((cid, today))
            lim = int(p.get("lim", 120))
            used = int(p.get("used", 0))
            locked = bool(p.get("locked", False))
            if existing and "ON CONFLICT" in upper:
                if "lim" in p:
                    existing["daily_limit_minutes"] = lim
                if "used" in p:
                    existing["minutes_used"] = used
                    existing["minutes_used_today"] = used
            elif not existing:
                self.store._next_st_id += 1
                self.store.screentime[(cid, today)] = {
                    "screen_time_id": self.store._next_st_id,
                    "child_id": cid,
                    "record_date": today,
                    "daily_limit_minutes": lim,
                    "minutes_used": used,
                    "minutes_used_today": used,
                    "is_locked_remotely": locked,
                }
            return _MockResult(rowcount=1)

        if "DELETE FROM APT.APT_SCREEN_TIME_B" in upper:
            cid = p.get("cid")
            keys = [k for k in self.store.screentime if k[0] == cid]
            for k in keys:
                del self.store.screentime[k]
            return _MockResult(rowcount=len(keys))

        # --- apt.apt_child_apps_b ---
        if "FROM APT.APT_CHILD_APPS_B" in upper and upper.startswith("SELECT"):
            cid = p.get("cid")
            matching = [v for (c, _), v in self.store.apps.items() if c == cid]
            if "SELECT PACKAGE_NAME, IS_BLOCKED FROM" in upper:
                return _MockResult([(r["package_name"], r["is_blocked"]) for r in matching])
            if "COALESCE(IS_HIDDEN, FALSE)" in upper and "COALESCE(DAILY_LIMIT_MINUTES" in upper:
                if "ORDER BY APP_NAME ASC" in upper:
                    matching.sort(key=lambda r: r["app_name"])
                    return _MockResult([
                        (
                            r["package_name"], r["app_name"], r["category"], r["is_blocked"],
                            r["minutes_used_today"], r["daily_limit_minutes"], r["is_hidden"], r["approval_status"]
                        )
                        for r in matching
                    ])
                return _MockResult([
                    (
                        r["package_name"], r["is_blocked"], r["is_hidden"],
                        r["approval_status"], r["daily_limit_minutes"]
                    )
                    for r in matching
                ])
            if "SELECT IS_BLOCKED FROM APT.APT_CHILD_APPS_B" in upper:
                pkg = p.get("pkg")
                row = self.store.apps.get((cid, pkg))
                return _MockResult([(row["is_blocked"],)]) if row else _MockResult([])
            matching.sort(key=lambda r: (-int(r["minutes_used_today"]), r["app_name"]))
            return _MockResult([
                (r["package_name"], r["app_name"], r["category"], r["is_blocked"], r["minutes_used_today"])
                for r in matching
            ])

        if "UPDATE APT.APT_CHILD_APPS_B" in upper:
            cid = p.get("cid")
            pkg = p.get("pkg")
            if pkg is None and "SET MINUTES_USED_TODAY = 0" in upper:
                cnt = 0
                for (c, _), r in self.store.apps.items():
                    if c == cid:
                        r["minutes_used_today"] = 0
                        cnt += 1
                return _MockResult(rowcount=cnt)
            row = self.store.apps.get((cid, pkg))
            if not row:
                return _MockResult(rowcount=0)
            if "b" in p:
                row["is_blocked"] = bool(p["b"])
            if "mins" in p:
                row["minutes_used_today"] = int(p["mins"])
            if "name" in p:
                row["app_name"] = p["name"]
            if "cat" in p:
                row["category"] = p["cat"]
            return _MockResult(rowcount=1)

        if "INSERT INTO APT.APT_CHILD_APPS_B" in upper:
            cid = p.get("cid")
            pkg = p.get("pkg")
            self.store.apps[(cid, pkg)] = {
                "child_id": cid,
                "package_name": pkg,
                "app_name": p.get("name", pkg),
                "category": p.get("cat", "Other"),
                "is_blocked": bool(p.get("blocked", p.get("b", False))),
                "minutes_used_today": int(p.get("mins", 0)),
                "daily_limit_minutes": int(p.get("lim", 0)),
                "is_hidden": bool(p.get("hid", False)),
                "approval_status": p.get("st", "APPROVED"),
            }
            return _MockResult(rowcount=1)

        # --- apt.apt_filter_rules_b ---
        if "FROM APT.APT_FILTER_RULES_B" in upper:
            return _MockResult([])

        # --- apt.apt_unlink_codes_b ---
        if "INSERT INTO APT.APT_UNLINK_CODES_B" in upper:
            cid = p.get("cid")
            self.store.unlink_codes[cid] = {
                "child_id": cid,
                "code": str(p.get("code")),
                "expires_at": now_utc + timedelta(minutes=10),
            }
            return _MockResult(rowcount=1)

        if "FROM APT.APT_UNLINK_CODES_B" in upper:
            cid = p.get("cid")
            entry = self.store.unlink_codes.get(cid)
            if not entry or entry["expires_at"] <= now_utc:
                return _MockResult([])
            if "AND CODE = :CODE" in upper:
                if entry["code"] == str(p.get("code")):
                    return _MockResult([(entry["code"],)])
                return _MockResult([])
            rem = max(0, int((entry["expires_at"] - now_utc).total_seconds()))
            return _MockResult([(entry["code"], rem)])

        if "DELETE FROM APT.APT_UNLINK_CODES_B" in upper:
            cid = p.get("cid")
            existed = 1 if self.store.unlink_codes.pop(cid, None) else 0
            return _MockResult(rowcount=existed)

        return _MockResult()


def try_live_postgres() -> bool:
    if not _HAS_LIVE_DRIVER:
        return False
    try:
        from database import engine
        from sqlalchemy import text
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


def main() -> int:
    parental_router.children_db.clear()
    parental_router._parental_schema_ensured = False

    using_live_db = try_live_postgres()
    if not using_live_db:
        store = MockPgStore()
        app.dependency_overrides[get_db] = lambda: MockPgSession(store)
        print("[DB MODE] Mocked In-Memory Relational Session (PostgreSQL/psycopg2 unavailable in this terminal)")
    else:
        print("[DB MODE] Live PostgreSQL Database")

    client = TestClient(app)

    # Step 1: Device A (Parent) generates pairing code; Device B (Child) links
    gen_res = client.post("/api/pairing/generate-parent-code", json={"parent_id": 1001})
    assert gen_res.status_code == 200, f"generate-parent-code failed: {gen_res.text}"
    pairing_code = gen_res.json()["linking_code"]
    print(f"[STEP 1] Device A generated pairing_code={pairing_code}")

    link_res = client.post("/api/pairing/link", json={
        "linking_code": pairing_code,
        "child_name": "E2E Child",
        "parent_email": "parent.e2e@gmail.com",
        "device_model": "POCO Test",
        "os_type": "Android 14",
        "age": 11,
        "battery_percentage": 88,
    })
    assert link_res.status_code == 200, f"pairing/link failed: {link_res.text}"
    child_id = str(link_res.json()["child_id"])
    print(f"[STEP 1] Device B linked -> child_id={child_id} PASS")

    # Step 2: Device B syncs 3 apps (25m + 15m + 10m = 50m total)
    sync_res = client.post("/api/apps/sync", json={
        "child_id": child_id,
        "installed_apps": [
            {"package_name": "com.flipkart.android", "app_name": "Flipkart", "category": "Shopping", "usage_minutes": 25},
            {"package_name": "com.instagram.android", "app_name": "Instagram", "category": "Social", "usage_minutes": 15},
            {"package_name": "com.android.chrome", "app_name": "Chrome", "category": "Productivity", "usage_minutes": 10},
        ],
    })
    assert sync_res.status_code == 200, f"apps/sync failed: {sync_res.text}"

    # Verify 1 (Screen Time & Usage on Device A & Device B)
    dash_a = client.get(f"/api/screentime/{child_id}/dashboard")
    apps_a = client.get(f"/api/apps/{child_id}")
    assert dash_a.status_code == 200 and apps_a.status_code == 200
    dash_a_json = dash_a.json()
    apps_a_json = apps_a.json()
    assert dash_a_json["current_usage_minutes"] == 50, f"Expected 50m, got {dash_a_json}"
    synced_sum = sum(int(a["usage_minutes"]) for a in apps_a_json)
    assert synced_sum == 50, f"Expected app sum 50m, got {synced_sum}"
    print(f"[VERIFY 1] Screen Time & Usage PASS -> current_usage_minutes={dash_a_json['current_usage_minutes']}, apps_sum={synced_sum}")

    # Verify 2 (Daily Limit Update: 120 -> 180)
    lim_res = client.post(f"/api/screentime/{child_id}/daily-limit", json={"daily_limit_minutes": 180})
    assert lim_res.status_code == 200, f"daily-limit failed: {lim_res.text}"
    dash_b = client.get(f"/api/screentime/{child_id}/dashboard").json()
    policy_b = client.get(f"/api/apps/{child_id}/policy").json()
    assert dash_b["daily_limit_minutes"] == 180, f"Expected dashboard limit 180, got {dash_b}"
    assert dash_b["remaining_minutes"] == 130, f"Expected remaining_minutes 130, got {dash_b}"
    assert policy_b["daily_limit_minutes"] == 180, f"Expected policy limit 180, got {policy_b}"
    print(f"[VERIFY 2] Daily Limit Update PASS -> dashboard={dash_b['daily_limit_minutes']}, policy={policy_b['daily_limit_minutes']}, remaining={dash_b['remaining_minutes']}")

    # Verify 3 (App Blocking: com.flipkart.android)
    blk_res = client.post(f"/api/apps/{child_id}/toggle/com.flipkart.android", json={"is_blocked": True})
    assert blk_res.status_code == 200, f"toggle block failed: {blk_res.text}"
    policy_after_blk = client.get(f"/api/apps/{child_id}/policy").json()
    assert "com.flipkart.android" in policy_after_blk["blocked_packages"], f"Missing blocked package: {policy_after_blk}"
    print(f"[VERIFY 3] App Blocking PASS -> blocked_packages={policy_after_blk['blocked_packages']}")

    # Verify 4 (Unlink Code flow)
    code_res = client.get(f"/api/child/{child_id}/active-unlink-code")
    assert code_res.status_code == 200, f"active-unlink-code failed: {code_res.text}"
    unlink_code = code_res.json()["unlink_code"]
    assert len(unlink_code) == 6 and unlink_code.isdigit(), f"Unexpected unlink code: {unlink_code}"

    unlink_res = client.post(f"/api/child/{child_id}/unlink", json={"unlink_code": unlink_code})
    assert unlink_res.status_code == 200, f"unlink failed: {unlink_res.text}"
    unlink_json = unlink_res.json()
    assert unlink_json.get("unlinked") is True, f"Expected unlinked=True, got {unlink_json}"
    print(f"[VERIFY 4] Unlink Code PASS -> unlink_code={unlink_code}, response={unlink_json}")

    print("ALL 4 TWO-DEVICE E2E VERIFICATIONS PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
