"""Accounts: sign up, log in (email + password or Google), and who is calling.

How it works, in short:

1. Sign up / log in  ->  the server checks the password (bcrypt) or Google's
   ID token, then hands back an access token (a signed JWT).
2. The browser keeps that token and sends it on every request in the
   ``Authorization: Bearer <token>`` header.
3. ``get_current_user`` reads the header, checks the signature and expiry,
   and gives the endpoint the logged-in user (or answers 401).

Settings (environment variables):

    JWT_SECRET         long random string that signs tokens (required on Vercel)
    JWT_EXPIRE_DAYS    how long a login lasts, default 7
    GOOGLE_CLIENT_ID   OAuth client id from Google Cloud; leave empty to hide
                       the "Continue with Google" button
"""

import logging
import os
import re
import secrets
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .db import UserModel, get_db

logger = logging.getLogger("pylumo.auth")


# =========================================================
# SETTINGS
# =========================================================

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

GOOGLE_ISSUERS = ("accounts.google.com", "https://accounts.google.com")
GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs"

EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
MIN_PASSWORD = 8
MAX_PASSWORD_BYTES = 72  # bcrypt only reads the first 72 bytes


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

def create_access_token(user_id: int) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "iat": now,
        "exp": now + timedelta(days=JWT_EXPIRE_DAYS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def read_access_token(token: str) -> int | None:
    """Return the user id inside a valid token, or None."""
    try:
        payload = jwt.decode(
            token, JWT_SECRET, algorithms=[JWT_ALGORITHM],
            options={"require": ["sub", "exp"]},
        )
        return int(payload["sub"])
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
    user_id = read_access_token(credentials.credentials)
    user = db.get(UserModel, user_id) if user_id is not None else None
    if user is None:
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
    return AuthResponse(access_token=create_access_token(user.id), user=user_out(user))


# =========================================================
# ROUTES
# =========================================================

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.get("/config")
def auth_config():
    """What the login page needs to know (is Google sign-in available?)."""
    return {"google_client_id": GOOGLE_CLIENT_ID or None}


@router.post("/signup", response_model=AuthResponse, status_code=201)
def signup(body: SignupRequest, db: Session = Depends(get_db)):
    email = normalize_email(body.email)
    check_password_rules(body.password)

    if db.query(UserModel).filter(UserModel.email == email).first():
        raise HTTPException(409, "An account with this email already exists. Log in instead.")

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
def login(body: LoginRequest, db: Session = Depends(get_db)):
    email = body.email.strip().lower()
    user = db.query(UserModel).filter(UserModel.email == email).first()

    if user and not user.password_hash and user.google_sub:
        raise HTTPException(400, "This account uses Google sign-in. Use “Continue with Google”.")
    if user is None or not verify_password(body.password, user.password_hash):
        # Same message either way, so nobody can probe which emails exist.
        raise HTTPException(401, "Wrong email or password.")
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


@router.get("/me", response_model=UserOut)
def me(user: UserModel = Depends(get_current_user)):
    return user_out(user)
