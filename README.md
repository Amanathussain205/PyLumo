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

- **Chat history** in the sidebar, kept in your browser, with a new chat (`Ctrl K`) and delete.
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
| `POST /api/chat` | Answer the latest question; returns the reply and the memory state |
| `DELETE /api/conversations/{id}` | Delete a conversation's memory checkpoint |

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