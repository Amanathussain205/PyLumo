"""Learning levels, guided modes, and quick topics shared by every PyLumo UI.

Both the Streamlit app (app.py) and the web API (api.py) read from here, so a
mode or prompt only has to be changed in one place.
"""

LEVELS = ("Beginner", "Intermediate", "Advanced")

DEFAULT_MODE = "Ask anything"

# Each guided mode is a structured task prompt with explicit steps.
# "[topic]" is a placeholder the learner replaces before sending.
LEARNING_MODES = (
    {
        "id": "learn",
        "emoji": "📚",
        "label": "Learn a Topic",
        "description": "A short lesson, one example, then a practice question.",
        "prompt": (
            "Teach me Python [topic] at my current level. Start with a clear "
            "explanation, show a small example, then give me one practice question."
        ),
    },
    {
        "id": "explain",
        "emoji": "🔍",
        "label": "Explain My Code",
        "description": "Paste code and get a step-by-step walkthrough.",
        "prompt": (
            "Explain this Python code step by step. Tell me what each important "
            "part does and suggest one improvement if appropriate:\n\n"
            "```python\n# Paste your Python code here\n```"
        ),
    },
    {
        "id": "debug",
        "emoji": "🐞",
        "label": "Debug My Code",
        "description": "Find the cause of an error and the smallest safe fix.",
        "prompt": (
            "Help me debug this Python code. Identify the likely cause, show the "
            "smallest safe fix, explain why it works, and suggest how to avoid the "
            "error next time.\n\n```python\n# Paste code and traceback here\n```"
        ),
    },
    {
        "id": "quiz",
        "emoji": "🧠",
        "label": "Quiz Me",
        "description": "One question at a time, with an explanation after each answer.",
        "prompt": (
            "Quiz me on Python [topic] at my current level. Ask one question at a "
            "time, wait for my answer, then explain the answer before continuing."
        ),
    },
    {
        "id": "practice",
        "emoji": "🛠️",
        "label": "Practice Challenge",
        "description": "A small coding challenge with one hint.",
        "prompt": (
            "Give me a small, practical Python coding challenge for my current level. "
            "State the requirements clearly, provide one hint, and wait for my solution."
        ),
    },
)

# Streamlit app format: {"📚 Learn a Topic": prompt, ...}
GUIDED_PROMPTS = {
    f"{mode['emoji']} {mode['label']}": mode["prompt"] for mode in LEARNING_MODES
}

QUICK_PROMPTS = {
    "Variables": "Explain Python variables to a complete beginner.",
    "Loops": "Teach me Python for loops with a simple example.",
    "Functions": "What is a Python function and why do we use it?",
    "Decorators": "Explain Python decorators with an example.",
    "GIL": "Explain Python's Global Interpreter Lock.",
    "Debugging": "Help me understand how to debug Python errors.",
}

ALLOWED_MODES = (DEFAULT_MODE, *GUIDED_PROMPTS.keys())


def learning_context(level: str, mode: str) -> str:
    """Per-turn context attached to the learner's latest question."""
    return f"Learning level: {level}. Selected learning mode: {mode}."
