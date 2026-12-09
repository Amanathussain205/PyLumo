# 🐍 PyLumo: an AI-Powered Python Tutor

PyLumo is a Streamlit tutoring app, powered by Groq, that teaches Python at the
learner's level. It was built as a hands-on project in **prompt and context
engineering**: how to structure instructions, memory, and per-turn context so a
language model stays focused, consistent, and safe over a long conversation.

## Features

- **Guided learning modes:** Learn a Topic, Explain My Code, Debug My Code, Quiz Me, Practice Challenge.
- **Level-aware answers:** Beginner, Intermediate, or Advanced.
- **Rolling conversation memory:** long chats stay cheap and coherent (see below).
- **Resilient API handling:** retries, a visible API status panel, and failed questions kept for a manual retry.
- **Slash commands:** `/clear` resets the chat and its memory, `/exit` ends the session.

## Prompt and context engineering in this project

| Technique | Where | Why |
|---|---|---|
| Separate system prompt and memory instruction | `pylumo/prompts.py` | Tutor behaviour is defined once; memory handling is a distinct, explicit instruction. |
| Per-turn learner context | `ask_tutor()` in `app.py` | The chosen level and mode are attached to each question, so answers adapt without bloating the system prompt. |
| Rolling summarization | `pylumo/memory.py` | Every 5 exchanges the previous summary plus the new exchanges are condensed. The model sees summary + recent messages, never the full archive. |
| Memory kept at user-data priority | `build_tutor_messages()` | Remembered text is JSON-wrapped and sent as user content, not system instructions, so a poisoned summary cannot override the tutor's rules. |
| Low-temperature summarizer | `summarize_conversation()` | Summaries use `temperature=0.1` for consistency; the tutor's temperature is user-adjustable. |
| Output validation | `summarize_conversation()` | A summary is rejected if it is empty, oversized, or cut off (`finish_reason != "stop"`), so good memory is never overwritten by a bad one. |
| Templated task prompts | `GUIDED_PROMPTS` in `app.py` | Each learning mode is a structured prompt with explicit steps (explain, example, practice, hint, wait for the learner). |

## Architecture

```
app.py                 Streamlit UI and request orchestration
api.py                 FastAPI server for the web frontend
web/                   Web frontend (HTML, CSS, JS; no build step)
pylumo/
  config.py            Settings loaded from the environment
  prompts.py           System, memory, and summary prompts
  learning.py          Levels, learning modes and quick topics (shared by both UIs)
  groq_client.py       Groq calls with retry/backoff and API status
  memory.py            Pure memory logic: load, save, summarize (no Streamlit)
  session.py           Streamlit session-state glue
  utils.py             Helpers
tests/                 pytest suite
```

`memory.py` deliberately has no Streamlit dependency, which keeps it fully
unit-testable. Checkpoints are written atomically (temp file, fsync, rename) and
validated on every load, and conversation ids are sanitized before being used as
folder names.

## Web app

Besides the Streamlit UI, PyLumo has a web frontend (`web/`) served by a small
FastAPI server (`api.py`). It uses the same prompts, rolling memory and Groq
client as the Streamlit app.

```bash
uvicorn api:app --reload
# open http://127.0.0.1:8000
```

What the web app adds:

- **Accounts:** sign up or log in with email and password, or with Google. Your chats are saved to your account, so they follow you to any device.
- **Chat history** in the sidebar, with a new chat (`Ctrl K`) and delete.
- **Memory meter:** five lamps fill as you chat; at five exchanges PyLumo condenses them into its summary, which you can open and read.
- **Learning modes and levels:** pick a mode and its prompt template drops into the box with `[topic]` selected, ready to replace.
- **Readable answers:** Markdown, tables and Python syntax highlighting, with a copy button on every code block.
- **Edit a question or ask again** for any exchange that has not been condensed into memory yet.
- **Clear errors:** rate limits and server problems appear above the box with a *Try again* button, and your question is never lost.
- Slash commands (`/clear`, `/new`, `/help`), light and dark themes, and a mobile layout.

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | Server status and whether `GROQ_API_KEY` is set |
| `GET /api/config` | Levels, learning modes, quick topics and defaults |
| `POST /api/auth/signup` | Create an account (`name`, `email`, `password`) |
| `POST /api/auth/login` | Log in with email and password |
| `POST /api/auth/google` | Log in with a Google ID token (`credential`) |
| `POST /api/auth/forgot-password` | Email a one-time reset link (`email`) |
| `POST /api/auth/reset-password` | Set a new password from that link (`token`, `password`) |
| `GET /api/auth/me` | The logged-in user |
| `POST /api/chat` | Answer the latest question; returns the reply and the memory state |
| `GET /api/conversations` | Your saved chats |
| `PUT /api/conversations/{id}` | Save one chat |
| `DELETE /api/conversations/{id}` | Delete a chat and its memory |

Everything except `health`, `config` and the auth routes needs
`Authorization: Bearer <access_token>`. Passwords are hashed with bcrypt;
login tokens are JWTs (valid 7 days by default).

### Accounts and database

Accounts, chats and memory summaries live in a database. Set these in `.env`
(or in Vercel > Settings > Environment Variables):

| Variable | Needed | What it does |
| --- | --- | --- |
| `DATABASE_URL` | Yes on Vercel | Neon Postgres connection string. Leave empty locally to use a SQLite file, `pylumo.db` |
| `JWT_SECRET` | Yes on Vercel | Long random string that signs login tokens: `python -c "import secrets; print(secrets.token_urlsafe(48))"` |
| `GOOGLE_CLIENT_ID` | No | Turns on "Continue with Google" |
| `JWT_EXPIRE_DAYS` | No | How long a login lasts, default 7 |
| `RESEND_API_KEY` | For reset emails | API key from resend.com. Without it, the reset link is only written to the server log |
| `EMAIL_FROM` | No | Sender, e.g. `PyLumo <no-reply@yourdomain.com>`. The default `onboarding@resend.dev` only delivers to your own Resend account email |
| `APP_URL` | No | Public address used in reset links. On Vercel the production address is used automatically |

Reset links last 30 minutes and work once; a reset logs you out on every other
device. After 5 wrong passwords for one email (or 30 from one IP address) in 15
minutes, logins are paused for a while. Reset emails are limited to 3 per
address per hour, sign-ups to 10 per IP address per hour.

The Streamlit app does not use accounts; it still keeps memory in `memory/`.

## Getting started

```bash
git clone https://github.com/Amanathussain205/PyLumo.git
cd PyLumo
python -m venv .venv
.venv\Scripts\activate          # Windows; use `source .venv/bin/activate` on macOS/Linux
pip install -r requirements.txt

cp .env.example .env            # Windows: copy .env.example .env
# then edit .env and add your Groq API key

streamlit run app.py
```

Get a free API key at [console.groq.com](https://console.groq.com).

## Running the tests

```bash
pytest
```

## Notes

- PyLumo reviews code but does **not** execute it.
- Conversation memory is stored locally under `memory/` (git-ignored) and is scoped per session.