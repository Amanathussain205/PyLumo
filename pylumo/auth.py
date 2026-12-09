"""Accounts: sign up, log in (email + password or Google), and who is calling.

How it works, in short:

1. Sign up / log in  ->  the server checks the password (bcrypt) or Google's
   ID token, then hands back an access token (a signed JWT).
2. The browser keeps that token and sends it on every request in the
   ``Authorization: Bearer <token>`` header.
3. ``get_current_user`` reads the header, checks the signature and expiry,
   and gives the endpoint the logged-in user (or answers 401).

Forgot password: ``/forgot-password`` emails a one-time link (valid 30
minutes). ``/reset-password`` sets the new password and logs out every
other device, because the user's ``token_version`` goes up.

Too many tries: wrong passwords, sign-ups and reset emails are counted per
email and per IP address in the ``auth_attempts`` table. Past the limit the
server answers 429 and says how long to wait.

Settings (environment variables):

    JWT_SECRET         long random string that signs tokens (required on Vercel)
    JWT_EXPIRE_DAYS    how long a login lasts, default 7
    GOOGLE_CLIENT_ID   OAuth client id from Google Cloud; leave empty to hide
                       the "Continue with Google" button
    RESEND_API_KEY     sends the reset emails (resend.com). Without it the
                       reset link is only written to the server log.
    EMAIL_FROM         sender, e.g. "Todo <no-reply@yourdomain.com>"
    APP_URL            public address used in reset links, e.g.
                       https://your-app.vercel.app (Vercel's own production
                       address is used if this is empty)
"""

import hashlib
import json
import logging
import math
import os
import re
import secrets
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from html import escape

import bcrypt
import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

from .db import AuthAttemptModel, PasswordResetModel, UserModel, engine, get_db

logger = logging.getLogger("pylumo.auth")


# =========================================================
# SETTINGS
# =========================================================

APP_NAME = "PyLumo"
RESET_PAGE = "/login.html"       # where the emailed link opens
ROUTE_PREFIX = "/api/auth"

JWT_SECRET = os.getenv("JWT_SECRET", "").strip()
if not JWT_SECRET:
    if os.getenv("VERCEL"):
        raise RuntimeError(
            "JWT_SECRET is not set. Add it in Vercel > Settings > Environment Variables."
        )
    # Local development only: a random secret means everyone is logged out
    # whenever the server restarts. Set JWT_SECRET in .env to avoid that.
    JWT_SECRET = secrets.token_urlsafe(48)
    logger.warning("JWT_SECRET is not set; using a temporary one for this run.")

JWT_ALGORITHM = "HS256"
JWT_EXPIRE_DAYS = int(os.getenv("JWT_EXPIRE_DAYS", "7"))
GOOGLE_CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "").strip()
RESEND_API_KEY = os.getenv("RESEND_API_KEY", "").strip()
EMAIL_FROM = os.getenv("EMAIL_FROM", "").strip() or f"{APP_NAME} <onboarding@resend.dev>"
APP_URL = (
    os.getenv("APP_URL", "").strip()
    or (f"https://{os.environ['VERCEL_PROJECT_PRODUCTION_URL']}"
        if os.getenv("VERCEL_PROJECT_PRODUCTION_URL") else "")
).rstrip("/")

GOOGLE_ISSUERS = ("accounts.google.com", "https://accounts.google.com")
GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs"

EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
MIN_PASSWORD = 8
MAX_PASSWORD_BYTES = 72  # bcrypt only reads the first 72 bytes
RESET_MINUTES = 30

# (how many, within how many minutes)
LIMITS = {
    "login": (5, 15),        # wrong passwords for one email
    "login-ip": (30, 15),    # wrong passwords from one IP address
    "signup-ip": (10, 60),
    "forgot": (3, 60),       # reset emails to one address
    "forgot-ip": (10, 60),
    "reset-ip": (20, 15),    # bad reset links from one IP address
}


# =========================================================
# DATABASE TOUCH-UPS
# =========================================================

def add_missing_columns() -> None:
    """create_all() never changes an existing table, so add new columns here."""
    columns = {c["name"] for c in inspect(engine).get_columns("users")}
    if "token_version" not in columns:
        with engine.begin() as connection:
            connection.execute(text(
                "ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0"
            ))


# =========================================================
# PASSWORDS
# =========================================================

def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, password_hash: str | None) -> bool:
    if not password_hash:
        return False
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except ValueError:
        return False


