"""Senhas, sessões e permissões."""
import hashlib
import hmac
import os
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, Request

from .db import conn, one

COOKIE = "crm_session"
SESSION_DAYS = 30
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true"
ROLES = {"admin", "recepcao", "profissional"}


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 200_000).hex()
    return f"pbkdf2${salt}${digest}"


def check_password(password: str, stored: str) -> bool:
    try:
        _, salt, digest = stored.split("$")
    except ValueError:
        return False
    test = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 200_000).hex()
    return hmac.compare_digest(test, digest)


def create_session(user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    expires = (datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=SESSION_DAYS)).isoformat(timespec="seconds")
    with conn() as c:
        c.execute("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)", (token, user_id, expires))
    return token


def delete_session(token: str) -> None:
    with conn() as c:
        c.execute("DELETE FROM sessions WHERE token = ?", (token,))


def current_user(request: Request) -> dict:
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, "Faça login")
    now = datetime.now(timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds")
    with conn() as c:
        user = one(c.execute(
            "SELECT u.id, u.clinic_id, u.name, u.email, u.role, c.name AS clinic_name "
            "FROM sessions s JOIN users u ON u.id = s.user_id JOIN clinics c ON c.id = u.clinic_id "
            "WHERE s.token = ? AND s.expires_at > ? AND u.active = 1", (token, now)))
    if not user:
        raise HTTPException(401, "Sessão expirada, faça login novamente")
    return user


def require_admin(user: dict) -> None:
    if user["role"] != "admin":
        raise HTTPException(403, "Apenas administradores")
