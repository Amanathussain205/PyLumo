/* =========================================================
   PyLumo — web frontend
   Talks to api.py. You log in first (login.html); your chats are saved
   to your account on the server and cached in this browser.
   ========================================================= */
(() => {
  "use strict";

  const MD = window.PyMarkdown;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // ---------------------------------------------------------
  // Fallback config (used until /api/config answers)
  // ---------------------------------------------------------

  const FALLBACK = {
    model: "",
    api_key_configured: true,
    levels: ["Beginner", "Intermediate", "Advanced"],
    default_mode: "Ask anything",
    modes: [
      { id: "learn", emoji: "📚", label: "Learn a Topic", name: "📚 Learn a Topic", description: "A short lesson, one example, then a practice question.", prompt: "Teach me Python [topic] at my current level. Start with a clear explanation, show a small example, then give me one practice question." },
      { id: "explain", emoji: "🔍", label: "Explain My Code", name: "🔍 Explain My Code", description: "Paste code and get a step-by-step walkthrough.", prompt: "Explain this Python code step by step. Tell me what each important part does and suggest one improvement if appropriate:\n\n```python\n# Paste your Python code here\n```" },
      { id: "debug", emoji: "🐞", label: "Debug My Code", name: "🐞 Debug My Code", description: "Find the cause of an error and the smallest safe fix.", prompt: "Help me debug this Python code. Identify the likely cause, show the smallest safe fix, explain why it works, and suggest how to avoid the error next time.\n\n```python\n# Paste code and traceback here\n```" },
      { id: "quiz", emoji: "🧠", label: "Quiz Me", name: "🧠 Quiz Me", description: "One question at a time, with an explanation after each answer.", prompt: "Quiz me on Python [topic] at my current level. Ask one question at a time, wait for my answer, then explain the answer before continuing." },
      { id: "practice", emoji: "🛠️", label: "Practice Challenge", name: "🛠️ Practice Challenge", description: "A small coding challenge with one hint.", prompt: "Give me a small, practical Python coding challenge for my current level. State the requirements clearly, provide one hint, and wait for my solution." },
    ],
    quick_prompts: [
      { label: "Variables", prompt: "Explain Python variables to a complete beginner." },
      { label: "Loops", prompt: "Teach me Python for loops with a simple example." },
      { label: "Functions", prompt: "What is a Python function and why do we use it?" },
      { label: "Decorators", prompt: "Explain Python decorators with an example." },
      { label: "GIL", prompt: "Explain Python's Global Interpreter Lock." },
      { label: "Debugging", prompt: "Help me understand how to debug Python errors." },
    ],
    defaults: { temperature: 0.2, max_tokens: 1024 },
    memory: { summary_every_turns: 5 },
  };

  const COMMANDS = [
    { cmd: "/clear", desc: "Clear this chat and its memory" },
    { cmd: "/new", desc: "Start a new chat" },
    { cmd: "/help", desc: "Show what PyLumo can do" },
  ];

  const ICON = {
    copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/></svg>',
    up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11v9H4v-9h3zM7 11l4-8a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 17.8 20H7"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 13V4h3v9h-3zM17 13l-4 8a2 2 0 0 1-3-2l1-5H5a2 2 0 0 1-2-2.3l1.2-6A2 2 0 0 1 6.2 4H17"/></svg>',
    again: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg>',
    trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  };

  // ---------------------------------------------------------
  // Storage
  // ---------------------------------------------------------

  const store = {
    get(k, fallback) {
      try { const v = localStorage.getItem(k); return v === null ? fallback : JSON.parse(v); }
      catch { return fallback; }
    },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or private */ } },
  };

  // ---------------------------------------------------------
  // Account (token and profile saved by login.html)
  // ---------------------------------------------------------

  const TOKEN_KEY = "pylumo.token";
  const USER_KEY = "pylumo.user";
  const token = () => { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; } };
  let user = store.get(USER_KEY, null);
  // Each account gets its own cache, so two people on one browser never mix.
  const CHATS_KEY = `pylumo.chats.${user?.id ?? "anon"}`;
  const ACTIVE_KEY = `pylumo.active.${user?.id ?? "anon"}`;

  function logout({ expired = false } = {}) {
    try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); } catch { /* ignore */ }
    location.replace(expired ? "login.html?expired=1" : "login.html");
  }

  const newId = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") :
    Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join(""));

  const blankChat = () => ({
    id: newId(), title: "", messages: [], summarized: 0, summary: "",
    feedback: {}, mode: "Ask anything", createdAt: Date.now(), updatedAt: Date.now(),
  });

  const state = {
    config: FALLBACK,
    chats: store.get(CHATS_KEY, []),
    activeId: store.get(ACTIVE_KEY, null),
    settings: Object.assign({ level: "Beginner", temperature: null, maxTokens: null, api: "" }, store.get("pylumo.settings", {})),
    server: "connecting",     // connecting | ok | nokey | down
    busy: false,
    pending: null,            // { kind: "send"|"edit", index, text }
    lastFailed: null,
    editing: null,            // message index being edited inline
    memoryWarning: null,
  };

  function chat() {
    let c = state.chats.find(x => x.id === state.activeId);
    if (!c) {
      c = state.chats.find(x => x.messages.length === 0) || blankChat();
      if (!state.chats.includes(c)) state.chats.unshift(c);
      state.activeId = c.id;
    }
    return c;
  }

  function save() {
    // Keep the newest 60 chats; drop empty ones that aren't active.
    state.chats = state.chats
      .filter(c => c.messages.length || c.id === state.activeId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 60);
    store.set(CHATS_KEY, state.chats);
    store.set(ACTIVE_KEY, state.activeId);
    scheduleSync();
  }
  const saveSettings = () => store.set("pylumo.settings", state.settings);

  const apiBase = () => (state.settings.api ||
    (location.protocol.startsWith("http") ? location.origin : "http://127.0.0.1:8000")).replace(/\/+$/, "");
  const temperature = () => state.settings.temperature ?? state.config.defaults.temperature;
  const maxTokens = () => state.settings.maxTokens ?? state.config.defaults.max_tokens;
  const batchTurns = () => state.config.memory?.summary_every_turns || 5;

  // ---------------------------------------------------------
  // API
  // ---------------------------------------------------------

  async function api(path, { method = "GET", body } = {}) {
    let res;
    try {
      const headers = { Authorization: `Bearer ${token()}` };
      if (body) headers["Content-Type"] = "application/json";
      res = await fetch(apiBase() + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      setServer("down");
      throw new Error(`Can't reach the PyLumo server at ${apiBase()}. Start it with: uvicorn api:app --reload`);
    }
    if (res.status === 401) {
      logout({ expired: true });
      throw new Error("Please log in again.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const d = data.error || data.detail;
      const msg = typeof d === "string" ? d
        : Array.isArray(d) ? d.map(x => x.msg).join("; ")
        : `The server returned an error (HTTP ${res.status}).`;
      const err = new Error(msg);
      err.category = data.category;
      throw err;
    }
    return data;
  }

  // ---------------------------------------------------------
  // Saving chats to the account
  // ---------------------------------------------------------

  const synced = new Map();   // chat id -> JSON last saved on the server
  let syncTimer = null;

  function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncChats, 700);
  }

  async function syncChats() {
    for (const c of state.chats) {
      if (!c.messages.length) continue;
      const json = JSON.stringify(c);
      if (synced.get(c.id) === json) continue;
      try {
        await api(`/api/conversations/${encodeURIComponent(c.id)}`, { method: "PUT", body: c });
        synced.set(c.id, json);
      } catch {
        return; // offline or server error: the next save() tries again
      }
    }
  }

  async function loadChats() {
    let server;
    try { server = (await api("/api/conversations")).chats; } catch { return; }
    const serverIds = new Set(server.map(c => c.id));
    for (const c of server) synced.set(c.id, JSON.stringify(c));

    // Chats saved in this browser before accounts existed: move them in once.
    const legacy = store.get("pylumo.chats", null);
    const moved = Array.isArray(legacy)
      ? legacy.filter(c => c && c.id && c.messages?.length && !serverIds.has(c.id))
          // their old memory files are gone, so memory starts over
          .map(c => ({ ...c, summarized: 0, summary: "" }))
      : [];
    try { localStorage.removeItem("pylumo.chats"); localStorage.removeItem("pylumo.active"); } catch { /* ignore */ }

    // Chats only this browser has (e.g. made while offline) are kept too.
    const localOnly = state.chats.filter(c => c.messages.length && !serverIds.has(c.id) && !moved.some(m => m.id === c.id));
    const blank = state.chats.filter(c => !c.messages.length);
    state.chats = [...blank, ...server.map(c => ({ ...blankChat(), ...c })), ...localOnly, ...moved];
    if (!state.chats.some(c => c.id === state.activeId)) state.activeId = null;
    if (!state.busy) { chat(); save(); renderAll(); }
    if (moved.length) toast(`Moved ${moved.length} chat${moved.length === 1 ? "" : "s"} from this browser into your account.`);
  }

  function paintAccount() {
    const name = user?.name || user?.email || "";
    $("#accountAvatar").textContent = (name.trim()[0] || "?").toUpperCase();
    $("#accountName").textContent = user?.name || "Your account";
    $("#accountEmail").textContent = user?.email || "";
  }
  $("#logoutBtn").addEventListener("click", () => {
    confirmBox("Log out of PyLumo?", "Your chats stay saved in your account.", () => logout());
    $("#confirmYes").textContent = "Log out";
  });

  async function connect() {
    setServer("connecting");
    try {
      const cfg = await api("/api/config");
      state.config = { ...FALLBACK, ...cfg };
      setServer(cfg.api_key_configured ? "ok" : "nokey");
    } catch {
      setServer("down");
    }
    renderAll();
  }

  function setServer(s) {
    state.server = s;
    const box = $(".status");
    box.dataset.state = { ok: "ok", nokey: "warn", down: "down" }[s] || "";
    $("#statusText").textContent = {
      connecting: "Connecting…",
      ok: `Connected${state.config.model ? `, ${state.config.model}` : ""}`,
      nokey: "Server is up, but GROQ_API_KEY is missing",
      down: "Server offline",
    }[s];
    $("#statusText").title = apiBase();
  }

  // ---------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------

  const thread = $("#thread");
  const scroller = $("#scroller");

  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "html") n.innerHTML = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
    return n;
  }

  function renderAll({ enter = null } = {}) {
    renderSidebar();
    renderTopbar();
    renderThread({ enter });
    renderComposer();
  }

  function renderTopbar() {
    const c = chat();
    $("#chatTitle").textContent = c.title || "New chat";
    const group = $("#levelGroup");
    group.replaceChildren(...state.config.levels.map(lv => el("button", {
      type: "button", role: "radio", "aria-checked": String(state.settings.level === lv),
      tabindex: state.settings.level === lv ? "0" : "-1",
      onclick: () => setLevel(lv),
    }, lv)));
  }

  function setLevel(lv) {
    state.settings.level = lv;
    saveSettings();
    renderTopbar();
    $(`#levelGroup [aria-checked="true"]`)?.focus();
  }
  $("#levelGroup").addEventListener("keydown", e => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    const lv = state.config.levels;
    const i = lv.indexOf(state.settings.level);
    setLevel(lv[(i + (e.key === "ArrowRight" ? 1 : -1) + lv.length) % lv.length]);
  });

  function renderSidebar() {
    const list = $("#historyList");
    const chats = state.chats.filter(c => c.messages.length);
    if (!chats.length) {
      list.replaceChildren(el("li", { class: "history-empty" }, "Your chats will appear here."));
    } else {
      list.replaceChildren(...chats.map(c => el("li", { class: `history-item${c.id === state.activeId ? " active" : ""}` },
        el("button", { class: "history-open", type: "button", "aria-current": c.id === state.activeId ? "page" : null, onclick: () => openChat(c.id) },
          el("span", { class: "t" }, c.title || "Untitled chat"),
          el("span", { class: "w" }, `${Math.floor(c.messages.length / 2)} ${Math.floor(c.messages.length / 2) === 1 ? "exchange" : "exchanges"}, ${ago(c.updatedAt)}`)),
        el("button", { class: "history-del", type: "button", html: ICON.trash, "aria-label": `Delete “${c.title || "Untitled chat"}”`, onclick: () => deleteChat(c) }),
      )));
    }
    renderMemory();
  }

  function renderMemory() {
    const c = chat();
    const n = batchTurns();
    const pending = Math.min(n, Math.floor((c.messages.length - c.summarized) / 2));
    const dots = $("#memoryDots");
    dots.replaceChildren(...Array.from({ length: n }, (_, i) => el("span", { class: i < pending ? "on" : "" })));
    dots.setAttribute("aria-label", `${pending} of ${n} exchanges collected before the next summary`);
    const summarizedTurns = c.summarized / 2;
    $("#memoryText").innerHTML = summarizedTurns
      ? `<strong>${summarizedTurns} exchanges</strong> condensed into memory. ${n - pending} more until the next summary.`
      : `PyLumo writes its first summary after <strong>${n} exchanges</strong>. ${n - pending} to go.`;
    $("#viewSummaryBtn").disabled = !c.summary;
    const w = $("#memoryWarning");
    w.hidden = !state.memoryWarning;
    w.textContent = state.memoryWarning || "";
  }

  function ago(t) {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    const d = Math.floor(s / 86400);
    return d === 1 ? "yesterday" : `${d} days ago`;
  }

  function viewMessages() {
    const c = chat();
    const msgs = c.messages.map((m, i) => ({ ...m, index: i }));
    const p = state.pending;
    if (!p) return msgs;
    if (p.kind === "send") return [...msgs, { role: "user", content: p.text, index: -1 }, { role: "thinking" }];
    // edit: swap in the new question and show thinking in place of its answer
    const out = msgs.slice();
    out[p.index] = { ...out[p.index], content: p.text };
    if (out[p.index + 1]?.role === "assistant") out[p.index + 1] = { role: "thinking" };
    else out.splice(p.index + 1, 0, { role: "thinking" });
    return out;
  }

  // ---------------------------------------------------------
  // Motion: small and purposeful, skipped for reduced motion.
  // ---------------------------------------------------------

  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const EASE = "cubic-bezier(.2, .8, .2, 1)";
  function animate(node, frames, options) {
    if (reduceMotion.matches || !node?.animate) return null;
    return node.animate(frames, { easing: EASE, fill: "backwards", ...options });
  }
  const riseIn = (node, delay = 0, distance = 8) => animate(node,
    [{ opacity: 0, transform: `translateY(${distance}px)` }, { opacity: 1, transform: "none" }],
    { duration: 300, delay });

  // "Thinking" text that changes if the wait gets long, so a slow answer
  // never looks like a frozen app.
  const THINKING_STEPS = [
    [0, "Thinking it through…"],
    [5000, "Working out a clear explanation…"],
    [14000, "Still working on it. Free AI models can be slow at busy times."],
  ];
  let thinkingTimer = null;
  function updateThinking() {
    const node = $(".thinking-text", thread);
    if (!node || !state.pendingSince) { clearInterval(thinkingTimer); thinkingTimer = null; return; }
    const waited = Date.now() - state.pendingSince;
    const text = THINKING_STEPS.filter(([after]) => waited >= after).at(-1)[1];
    const label = $(".thinking-label", node);
    if (label.textContent !== text) {
      label.textContent = text;
      animate(label, [{ opacity: 0 }, { opacity: 1 }], { duration: 400 });
    }
  }

  // New answers appear word by word, like someone writing them out. It is
  // only a display effect: the full answer has already arrived. Click the
  // answer (or press Esc) to show it all at once.
  let reveal = null;  // { timer, finish }

  function stopReveal() { reveal?.finish(); }

  function startReveal(prose, actions, text) {
    stopReveal();
    const tokens = text.match(/\S+\s*|\s+/g) || [text];
    if (reduceMotion.matches || tokens.length < 12) return;
    const q = $$(".msg-user", thread).at(-1);
    const target = Math.min(3200, 700 + tokens.length * 14);   // total time in ms
    const perTick = Math.max(1, Math.ceil(tokens.length / (target / 30)));
    let shown = 0;
    let follow = true;
    const stopFollow = () => { follow = false; };
    scroller.addEventListener("wheel", stopFollow, { once: true, passive: true });
    scroller.addEventListener("touchmove", stopFollow, { once: true, passive: true });
    const msg = prose.closest(".msg");
    msg.classList.add("revealing");

    const paint = () => {
      let partial = tokens.slice(0, shown).join("");
      // Close a half-written code block so it renders as code right away.
      if ((partial.match(/```/g) || []).length % 2) partial += "\n```";
      prose.innerHTML = MD.render(partial);
      if (follow && q) {
        // Follow the answer down, but stop once the question reaches the top.
        const qTop = q.offsetTop - thread.offsetTop + 8;
        scroller.scrollTop = Math.min(scroller.scrollHeight - scroller.clientHeight, qTop);
      }
    };
    const finish = () => {
      clearInterval(timer);
      reveal = null;
      prose.innerHTML = MD.render(text);
      msg.classList.remove("revealing");
      msg.removeEventListener("click", finish);
      scroller.removeEventListener("wheel", stopFollow);
      scroller.removeEventListener("touchmove", stopFollow);
    };
    const timer = setInterval(() => {
      shown = Math.min(tokens.length, shown + perTick);
      paint();
      if (shown >= tokens.length) finish();
    }, 30);
    msg.addEventListener("click", finish);
    reveal = { timer, finish };
    paint();
  }

  function renderThread({ scroll = true, enter = null } = {}) {
    stopReveal();
    const c = chat();
    const view = viewMessages();
    if (!view.length) {
      thread.replaceChildren(welcome());
      if (enter === "chat") {
        riseIn($(".welcome h2", thread)); riseIn($(".welcome .lead", thread), 40);
        $$(".mode-card", thread).forEach((card, i) => riseIn(card, 80 + i * 40));
        riseIn($(".chips", thread), 300);
      }
      return;
    }

    const lastAssistant = view.reduce((acc, m, i) => (m.role === "assistant" ? i : acc), -1);
    thread.replaceChildren(...view.map((m, vi) => {
      if (m.role === "thinking") {
        return el("div", { class: "msg msg-bot thinking", "aria-label": "PyLumo is thinking" },
          el("div", { class: "avatar" }, el("i")),
          el("div", { class: "thinking-text" },
            el("span", { class: "thinking-label" }, "Thinking it through…"),
            el("span", { class: "dots", "aria-hidden": "true" }, el("i"), el("i"), el("i"))));
      }
      if (m.role === "user") return userMessage(m, c);
      return botMessage(m, c, vi === lastAssistant && !state.pending);
    }));

    if (state.pending) {
      updateThinking();
      if (!thinkingTimer) thinkingTimer = setInterval(updateThinking, 1000);
    }
    if (enter === "send") {
      // Your question rises out of the question box; the lamp fades in under it.
      riseIn($$(".msg-user", thread).at(-1), 0, 16);
      riseIn($(".thinking", thread), 120);
    } else if (enter === "chat") {
      animate(thread, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 260 });
    } else if (enter === "answer") {
      const msg = $$(".msg-bot", thread).at(-1);
      const content = chat().messages.at(-1)?.content;
      if (msg && content && !state.pending) startReveal($(".prose", msg), $(".msg-actions", msg), content);
    }

    if (scroll === "answer") {
      // Show the start of a new answer, not its end.
      const q = $$(".msg-user", thread).at(-1);
      requestAnimationFrame(() => {
        if (q && thread.lastElementChild.offsetHeight > scroller.clientHeight * 0.6) {
          scroller.scrollTop = q.offsetTop - thread.offsetTop + 8;
        } else scroller.scrollTop = scroller.scrollHeight;
      });
    } else if (scroll) requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight; });
  }

  function userMessage(m, c) {
    const wrap = el("div", { class: "msg msg-user" });
    if (state.editing === m.index) {
      const ta = el("textarea", { "aria-label": "Edit your question" });
      ta.value = m.content;
      const submit = () => {
        const text = ta.value.trim();
        if (!text) { toast("Your edited question can't be empty.", "error"); return; }
        state.editing = null;
        ask(text, { editIndex: m.index });
      };
      ta.addEventListener("keydown", e => {
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
        if (e.key === "Escape") { state.editing = null; renderThread({ scroll: false }); }
      });
      wrap.append(el("div", { class: "edit-box" }, ta,
        el("div", { class: "edit-actions" },
          el("button", { class: "btn btn-ghost btn-small", type: "button", onclick: () => { state.editing = null; renderThread({ scroll: false }); } }, "Cancel"),
          el("button", { class: "btn btn-small", type: "button", onclick: submit }, "Send edit"))));
      requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
      return wrap;
    }
    wrap.append(el("div", { class: "bubble" }, m.content));
    if (m.index >= 0 && !state.pending) {
      const locked = m.index < c.summarized;
      wrap.append(el("div", { class: "msg-actions" },
        copyButton(m.content),
        el("button", {
          class: "act", type: "button", html: ICON.edit, disabled: locked || state.busy,
          "aria-label": locked ? "This question is already in memory, so it can't be edited" : "Edit question",
          title: locked ? "Already condensed into memory, so it can't be edited" : "Edit question",
          onclick: () => { state.editing = m.index; renderThread({ scroll: false }); },
        })));
    }
    return wrap;
  }

  function botMessage(m, c, isLast) {
    const prose = el("div", { class: "prose", html: MD.render(m.content) });
    const fb = c.feedback[m.index];
    const actions = el("div", { class: "msg-actions" },
      copyButton(m.content),
      el("button", { class: "act", type: "button", html: ICON.up, "aria-pressed": String(fb === "good"), "aria-label": "Good answer", title: "Good answer", onclick: () => setFeedback(m.index, "good") }),
      el("button", { class: "act", type: "button", html: ICON.down, "aria-pressed": String(fb === "bad"), "aria-label": "Bad answer", title: "Bad answer", onclick: () => setFeedback(m.index, "bad") }),
      isLast && m.index - 1 >= c.summarized
        ? el("button", { class: "act", type: "button", html: `${ICON.again}<span>Ask again</span>`, title: "Get a new answer to the same question", onclick: () => ask(c.messages[m.index - 1].content, { editIndex: m.index - 1 }) })
        : null,
      fb ? el("span", { class: "feedback-note" }, fb === "good" ? "Thanks, marked as helpful." : "Thanks, marked as not helpful.") : null,
    );
    return el("div", { class: `msg msg-bot${isLast ? " last" : ""}` },
      el("div", { class: "avatar", "aria-hidden": "true" }, el("i")),
      el("div", {}, prose, actions));
  }

  function copyButton(text) {
    const b = el("button", { class: "act", type: "button", html: ICON.copy, "aria-label": "Copy message", title: "Copy" });
    b.addEventListener("click", async () => {
      await copy(text);
      b.innerHTML = ICON.check;
      setTimeout(() => { b.innerHTML = ICON.copy; }, 1200);
    });
    return b;
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const a = el("textarea", { style: "position:fixed;opacity:0" }); a.value = text;
      document.body.append(a); a.select(); document.execCommand("copy"); a.remove();
    }
  }

  function setFeedback(index, value) {
    const c = chat();
    c.feedback[index] = c.feedback[index] === value ? undefined : value;
    save();
    renderThread({ scroll: false });
  }

  // Copy buttons inside rendered code blocks
  thread.addEventListener("click", async e => {
    const btn = e.target.closest("[data-copy]");
    if (!btn) return;
    await copy(btn.closest(".code").querySelector("code").textContent);
    btn.textContent = "Copied";
    setTimeout(() => { btn.textContent = "Copy"; }, 1200);
  });

  function welcome() {
    const cfg = state.config;
    const setup = state.server === "down"
      ? el("div", { class: "setup-card" },
          el("h3", {}, "The PyLumo server isn't running"),
          el("p", {}, `Tried ${apiBase()}. From the project folder, run:`),
          el("div", { class: "prose", html: MD.render("```bash\nuvicorn api:app --reload\n```") }),
          el("button", { class: "btn btn-small", type: "button", onclick: connect }, "Try again"))
      : state.server === "nokey"
        ? el("div", { class: "setup-card" },
            el("h3", {}, "Add your Groq API key"),
            el("p", {}, "Put GROQ_API_KEY in the .env file next to api.py, then restart the server. You can get a free key at console.groq.com."),
            el("button", { class: "btn btn-small", type: "button", onclick: connect }, "Check again"))
        : null;

    return el("section", { class: "welcome" },
      setup,
      el("h2", {}, "What do you want to learn in Python today?"),
      el("p", { class: "lead" }, `PyLumo teaches at the ${state.settings.level.toLowerCase()} level you picked above. Choose a way to start, or just ask.`),
      el("div", { class: "modes" }, ...cfg.modes.map(m =>
        el("button", { class: "mode-card", type: "button", onclick: () => useMode(m) },
          el("span", { class: "e", "aria-hidden": "true" }, m.emoji),
          el("span", { class: "l" }, m.label),
          el("span", { class: "d" }, m.description)))),
      el("p", { class: "topics-label" }, "Or try a topic"),
      el("div", { class: "chips" }, ...cfg.quick_prompts.map(q =>
        el("button", { class: "chip", type: "button", onclick: () => ask(q.prompt) }, q.label))),
    );
  }

  // ---------------------------------------------------------
  // Asking
  // ---------------------------------------------------------

  async function ask(text, { editIndex = null } = {}) {
    text = text.trim();
    if (!text || state.busy) return;
    if (editIndex == null && text.startsWith("/")) return runCommand(text);

    const c = chat();
    const base = editIndex == null ? c.messages : c.messages.slice(0, editIndex);
    const messages = [...base, { role: "user", content: text }];

    state.busy = true;
    state.lastFailed = null;
    hideError();
    state.pending = editIndex == null ? { kind: "send", text } : { kind: "edit", index: editIndex, text };
    state.pendingSince = Date.now();
    renderThread({ enter: editIndex == null ? "send" : null });
    renderComposer();

    try {
      const res = await api("/api/chat", {
        method: "POST",
        body: {
          conversation_id: c.id,
          messages,
          summarized_messages: c.summarized,
          level: state.settings.level,
          mode: c.mode,
          temperature: temperature(),
          max_tokens: maxTokens(),
        },
      });
      if (state.server !== "ok") setServer("ok");

      const reply = { role: "assistant", content: res.reply };
      if (editIndex == null) {
        c.messages.push({ role: "user", content: text }, reply);
      } else {
        c.messages[editIndex] = { role: "user", content: text };
        if (c.messages[editIndex + 1]?.role === "assistant") c.messages[editIndex + 1] = reply;
        else c.messages.splice(editIndex + 1, 0, reply);
        delete c.feedback[editIndex + 1];
      }
      const grew = res.memory.summarized_messages > c.summarized;
      c.summarized = res.memory.summarized_messages;
      c.summary = res.memory.summary;
      state.memoryWarning = res.memory_warning || null;
      if (!c.title) c.title = titleFrom(c.messages[0].content);
      c.updatedAt = Date.now();
      save();
      state.pending = null;
      state.pendingSince = null;
      state.busy = false;
      renderSidebar(); renderTopbar(); renderComposer();
      const answerIsLast = editIndex == null || editIndex + 1 === c.messages.length - 1;
      renderThread({ scroll: editIndex == null ? "answer" : false, enter: answerIsLast ? "answer" : null });
      if (grew) {
        const dots = $("#memoryDots");
        dots.classList.remove("flash"); void dots.offsetWidth; dots.classList.add("flash");
        toast("Memory updated: the last five exchanges were condensed.");
      }
    } catch (err) {
      state.pending = null;
      state.pendingSince = null;
      state.busy = false;
      state.lastFailed = { text, editIndex };
      if (err.category === "memory") state.memoryWarning = err.message;
      renderAll();
      showError(err.message);
      // Keep a failed new question in the box so nothing typed is lost.
      if (editIndex == null && !input.value.trim()) { input.value = text; autoGrow(); renderComposer(); }
    }
  }

  function titleFrom(text) {
    const clean = text.replace(/```[\s\S]*?```/g, " code ").replace(/[#*_`>\[\]]/g, "").replace(/\s+/g, " ").trim();
    return clean.length > 52 ? `${clean.slice(0, 50).replace(/\s+\S*$/, "")}…` : clean || "Code question";
  }

  async function runCommand(raw) {
    const cmd = raw.split(/\s/)[0].toLowerCase();
    input.value = ""; autoGrow(); renderComposer(); closeSlash();
    if (cmd === "/new") return newChat();
    if (cmd === "/clear") {
      const c = chat();
      await forgetMemory(c.id);
      Object.assign(c, { messages: [], summarized: 0, summary: "", feedback: {}, title: "", id: newId(), updatedAt: Date.now() });
      state.activeId = c.id;
      state.memoryWarning = null;
      save(); renderAll();
      toast("Conversation and memory cleared.");
      return;
    }
    if (cmd === "/help") {
      toast("Pick a learning mode below the question box, paste code to get it explained or debugged, or type /clear to start fresh.");
      return;
    }
    toast(`Unknown command ${cmd}. Try /clear, /new or /help.`, "error");
  }

  async function forgetMemory(id) {
    clearTimeout(syncTimer);
    synced.delete(id);
    try { await api(`/api/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }); } catch { /* offline: nothing to delete */ }
  }

  // ---------------------------------------------------------
  // Chats
  // ---------------------------------------------------------

  function newChat() {
    if (state.busy) return;
    const empty = state.chats.find(c => !c.messages.length);
    const c = empty || blankChat();
    if (!empty) state.chats.unshift(c);
    state.activeId = c.id;
    state.editing = null; state.memoryWarning = null;
    hideError(); save(); renderAll({ enter: "chat" }); closeSide();
    input.focus();
  }

  function openChat(id) {
    if (state.busy) return;
    const switching = id !== state.activeId;
    state.activeId = id;
    state.editing = null; state.memoryWarning = null;
    hideError(); save(); renderAll({ enter: switching ? "chat" : null }); closeSide();
  }

  function deleteChat(c) {
    confirmBox(`Delete “${c.title || "Untitled chat"}”?`, "This removes the chat and its memory from your account.", async () => {
      state.chats = state.chats.filter(x => x !== c);
      await forgetMemory(c.id);
      if (state.activeId === c.id) state.activeId = null;
      save(); renderAll();
      toast("Chat deleted.");
    });
  }

  // ---------------------------------------------------------
  // Composer
  // ---------------------------------------------------------

  const input = $("#composerInput");
  const sendBtn = $("#sendBtn");

  function autoGrow() {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, window.innerHeight * 0.4)}px`;
  }

  function renderComposer() {
    sendBtn.disabled = state.busy || !input.value.trim();
    const c = chat();
    const mode = state.config.modes.find(m => m.name === c.mode);
    $("#modeLabel").textContent = mode ? `${mode.emoji} ${mode.label}` : "Ask anything";
  }

  input.addEventListener("input", () => { autoGrow(); renderComposer(); updateSlash(); });
  input.addEventListener("keydown", e => {
    if (!$("#slashMenu").hidden && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) return slashKeys(e);
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  $("#composer").addEventListener("submit", e => { e.preventDefault(); submit(); });

  function submit() {
    const text = input.value.trim();
    if (!text || state.busy) return;
    if (/\[topic\]/i.test(text)) {
      selectPlaceholder();
      toast("Replace [topic] with what you want to learn first.");
      return;
    }
    input.value = ""; autoGrow(); renderComposer();
    ask(text);
  }

  function selectPlaceholder() {
    const v = input.value;
    let i = v.search(/\[topic\]/i), len = 7;
    if (i < 0) { i = v.search(/# Paste[^\n]*/); len = (v.match(/# Paste[^\n]*/) || [""])[0].length; }
    input.focus();
    if (i >= 0) input.setSelectionRange(i, i + len);
  }

  // Learning modes
  const modeBtn = $("#modeBtn");
  const modeMenu = $("#modeMenu");

  function useMode(m) {
    const c = chat();
    c.mode = m ? m.name : "Ask anything";
    save();
    closeModeMenu();
    if (m) {
      input.value = m.prompt;
      autoGrow();
      selectPlaceholder();
    } else input.focus();
    renderComposer();
  }

  function openModeMenu() {
    const c = chat();
    const items = [{ name: "Ask anything", emoji: "💬", label: "Ask anything", description: "No template. Just type your question." }, ...state.config.modes];
    modeMenu.replaceChildren(...items.map(m => el("button", {
      class: "menu-item", type: "button", role: "menuitemradio", "aria-checked": String(c.mode === m.name),
      onclick: () => useMode(m.name === "Ask anything" ? null : m),
    }, el("span", { class: "e", "aria-hidden": "true" }, m.emoji), el("span", { class: "l" }, m.label), el("span", { class: "d" }, m.description))));
    modeMenu.hidden = false;
    modeBtn.setAttribute("aria-expanded", "true");
    $(".menu-item[aria-checked='true']", modeMenu)?.focus();
  }
  function closeModeMenu() { modeMenu.hidden = true; modeBtn.setAttribute("aria-expanded", "false"); }
  modeBtn.addEventListener("click", () => (modeMenu.hidden ? openModeMenu() : closeModeMenu()));
  modeMenu.addEventListener("keydown", e => {
    const items = $$(".menu-item", modeMenu);
    const i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    if (e.key === "Escape") { closeModeMenu(); modeBtn.focus(); }
  });
  document.addEventListener("click", e => {
    if (!modeMenu.hidden && !e.target.closest(".mode-wrap")) closeModeMenu();
    if (!$("#slashMenu").hidden && !e.target.closest(".composer")) closeSlash();
  });

  // Slash command menu
  let slashIndex = 0;
  function updateSlash() {
    const v = input.value;
    const menu = $("#slashMenu");
    if (!/^\/\w*$/.test(v)) { closeSlash(); return; }
    const matches = COMMANDS.filter(c => c.cmd.startsWith(v.toLowerCase()));
    if (!matches.length) { closeSlash(); return; }
    slashIndex = Math.min(slashIndex, matches.length - 1);
    menu.replaceChildren(...matches.map((c, i) => el("button", {
      class: `menu-item${i === slashIndex ? " active" : ""}`, type: "button", role: "option", "aria-selected": String(i === slashIndex),
      onclick: () => runCommand(c.cmd),
    }, el("span", { class: "e", "aria-hidden": "true" }, "/"), el("span", { class: "l" }, c.cmd), el("span", { class: "d" }, c.desc))));
    menu.hidden = false;
  }
  function closeSlash() { $("#slashMenu").hidden = true; slashIndex = 0; }
  function slashKeys(e) {
    const items = $$("#slashMenu .menu-item");
    if (e.key === "Escape") { closeSlash(); return; }
    e.preventDefault();
    if (e.key === "ArrowDown") slashIndex = (slashIndex + 1) % items.length;
    else if (e.key === "ArrowUp") slashIndex = (slashIndex - 1 + items.length) % items.length;
    else { items[slashIndex]?.click(); return; }
    updateSlash();
  }

  // ---------------------------------------------------------
  // Error bar
  // ---------------------------------------------------------

  function showError(msg) {
    $("#errorText").textContent = msg;
    $("#errorBar").hidden = false;
    $("#retryBtn").hidden = !state.lastFailed;
  }
  function hideError() { $("#errorBar").hidden = true; }
  $("#errorClose").addEventListener("click", hideError);
  $("#retryBtn").addEventListener("click", () => {
    const f = state.lastFailed;
    if (!f) return;
    if (f.editIndex == null && input.value.trim() === f.text) { input.value = ""; autoGrow(); }
    ask(f.text, { editIndex: f.editIndex });
  });

  // ---------------------------------------------------------
  // Dialogs
  // ---------------------------------------------------------

  const settingsDialog = $("#settingsDialog");
  $("#settingsBtn").addEventListener("click", () => {
    $("#tempInput").value = temperature();
    $("#tokensInput").value = maxTokens();
    $("#apiInput").value = state.settings.api;
    $("#apiInput").placeholder = location.protocol.startsWith("http") ? location.origin : "http://127.0.0.1:8000";
    $("#modelLine").textContent = state.config.model ? `Model: ${state.config.model}` : "";
    paintOutputs();
    settingsDialog.showModal();
  });
  const paintOutputs = () => {
    $("#tempOut").textContent = Number($("#tempInput").value).toFixed(1);
    $("#tokensOut").textContent = $("#tokensInput").value;
  };
  $("#tempInput").addEventListener("input", paintOutputs);
  $("#tokensInput").addEventListener("input", paintOutputs);
  $("#settingsCancel").addEventListener("click", () => settingsDialog.close());
  $("#settingsForm").addEventListener("submit", e => {
    e.preventDefault();
    const api = $("#apiInput").value.trim();
    if (api && !/^https?:\/\//i.test(api)) { toast("Use a full address, like http://127.0.0.1:8000", "error"); return; }
    const changedServer = api !== state.settings.api;
    state.settings.temperature = Number($("#tempInput").value);
    state.settings.maxTokens = Number($("#tokensInput").value);
    state.settings.api = api;
    saveSettings();
    settingsDialog.close();
    toast("Settings saved.");
    if (changedServer) connect();
  });

  const summaryDialog = $("#summaryDialog");
  $("#viewSummaryBtn").addEventListener("click", () => {
    const s = chat().summary;
    $("#summaryBox").innerHTML = s ? `<div class="prose">${MD.render(s)}</div>` : '<p class="empty">No summary yet.</p>';
    summaryDialog.showModal();
  });
  $("#summaryClose").addEventListener("click", () => summaryDialog.close());

  const confirmDialog = $("#confirmDialog");
  let confirmAction = null;
  function confirmBox(title, text, action) {
    $("#confirmTitle").textContent = title;
    $("#confirmText").textContent = text;
    confirmAction = action;
    $("#confirmYes").textContent = "Delete";
    confirmDialog.showModal();
    $("#confirmNo").focus();
  }
  $("#confirmNo").addEventListener("click", () => confirmDialog.close());
  $("#confirmYes").addEventListener("click", async () => { confirmDialog.close(); await confirmAction?.(); });

  $$(".dialog").forEach(d => d.addEventListener("click", e => {
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
  }));

  // ---------------------------------------------------------
  // Sidebar (mobile drawer), theme, toasts, shortcuts
  // ---------------------------------------------------------

  const side = $("#side");
  function openSide() { side.classList.add("open"); $("#scrim").hidden = false; $("#newChatBtn").focus(); }
  function closeSide() { side.classList.remove("open"); $("#scrim").hidden = true; }
  $("#menuBtn").addEventListener("click", openSide);
  $("#sideClose").addEventListener("click", closeSide);
  $("#scrim").addEventListener("click", closeSide);
  $("#newChatBtn").addEventListener("click", newChat);

  const themeBtn = $("#themeBtn");
  const theme = () => document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const paintTheme = () => { themeBtn.innerHTML = theme() === "dark" ? ICON.sun : ICON.moon; };
  themeBtn.addEventListener("click", () => {
    const next = theme() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("pylumo.theme", next); } catch { /* ignore */ }
    paintTheme();
  });
  if (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches) document.documentElement.dataset.theme = "dark";
  paintTheme();

  function toast(msg, kind = "") {
    const t = el("div", { class: `toast ${kind}`, role: kind === "error" ? "alert" : "status" }, msg);
    $("#toasts").append(t);
    setTimeout(() => t.remove(), kind === "error" ? 5000 : 3200);
  }

  document.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); newChat(); }
    if (e.key === "Escape" && side.classList.contains("open")) closeSide();
    else if (e.key === "Escape" && reveal) stopReveal();
  });

  // ---------------------------------------------------------
  // Start
  // ---------------------------------------------------------

  chat();
  save();
  paintAccount();
  renderAll({ enter: "chat" });
  connect();
  loadChats();
  api("/api/auth/me").then(u => {
    user = u;
    store.set(USER_KEY, u);
    paintAccount();
  }).catch(() => { /* api() already handled 401 / offline */ });
  input.focus();
})();