def check_password_rules(password: str) -> None:
    if len(password) < MIN_PASSWORD:
        raise HTTPException(400, f"Password must be at least {MIN_PASSWORD} characters.")
    if len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        raise HTTPException(400, "Password is too long (72 bytes at most).")


def normalize_email(email: str) -> str:
    email = email.strip().lower()
    if not EMAIL_PATTERN.match(email):
        raise HTTPException(400, "Please enter a valid email address.")
    return email


# =========================================================
# TOKENS
# =========================================================

def create_access_token(user: UserModel) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "ver": user.token_version or 0,
        "iat": now,
        "exp": now + timedelta(days=JWT_EXPIRE_DAYS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def read_access_token(token: str) -> tuple[int, int] | None:
    """Return (user id, token version) from a valid token, or None."""
    try:
        payload = jwt.decode(
            token, JWT_SECRET, algorithms=[JWT_ALGORITHM],
            options={"require": ["sub", "exp"]},
        )
        return int(payload["sub"]), int(payload.get("ver", 0))
    except (jwt.PyJWTError, ValueError, TypeError):
        return None


_google_keys = jwt.PyJWKClient(GOOGLE_CERTS_URL, cache_keys=True)


def verify_google_credential(credential: str) -> dict:
    """Check a Google ID token (from the sign-in button) and return its claims."""
    if not GOOGLE_CLIENT_ID:
        raise HTTPException(503, "Google sign-in is not set up on this server.")
    try:
        key = _google_keys.get_signing_key_from_jwt(credential)
        claims = jwt.decode(
            credential, key.key, algorithms=["RS256"],
            audience=GOOGLE_CLIENT_ID,
            options={"require": ["sub", "exp", "iss", "aud"]},
        )
    except jwt.PyJWKClientError as exc:
        logger.warning("Could not load Google signing keys: %s", exc)
        raise HTTPException(503, "Couldn't reach Google. Please try again.") from exc
    except jwt.PyJWTError as exc:
        raise HTTPException(401, "Google sign-in failed. Please try again.") from exc

    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise HTTPException(401, "Google sign-in failed. Please try again.")
    if not claims.get("email") or not claims.get("email_verified"):
        raise HTTPException(401, "Your Google account email isn't verified.")
    return claims


def hash_reset_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


# =========================================================
# TOO MANY TRIES
# =========================================================

def client_ip(request: Request) -> str:
    # Vercel puts the real visitor address first in X-Forwarded-For.
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    return (request.headers.get("x-real-ip")
            or (request.client.host if request.client else "unknown"))[:64]


def check_limit(db: Session, kind: str, who: str) -> None:
    """Answer 429 if ``who`` already used up its tries for ``kind``."""
    limit, minutes = LIMITS[kind]
    since = utcnow() - timedelta(minutes=minutes)
    recent = (
        db.query(AuthAttemptModel.created_at)
        .filter(AuthAttemptModel.key == f"{kind}:{who}",
                AuthAttemptModel.created_at > since)
        .order_by(AuthAttemptModel.created_at)
        .all()
    )
    if len(recent) >= limit:
        # The oldest counted try has to age out before another is allowed.
        free_at = recent[-limit][0] + timedelta(minutes=minutes)
        wait = max(1, math.ceil((free_at - utcnow()).total_seconds() / 60))
        raise HTTPException(
            status_code=429,
            detail=f"Too many attempts. Please try again in {wait} minute{'s' if wait != 1 else ''}.",
            headers={"Retry-After": str(wait * 60)},
        )


def record_attempt(db: Session, kind: str, who: str) -> None:
    db.add(AuthAttemptModel(key=f"{kind}:{who}", created_at=utcnow()))
    # Keep the table small: anything older than a day no longer matters.
    db.query(AuthAttemptModel).filter(
        AuthAttemptModel.created_at < utcnow() - timedelta(days=1)
    ).delete(synchronize_session=False)
    db.commit()


def clear_attempts(db: Session, kind: str, who: str) -> None:
    db.query(AuthAttemptModel).filter(
        AuthAttemptModel.key == f"{kind}:{who}"
    ).delete(synchronize_session=False)
    db.commit()


# =========================================================
# EMAIL
# =========================================================

def send_email(to: str, subject: str, html: str, plain: str) -> bool:
    """Send through Resend's HTTP API. Returns False if it didn't go out."""
    if not RESEND_API_KEY:
        logger.warning("RESEND_API_KEY is not set; email to %s not sent:\n%s", to, plain)
        return False
    request = urllib.request.Request(
        "https://api.resend.com/emails",
        data=json.dumps({
            "from": EMAIL_FROM, "to": [to], "subject": subject,
            "html": html, "text": plain,
        }).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {RESEND_API_KEY}",
            "Content-Type": "application/json",
            "User-Agent": f"{APP_NAME.lower()}-api",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return 200 <= response.status < 300
    except (urllib.error.URLError, TimeoutError) as exc:
        detail = exc.read().decode("utf-8", "replace") if isinstance(exc, urllib.error.HTTPError) else exc
        logger.error("Resend could not send the email: %s", detail)
        return False


def reset_email(name: str, link: str) -> tuple[str, str, str]:
    subject = f"Reset your {APP_NAME} password"
    hello = f"Hi {name}," if name else "Hi,"
    safe_name, safe_link = escape(name), escape(link, quote=True)
    plain = (
        f"{hello}\n\nSomeone (hopefully you) asked to reset your {APP_NAME} password.\n"
        f"Open this link within {RESET_MINUTES} minutes to choose a new one:\n\n{link}\n\n"
        "If you didn't ask for this, you can ignore this email; your password stays the same."
    )
    html = f"""<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:480px;margin:auto;padding:24px;color:#142421">
  <h2 style="margin:0 0 12px">Reset your {APP_NAME} password</h2>
  <p>{"Hi " + safe_name + "," if name else "Hi,"}</p>
  <p>Someone (hopefully you) asked to reset your password. This link works for {RESET_MINUTES} minutes, once.</p>
  <p style="margin:24px 0"><a href="{safe_link}" style="background:#0f2e2b;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Choose a new password</a></p>
  <p style="color:#4c605b;font-size:14px">If you didn't ask for this, ignore this email. Your password stays the same.</p>
</div>"""
    return subject, html, plain


def public_url(request: Request) -> str:
    if APP_URL:
        return APP_URL
    # Local development: the address the browser used.
    return str(request.base_url).rstrip("/")


# =========================================================
# CURRENT USER (use as a dependency on protected endpoints)
# =========================================================

bearer = HTTPBearer(auto_error=False)


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: Session = Depends(get_db),
) -> UserModel:
    not_logged_in = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Please log in again.",
        headers={"WWW-Authenticate": "Bearer"},
    )
    if credentials is None:
        raise not_logged_in
    found = read_access_token(credentials.credentials)
    user = db.get(UserModel, found[0]) if found else None
    # A password reset raises token_version, which logs out older tokens.
    if user is None or found[1] != (user.token_version or 0):
        raise not_logged_in
    return user


