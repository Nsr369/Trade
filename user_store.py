"""User authentication and per-user chart drawing & tool-preset persistence."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DATA_DIR = Path(__file__).parent / "data"
USERS_FILE = DATA_DIR / "users.json"
SESSIONS_FILE = DATA_DIR / "sessions.json"
USER_DRAWINGS_DIR = DATA_DIR / "user_drawings"

USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{2,32}$")


def _ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    USER_DRAWINGS_DIR.mkdir(parents=True, exist_ok=True)


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write_json(path: Path, data: Any) -> None:
    _ensure_dirs()
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")


def _hash_password(password: str, salt: str | None = None) -> tuple[str, str]:
    s = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), s.encode("utf-8"), 120_000)
    return dk.hex(), s


def register_user(username: str, password: str) -> dict[str, str]:
    uname = username.strip().lower()
    if not USERNAME_RE.match(uname):
        raise ValueError("Username must be 2-32 characters (letters, numbers, _, ., -).")
    if len(password) < 4:
        raise ValueError("Password must be at least 4 characters.")

    users = _read_json(USERS_FILE, {})
    if uname in users:
        raise ValueError("Username already exists.")

    pw_hash, salt = _hash_password(password)
    users[uname] = {
        "username": uname,
        "password_hash": pw_hash,
        "salt": salt,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    _write_json(USERS_FILE, users)
    token = _create_session(uname)
    return {"username": uname, "token": token}


def login_user(username: str, password: str) -> dict[str, str]:
    uname = username.strip().lower()
    users = _read_json(USERS_FILE, {})
    user = users.get(uname)
    if not user:
        raise ValueError("Invalid username or password.")

    calc_hash, _ = _hash_password(password, user["salt"])
    if not hmac.compare_digest(calc_hash, user["password_hash"]):
        raise ValueError("Invalid username or password.")

    token = _create_session(uname)
    return {"username": uname, "token": token}


def _create_session(username: str) -> str:
    sessions = _read_json(SESSIONS_FILE, {})
    token = secrets.token_urlsafe(32)
    sessions[token] = {
        "username": username,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    _write_json(SESSIONS_FILE, sessions)
    return token


def logout_token(token: str | None) -> None:
    if not token:
        return
    sessions = _read_json(SESSIONS_FILE, {})
    if token in sessions:
        del sessions[token]
        _write_json(SESSIONS_FILE, sessions)


def get_username_for_token(token: str | None) -> str | None:
    if not token:
        return None
    sessions = _read_json(SESSIONS_FILE, {})
    entry = sessions.get(token)
    return entry["username"] if entry else None


def _user_file(username: str) -> Path:
    safe = re.sub(r"[^a-zA-Z0-9_.-]", "_", username.lower())
    return USER_DRAWINGS_DIR / f"{safe}.json"


def get_user_drawings(username: str, instrument: str, granularity: str) -> dict[str, Any]:
    data = _read_json(_user_file(username), {"charts": {}, "presets": {}})
    key = f"{instrument}:{granularity}"
    return {
        "username": username,
        "drawings": data.get("charts", {}).get(key, []),
        "presets": data.get("presets", {}),
    }


def save_user_drawings(
    username: str,
    instrument: str,
    granularity: str,
    drawings: list[dict[str, Any]],
    presets: dict[str, Any] | None = None,
) -> dict[str, Any]:
    path = _user_file(username)
    data = _read_json(path, {"charts": {}, "presets": {}})
    key = f"{instrument}:{granularity}"
    data.setdefault("charts", {})[key] = drawings
    if presets is not None:
        data["presets"] = presets
    _write_json(path, data)
    return {"ok": True, "username": username, "count": len(drawings)}
