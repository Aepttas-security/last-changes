# caller_backend/services/auth_helper.py
"""
Parent authentication and parent-child authorization helpers for Aepttas Shield.
"""

import base64
import hashlib
import hmac
import json
import logging
import os
import time
from typing import Any, Dict, List, Optional

import bcrypt
from database import is_db_online
from fastapi import Header, HTTPException, status
from sqlalchemy import text
from sqlalchemy.orm import Session

logger = logging.getLogger("unified_backend.auth_helper")

_AUTH_SECRET = os.getenv("AEPTTAS_AUTH_SECRET", "aepttas-shield-unified-hmac-secret-2026")

# In-memory registry of tokens issued in this process
active_sessions: Dict[str, Dict[str, Any]] = {}


def hash_password(password: str) -> str:
    """Hash a plaintext password with bcrypt (respecting bcrypt's 72-byte limit)."""
    pwd_bytes = (password or "").encode("utf-8")[:72]
    return bcrypt.hashpw(pwd_bytes, bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, hashed: str) -> bool:
    """Verify a plaintext password against a stored bcrypt hash."""
    if not password or not hashed:
        return False
    try:
        pwd_bytes = password.encode("utf-8")[:72]
        return bcrypt.checkpw(pwd_bytes, hashed.encode("utf-8"))
    except Exception:
        return False


def deterministic_user_id(email: str) -> int:
    """Compute a stable numeric user_id for a given email across restarts."""
    clean = (email or "parent@gmail.com").strip().lower()
    digest = hashlib.sha256(clean.encode("utf-8")).hexdigest()
    return int(digest[:8], 16) % 900000 + 1000


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    pad = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + pad)


def create_access_token(user_id: int, email: str, role: str = "PARENT") -> str:
    """Create an HMAC-SHA256 signed session token bound to user_id and email."""
    payload = {
        "uid": int(user_id),
        "email": (email or "").strip().lower(),
        "role": role,
        "iat": int(time.time()),
    }
    payload_bytes = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    payload_b64 = _b64url_encode(payload_bytes)
    sig = hmac.new(_AUTH_SECRET.encode("utf-8"), payload_b64.encode("ascii"), hashlib.sha256).hexdigest()
    token = f"aepttas_tok.{payload_b64}.{sig}"
    active_sessions[token] = {
        "user_id": int(user_id),
        "email": payload["email"],
        "role": role,
    }
    return token


def decode_access_token(token: str) -> Optional[Dict[str, Any]]:
    """Verify and decode a signed session token or active session token."""
    if not token:
        return None

    if token in active_sessions:
        return active_sessions[token]

    parts = token.split(".")
    if len(parts) == 3 and parts[0] == "aepttas_tok":
        _, payload_b64, sig = parts
        expected_sig = hmac.new(
            _AUTH_SECRET.encode("utf-8"),
            payload_b64.encode("ascii"),
            hashlib.sha256,
        ).hexdigest()
        if hmac.compare_digest(sig, expected_sig):
            try:
                data = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
                return {
                    "user_id": int(data["uid"]),
                    "email": str(data.get("email", "")).strip().lower(),
                    "role": str(data.get("role", "PARENT")),
                }
            except Exception:
                return None
    return None


def _verify_bearer_token(authorization: Optional[str]) -> Dict[str, Any]:
    """Extract and cryptographically verify a Bearer aepttas_tok.* session token."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Missing Bearer token.",
        )

    token = authorization[len("Bearer "):].strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Empty Bearer token.",
        )

    session = decode_access_token(token)
    if session is not None:
        return session

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired Bearer authentication token.",
    )


def require_authenticated_user(
    authorization: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    """FastAPI dependency enforcing valid Bearer token authentication (PARENT or CHILD)."""
    return _verify_bearer_token(authorization)


def require_authenticated_parent(
    authorization: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    """
    FastAPI dependency enforcing parent authentication via Bearer token.
    Rejects missing, malformed, forged, or non-parent tokens.
    """
    session = _verify_bearer_token(authorization)
    if str(session.get("role", "PARENT")).upper() != "PARENT":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Parent authorization required.",
        )
    return session


def authorize_parent_for_child(
    parent: Dict[str, Any],
    child_id: str,
    children_db: List[Dict[str, Any]],
    db: Optional[Session] = None,
) -> Dict[str, Any]:
    """
    Verify that the authenticated parent owns the requested child_id.
    Raises 404 if child does not exist, or 403 if parent is not authorized.
    """
    target_id = str(child_id).strip()
    child = next(
        (
            c for c in children_db
            if str(c.get("child_id")) == target_id or str(c.get("id")) == target_id
        ),
        None,
    )

    if child is None and db is not None and is_db_online():
        try:
            row = db.execute(
                text(
                    "SELECT child_id, parent_id, parent_email, child_name FROM apt.apt_children_b WHERE CAST(child_id AS TEXT) = :cid LIMIT 1"
                ),
                {"cid": target_id},
            ).first()
            if row:
                child = {
                    "child_id": str(row[0]),
                    "id": str(row[0]),
                    "parent_id": row[1],
                    "parent_email": row[2] or "",
                    "name": row[3] or "Child Device",
                }
        except Exception as e:
            logger.debug(f"Child DB ownership lookup skipped: {e}")

    if child is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Child device '{target_id}' not found.",
        )

    parent_uid = str(parent.get("user_id", "")).strip()
    parent_email = (parent.get("email") or "").strip().lower()

    child_pid = str(child.get("parent_id", "")).strip()
    child_pemail = (child.get("parent_email") or "").strip().lower()

    matches_id = bool(parent_uid and child_pid and parent_uid == child_pid)
    matches_email = bool(parent_email and child_pemail and parent_email == child_pemail)

    if not (matches_id or matches_email):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: You are not authorized to view this child device's location.",
        )

    return child