# =========================================================
# REQUEST / RESPONSE MODELS
# =========================================================

class SignupRequest(BaseModel):
    name: str = Field(default="", max_length=100)
    email: str = Field(max_length=255)
    password: str = Field(max_length=200)


class LoginRequest(BaseModel):
    email: str = Field(max_length=255)
    password: str = Field(max_length=200)


class GoogleRequest(BaseModel):
    credential: str = Field(min_length=10, max_length=4096)


class ForgotRequest(BaseModel):
    email: str = Field(max_length=255)


class ResetRequest(BaseModel):
    token: str = Field(min_length=20, max_length=200)
    password: str = Field(max_length=200)


class UserOut(BaseModel):
    id: int
    email: str
    name: str
    has_password: bool
    has_google: bool


class AuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


def user_out(user: UserModel) -> UserOut:
    return UserOut(
        id=user.id,
        email=user.email,
        name=user.name or user.email.split("@")[0],
        has_password=bool(user.password_hash),
        has_google=bool(user.google_sub),
    )


def auth_response(user: UserModel) -> AuthResponse:
    return AuthResponse(access_token=create_access_token(user), user=user_out(user))


# =========================================================
# ROUTES
# =========================================================

router = APIRouter(prefix=ROUTE_PREFIX, tags=["auth"])


@router.get("/config")
def auth_config():
    """What the login page needs to know (is Google sign-in available?)."""
    return {"google_client_id": GOOGLE_CLIENT_ID or None}


