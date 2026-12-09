"""Database for accounts and saved chats (Neon Postgres in production).

Set ``DATABASE_URL`` to your Neon connection string. When it is not set and
the app is running on your own computer, a local SQLite file
(``pylumo.db``) is used instead so you can develop without a database server.
"""

import json
import os
from datetime import datetime, timezone

from sqlalchemy import ForeignKey, String, Text, create_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

from .config import BASE_DIR


def _database_url() -> str:
    url = (os.getenv("DATABASE_URL") or "").strip()
    if not url:
        if os.getenv("VERCEL"):
            raise RuntimeError(
                "DATABASE_URL is not set. Add your Neon connection string in "
                "Vercel > Settings > Environment Variables."
            )
        return f"sqlite:///{BASE_DIR / 'pylumo.db'}"
    # Neon gives "postgres://" or "postgresql://"; this app uses psycopg (v3).
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


DATABASE_URL = _database_url()

# pre_ping drops dead serverless connections before they cause errors.
engine = create_engine(DATABASE_URL, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine)


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class Base(DeclarativeBase):
    pass


class UserModel(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True, index=True)
    # Stored lower-case so "Ali@x.com" and "ali@x.com" are the same account
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(100), default="")
    # bcrypt hash; empty for accounts that only use Google sign-in
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Google's stable account id ("sub"); empty for email/password accounts
    google_sub: Mapped[str | None] = mapped_column(String(255), unique=True, nullable=True)
    # Goes up on every password reset; older login tokens stop working
    token_version: Mapped[int] = mapped_column(default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class PasswordResetModel(Base):
    """One-time "forgot password" links (only a hash of the secret is stored)."""

    __tablename__ = "password_resets"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    expires_at: Mapped[datetime] = mapped_column()
    used_at: Mapped[datetime | None] = mapped_column(nullable=True)


class AuthAttemptModel(Base):
    """Recent login / sign-up / reset attempts, to slow down password guessing."""

    __tablename__ = "auth_attempts"

    id: Mapped[int] = mapped_column(primary_key=True)
    # e.g. "login:ali@x.com" or "login-ip:1.2.3.4"
    key: Mapped[str] = mapped_column(String(255), index=True)
    created_at: Mapped[datetime] = mapped_column(index=True)


class ConversationModel(Base):
    """One chat. ``data`` is the chat exactly as the browser keeps it."""

    __tablename__ = "conversations"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(String(200), default="")
    data: Mapped[str] = mapped_column(Text, default="{}")
    # Rolling-memory checkpoint (same JSON the Streamlit app keeps on disk)
    memory: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)


Base.metadata.create_all(bind=engine)


def get_db():
    """Give each request its own session, closed afterwards."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


class DatabaseMemoryStorage:
    """Keeps memory checkpoints in the conversations table instead of on disk.

    On Vercel the disk is wiped between requests, so files under /tmp get
    lost; the database keeps them for good.
    """

    def read(self, conversation_id: str) -> str | None:
        with SessionLocal() as db:
            row = db.get(ConversationModel, conversation_id)
            return row.memory if row else None

    def write(self, conversation_id: str, text: str) -> None:
        with SessionLocal() as db:
            row = db.get(ConversationModel, conversation_id)
            if row is None:  # the API creates the row before any chat
                raise OSError("Conversation not found for memory checkpoint.")
            row.memory = text
            db.commit()

    def delete(self, conversation_id: str) -> None:
        with SessionLocal() as db:
            row = db.get(ConversationModel, conversation_id)
            if row is not None:
                row.memory = None
                db.commit()


def chat_data(row: ConversationModel) -> dict:
    try:
        data = json.loads(row.data or "{}")
    except ValueError:
        data = {}
    return data if isinstance(data, dict) else {}
