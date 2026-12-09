"""PyLumo web API: the tutor over HTTP, plus the web frontend in ``web/``.

Run it with:

    uvicorn api:app --reload

then open http://127.0.0.1:8000. The Streamlit app (``streamlit run app.py``)
keeps working unchanged; both share the same prompts, memory, and Groq client.

Everyone logs in first (``/api/auth/...``). Each user's chats are saved in the
database (Neon Postgres in production), and the rolling memory checkpoint is
kept next to each chat, so nothing is lost when Vercel restarts the server.
"""

import json


from typing import Literal

from fastapi import Body, Depends, FastAPI, HTTPException, Request
from fastapi import Path as PathParam
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from pylumo.auth import add_missing_columns, get_current_user, router as auth_router

from pylumo.config import (
    API_KEY,
    BASE_DIR,
    DEFAULT_MAX_TOKENS,
    DEFAULT_TEMPERATURE,
    LOGGER,
    MAX_API_ATTEMPTS,
    MIN_REQUEST_INTERVAL,
    MODEL,
    SUMMARY_EVERY_TURNS,
)
from pylumo.groq_client import (
    GroqRequestError,
    generate_with_retry,
    set_status_hooks,
)
from pylumo.learning import (
    ALLOWED_MODES,
    DEFAULT_MODE,
    LEARNING_MODES,
    LEVELS,
    QUICK_PROMPTS,
    learning_context,
)
from pylumo.db import (
    ConversationModel,
    DatabaseMemoryStorage,
    UserModel,
    chat_data,
    get_db,
)
from pylumo.memory import (
    BATCH_SIZE,
    MemoryUpdateError,
    build_tutor_messages,
    update_memory_if_needed,
    use_storage,
)
from pylumo.prompts import MEMORY_CONTEXT_INSTRUCTION, SYSTEM_PROMPT
from pylumo.utils import valid_api_key

# Send Groq diagnostics to the server log instead of Streamlit.
set_status_hooks(
    on_error=lambda _details: None,  # already logged by record_api_error()
    on_notice=lambda text: LOGGER.info(text),
)

# New columns on the users table (e.g. token_version)
add_missing_columns()

# Memory checkpoints go to the database, not the (temporary) disk.
use_storage(DatabaseMemoryStorage())

CONVERSATION_ID = r"^[A-Za-z0-9_-]{1,64}$"
MAX_CHAT_BYTES = 2_000_000  # one saved chat, as JSON
MAX_SAVED_CHATS = 100
MAX_MESSAGE_CHARS = 20_000
MAX_MESSAGES = 400

app = FastAPI(
    title="PyLumo API",
    description="An AI Python tutor with rolling conversation memory.",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["*"],
)

# Sign up, log in (email or Google) and "who am I": /api/auth/...
app.include_router(auth_router)


# ============================================================
# Request / response models
# ============================================================


class Message(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=MAX_MESSAGE_CHARS)


class ChatRequest(BaseModel):
    conversation_id: str = Field(pattern=CONVERSATION_ID)
    # Full history up to and including the new question (last must be "user").
    messages: list[Message] = Field(min_length=1, max_length=MAX_MESSAGES)
    # How many messages the browser believes are already summarized.
    summarized_messages: int = Field(default=0, ge=0)
    level: Literal["Beginner", "Intermediate", "Advanced"] = "Beginner"
    mode: str = DEFAULT_MODE
    temperature: float = Field(default=DEFAULT_TEMPERATURE, ge=0.0, le=1.0)
    max_tokens: int = Field(default=DEFAULT_MAX_TOKENS, ge=256, le=2048)


class MemoryState(BaseModel):
    summary: str
    summarized_messages: int


class ChatResponse(BaseModel):
    reply: str
    memory: MemoryState
    memory_warning: str | None = None


# ============================================================
# Errors: always {"error": ..., "category": ...}
# ============================================================

STATUS_FOR_CATEGORY = {
    "rate_limit": 429,
    "daily_quota": 429,
    "local_cooldown": 429,
    "timeout": 504,
}


@app.exception_handler(GroqRequestError)
async def groq_error_handler(_request: Request, exc: GroqRequestError):
    return JSONResponse(
        status_code=STATUS_FOR_CATEGORY.get(exc.category, 502),
        content={"error": str(exc), "category": exc.category},
    )


@app.exception_handler(MemoryUpdateError)
async def memory_error_handler(_request: Request, exc: MemoryUpdateError):
    return JSONResponse(
        status_code=409,
        content={"error": str(exc), "category": "memory"},
    )


@app.exception_handler(HTTPException)
async def http_error_handler(_request: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": str(exc.detail), "category": "request"},
    )


# ============================================================
# Routes
# ============================================================


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "model": MODEL,
        "api_key_configured": valid_api_key(API_KEY),
    }


@app.get("/api/config")
def config():
    """Everything the frontend needs to draw its controls."""
    return {
        "model": MODEL,
        "subject": "Python",
        "api_key_configured": valid_api_key(API_KEY),
        "levels": list(LEVELS),
        "default_mode": DEFAULT_MODE,
        "modes": [
            {**mode, "name": f"{mode['emoji']} {mode['label']}"}
            for mode in LEARNING_MODES
        ],
        "quick_prompts": [
            {"label": label, "prompt": prompt}
            for label, prompt in QUICK_PROMPTS.items()
        ],
        "defaults": {
            "temperature": DEFAULT_TEMPERATURE,
            "max_tokens": DEFAULT_MAX_TOKENS,
        },
        "limits": {
            "temperature": [0.0, 1.0, 0.1],
            "max_tokens": [256, 2048, 256],
            "message_chars": MAX_MESSAGE_CHARS,
        },
        "memory": {"summary_every_turns": SUMMARY_EVERY_TURNS},
        "pacing": {
            "min_request_interval_seconds": MIN_REQUEST_INTERVAL,
            "max_attempts": MAX_API_ATTEMPTS,
        },
    }