@router.post("/signup", response_model=AuthResponse, status_code=201)
def signup(body: SignupRequest, request: Request, db: Session = Depends(get_db)):
    email = normalize_email(body.email)
    check_password_rules(body.password)
    ip = client_ip(request)
    check_limit(db, "signup-ip", ip)

    if db.query(UserModel).filter(UserModel.email == email).first():
        raise HTTPException(409, "An account with this email already exists. Log in instead.")

    record_attempt(db, "signup-ip", ip)
    user = UserModel(
        email=email,
        name=body.name.strip(),
        password_hash=hash_password(body.password),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return auth_response(user)


@router.post("/login", response_model=AuthResponse)
def login(body: LoginRequest, request: Request, db: Session = Depends(get_db)):
    email = body.email.strip().lower()
    ip = client_ip(request)
    check_limit(db, "login", email)
    check_limit(db, "login-ip", ip)

    user = db.query(UserModel).filter(UserModel.email == email).first()

    if user and not user.password_hash and user.google_sub:
        raise HTTPException(400, "This account uses Google sign-in. Use “Continue with Google”, or reset your password to add one.")
    if user is None or not verify_password(body.password, user.password_hash):
        record_attempt(db, "login", email)
        record_attempt(db, "login-ip", ip)
        # Same message either way, so nobody can probe which emails exist.
        raise HTTPException(401, "Wrong email or password.")

    clear_attempts(db, "login", email)
    return auth_response(user)


@router.post("/google", response_model=AuthResponse)
def google_login(body: GoogleRequest, db: Session = Depends(get_db)):
    claims = verify_google_credential(body.credential)
    google_sub = str(claims["sub"])
    email = str(claims["email"]).lower()

    user = db.query(UserModel).filter(UserModel.google_sub == google_sub).first()
    if user is None:
        # Same email signed up with a password before? Link the two.
        user = db.query(UserModel).filter(UserModel.email == email).first()
        if user is None:
            user = UserModel(email=email, name=str(claims.get("name") or ""))
            db.add(user)
        user.google_sub = google_sub
        if not user.name:
            user.name = str(claims.get("name") or "")
        db.commit()
        db.refresh(user)
    return auth_response(user)


FORGOT_REPLY = {
    "message": "If an account uses that email, a reset link is on its way. Check your inbox and spam folder."
}


@router.post("/forgot-password")
def forgot_password(body: ForgotRequest, request: Request, db: Session = Depends(get_db)):
    """Email a one-time reset link. Always answers the same way, so nobody
    can use this to find out which emails have accounts."""
    email = normalize_email(body.email)
    ip = client_ip(request)
    check_limit(db, "forgot-ip", ip)
    check_limit(db, "forgot", email)
    record_attempt(db, "forgot-ip", ip)
    record_attempt(db, "forgot", email)

    user = db.query(UserModel).filter(UserModel.email == email).first()
    if user is None:
        return FORGOT_REPLY

    # Only the newest link should work.
    db.query(PasswordResetModel).filter(
        PasswordResetModel.user_id == user.id,
        PasswordResetModel.used_at.is_(None),
    ).update({PasswordResetModel.used_at: utcnow()}, synchronize_session=False)

    token = secrets.token_urlsafe(32)
    db.add(PasswordResetModel(
        user_id=user.id,
        token_hash=hash_reset_token(token),
        expires_at=utcnow() + timedelta(minutes=RESET_MINUTES),
    ))
    db.commit()

    link = f"{public_url(request)}{RESET_PAGE}?reset={token}"
    send_email(user.email, *reset_email(user.name, link))
    return FORGOT_REPLY


@router.post("/reset-password", response_model=AuthResponse)
def reset_password(body: ResetRequest, request: Request, db: Session = Depends(get_db)):
    """Set a new password from an emailed link, then log the user in."""
    ip = client_ip(request)
    check_limit(db, "reset-ip", ip)
    check_password_rules(body.password)

    reset = db.query(PasswordResetModel).filter(
        PasswordResetModel.token_hash == hash_reset_token(body.token)
    ).first()
    if reset is None or reset.used_at is not None or reset.expires_at < utcnow():
        record_attempt(db, "reset-ip", ip)
        raise HTTPException(400, "This reset link has expired or was already used. Ask for a new one.")

    user = db.get(UserModel, reset.user_id)
    if user is None:
        raise HTTPException(400, "This reset link has expired or was already used. Ask for a new one.")

    user.password_hash = hash_password(body.password)
    user.token_version = (user.token_version or 0) + 1   # log out other devices
    reset.used_at = utcnow()
    db.commit()
    db.refresh(user)
    clear_attempts(db, "login", user.email)
    return auth_response(user)


@router.get("/me", response_model=UserOut)
def me(user: UserModel = Depends(get_current_user)):
    return user_out(user)
