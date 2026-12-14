import os
import sys
import types
import unittest

os.environ["DB_HOST"] = "127.0.0.1"
os.environ["DATABASE_URL"] = "postgresql+psycopg2://test:test@127.0.0.1:5432/test?connect_timeout=1"

BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

if "folium" not in sys.modules:
    try:
        import folium  # noqa: F401
    except ImportError:
        sys.modules["folium"] = types.ModuleType("folium")

if "leafmap" not in sys.modules:
    try:
        import leafmap.foliumap  # noqa: F401
    except ImportError:
        leafmap_mod = types.ModuleType("leafmap")
        leafmap_foliumap = types.ModuleType("leafmap.foliumap")
        leafmap_mod.foliumap = leafmap_foliumap
        sys.modules["leafmap"] = leafmap_mod
        sys.modules["leafmap.foliumap"] = leafmap_foliumap

from fastapi import HTTPException
import database

database.is_db_online = lambda: False

from schemas import LoginRequest, RegisterRequest
from routers import settings as settings_router
from routers import calls as calls_router
from routers import parental as parental_router
from services.auth_helper import (
    create_access_token,
    require_authenticated_parent,
    require_authenticated_user,
)
from main import app


class _FakeResult:
    def __init__(self, row=None):
        self._row = row

    def first(self):
        return self._row


class _FakeUsersSession:
    def __init__(self, store):
        self.store = store

    def execute(self, stmt, params=None):
        sql = str(stmt)
        params = params or {}
        if "SELECT user_id, username, email, password_hash" in sql:
            rec = self.store.get(params["email"])
            if rec:
                return _FakeResult((rec["user_id"], rec["username"], rec["email"], rec["password_hash"]))
            return _FakeResult(None)
        if "SELECT user_id FROM apt.apt_users_b" in sql:
            rec = self.store.get(params["email"])
            return _FakeResult((rec["user_id"],) if rec else None)
        if "SELECT 1 FROM apt.apt_users_b" in sql:
            uname = params["uname"]
            exists = any(r["username"].lower() == uname for r in self.store.values())
            return _FakeResult((1,) if exists else None)
        if "INSERT INTO apt.apt_users_b" in sql:
            uid = len(self.store) + 101
            self.store[params["email"]] = {
                "user_id": uid,
                "username": params["username"],
                "email": params["email"],
                "password_hash": params["password_hash"],
            }
            return _FakeResult((uid,))
        return _FakeResult(None)

    def commit(self):
        pass

    def rollback(self):
        pass


class AuthEnforcementTests(unittest.TestCase):
    def setUp(self):
        self.user_store = {}
        self.orig_is_db_online = settings_router.is_db_online
        database.is_db_online = lambda: False
        calls_router.is_db_online = lambda: False
        parental_router.is_db_online = lambda: False
        settings_router.is_db_online = lambda: True
        self.db = _FakeUsersSession(self.user_store)

    def tearDown(self):
        settings_router.is_db_online = self.orig_is_db_online

    def test_register_and_login_requires_original_gmail_and_password(self):
        with self.assertRaises(HTTPException) as ctx:
            settings_router.register(
                RegisterRequest(name="Test", email="user@yahoo.com", password="Secret123"),
                db=self.db,
            )
        self.assertEqual(ctx.exception.status_code, 400)

        reg = settings_router.register(
            RegisterRequest(name="Parent Real", email="realparent@gmail.com", password="MyPassword123"),
            db=self.db,
        )
        self.assertEqual(reg["status"], "success")
        user_id = reg["user_id"]

        with self.assertRaises(HTTPException) as dup:
            settings_router.register(
                RegisterRequest(name="Parent Real", email="realparent@gmail.com", password="MyPassword123"),
                db=self.db,
            )
        self.assertEqual(dup.exception.status_code, 400)

        with self.assertRaises(HTTPException) as wrong:
            settings_router.login(
                LoginRequest(email="realparent@gmail.com", password="WrongPassword"),
                db=self.db,
            )
        self.assertEqual(wrong.exception.status_code, 401)

        with self.assertRaises(HTTPException) as unknown:
            settings_router.login(
                LoginRequest(email="nobody@gmail.com", password="MyPassword123"),
                db=self.db,
            )
        self.assertEqual(unknown.exception.status_code, 401)

        ok = settings_router.login(
            LoginRequest(email="realparent@gmail.com", password="MyPassword123"),
            db=self.db,
        )
        self.assertEqual(ok["user_id"], user_id)
        self.assertTrue(ok["access_token"].startswith("aepttas_tok."))

    def test_bearer_authentication_enforced_and_mock_google_token_rejected(self):
        for bad_hdr in (None, "Bearer forged", "Bearer google_oauth_1234_999999"):
            for dep in (require_authenticated_user, require_authenticated_parent):
                with self.assertRaises(HTTPException) as ctx:
                    dep(authorization=bad_hdr)
                self.assertEqual(ctx.exception.status_code, 401)

        tok = create_access_token(101, "realparent@gmail.com", role="PARENT")
        self.assertEqual(require_authenticated_parent(authorization=f"Bearer {tok}")["email"], "realparent@gmail.com")

        ctok = create_access_token(505, "child_505@aepttas.local", role="CHILD")
        self.assertEqual(require_authenticated_user(authorization=f"Bearer {ctok}")["role"], "CHILD")
        with self.assertRaises(HTTPException) as ctx_forbid:
            require_authenticated_parent(authorization=f"Bearer {ctok}")
        self.assertEqual(ctx_forbid.exception.status_code, 403)

    def test_all_protected_api_routes_wire_bearer_dependency(self):
        public_paths = {
            "/api/login",
            "/api/auth/login",
            "/api/register",
            "/api/auth/register",
            "/api/health",
            "/api/pairing/link",
            "/api/pairing/link-device",
            "/api/parental/pairing/link",
            "/api/parental/pairing/link-device",
        }
        for route in app.routes:
            path = getattr(route, "path", "")
            if path.startswith("/api/") and path not in public_paths:
                dependant = getattr(route, "dependant", None)
                deps = [d.call for d in dependant.dependencies] if dependant else []
                self.assertTrue(
                    any(fn in (require_authenticated_user, require_authenticated_parent) for fn in deps),
                    f"Missing Bearer auth dependency on {path}",
                )


if __name__ == "__main__":
    unittest.main()