# ============================================================
# Saved chats (each user only ever sees their own)
# ============================================================


def own_conversation(
    db: Session, user: UserModel, conversation_id: str, create: bool = False
) -> ConversationModel | None:
    """Return this user's chat; 404 if the id belongs to someone else."""
    row = db.get(ConversationModel, conversation_id)
    if row is not None and row.user_id != user.id:
        raise HTTPException(status_code=404, detail="Chat not found.")
    if row is None and create:
        row = ConversationModel(id=conversation_id, user_id=user.id)
        db.add(row)
        db.commit()
        db.refresh(row)
    return row


@app.get("/api/conversations")
def list_conversations(
    user: UserModel = Depends(get_current_user), db: Session = Depends(get_db)
):
    """This user's chats, newest first, exactly as the browser saved them."""
    rows = (
        db.query(ConversationModel)
        .filter(ConversationModel.user_id == user.id)
        .order_by(ConversationModel.updated_at.desc())
        .limit(MAX_SAVED_CHATS)
        .all()
    )
    chats = []
    for row in rows:
        data = chat_data(row)
        if data.get("messages"):
            chats.append({**data, "id": row.id})
    return {"chats": chats}


@app.put("/api/conversations/{conversation_id}")
def save_conversation(
    conversation_id: str = PathParam(pattern=CONVERSATION_ID),
    chat: dict = Body(...),
    user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Create or replace one chat (messages, title, feedback, mode...)."""
    text = json.dumps({**chat, "id": conversation_id}, ensure_ascii=False)
    if len(text.encode("utf-8")) > MAX_CHAT_BYTES:
        raise HTTPException(status_code=413, detail="This chat is too long to save. Start a new chat.")
    row = own_conversation(db, user, conversation_id, create=True)
    row.data = text
    row.title = str(chat.get("title") or "")[:200]
    db.commit()
    return {"saved": True}


@app.post("/api/chat", response_model=ChatResponse)
def chat(
    request: ChatRequest,
    user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Answer the latest question using summary + recent messages only.

    A plain ``def`` (not async): FastAPI runs it in a worker thread, so the
    Groq pacing/retry sleeps never block other requests.
    """
    if not valid_api_key(API_KEY):
        raise HTTPException(
            status_code=503,
            detail="GROQ_API_KEY was not found. Add it to your .env file and restart the server.",
        )
    if request.mode not in ALLOWED_MODES:
        raise HTTPException(status_code=422, detail=f"Unknown learning mode: {request.mode}")

    # Make sure this chat is the user's own before touching its memory.
    own_conversation(db, user, request.conversation_id, create=True)
    db.close()  # the Groq calls below can take a while; don't hold a connection

    messages = [message.model_dump() for message in request.messages]
    if messages[-1]["role"] != "user":
        raise HTTPException(status_code=422, detail="The last message must be the student's question.")
    if any(not m["content"].strip() for m in messages):
        raise HTTPException(status_code=422, detail="Messages cannot be blank.")

    # 1. Summarize any full pending batch first (same as the Streamlit app).
    checkpoint = update_memory_if_needed(
        request.conversation_id, messages, request.summarized_messages
    )

    # 2. Build the compact context and attach the learner's level and mode.
    tutor_messages = [dict(m) for m in build_tutor_messages(messages, checkpoint)]
    context = learning_context(request.level, request.mode)
    tutor_messages[-1]["content"] = f"[{context}]\n\n{tutor_messages[-1]['content']}"

    response = generate_with_retry(
        purpose="tutor",
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT + MEMORY_CONTEXT_INSTRUCTION},
            *tutor_messages,
        ],
        temperature=request.temperature,
        max_tokens=request.max_tokens,
    )
    if not response.choices:
        raise HTTPException(status_code=502, detail="Groq returned no response choice.")
    reply = (response.choices[0].message.content or "").strip()
    if not reply:
        raise HTTPException(status_code=502, detail="Groq returned an empty response.")

    # 3. If this reply completed a batch, summarize now so the next question is cheap.
    memory_warning = None
    full_history = messages + [{"role": "assistant", "content": reply}]
    if len(full_history) - checkpoint.covered >= BATCH_SIZE:
        try:
            checkpoint = update_memory_if_needed(
                request.conversation_id, full_history, checkpoint.covered
            )
        except MemoryUpdateError as exc:
            # The answer is still good; memory will retry on the next question.
            memory_warning = str(exc)

    return ChatResponse(
        reply=reply,
        memory=MemoryState(
            summary=checkpoint.summary,
            summarized_messages=checkpoint.covered,
        ),
        memory_warning=memory_warning,
    )


@app.delete("/api/conversations/{conversation_id}")
def delete_conversation(
    conversation_id: str,
    user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete a chat and its memory (used by /clear and Delete chat)."""
    row = own_conversation(db, user, conversation_id)
    if row is None:
        return {"deleted": False}
    db.delete(row)
    db.commit()
    return {"deleted": True}


# ============================================================
# Web frontend (mounted last so /api routes win)
# ============================================================

WEB_DIR = BASE_DIR / "web"
if WEB_DIR.exists():
    app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")
