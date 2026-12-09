/* =========================================================
   Login / sign-up page.
   Talks to the API's /auth routes, saves the access token in
   localStorage, then sends the user to the app.
   Settings come from data-* attributes on <body>.
   ========================================================= */
(() => {
  "use strict";

  const cfg = document.body.dataset;
  const $ = sel => document.querySelector(sel);

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };

  // An address the user typed in the app's settings (plain text or JSON).
  function savedApi() {
    const raw = store.get(cfg.apiKey);
    if (!raw) return "";
    try {
      const v = JSON.parse(raw);
      return typeof v === "string" ? v : (v && v.api) || "";
    } catch { return raw; }
  }

  // Same rule as the app: if the API serves this page, talk to that host.
  function apiBase() {
    const servedByApi = location.protocol.startsWith("http")
      && location.pathname.startsWith(cfg.servedUnder || "/");
    const saved = savedApi();
    return (saved || (servedByApi ? location.origin : cfg.apiDefault)).replace(/\/+$/, "");
  }

  const API = apiBase();
  const AUTH = API + cfg.authPath;

  // Already logged in? Check the token is still good, then skip this page.
  const existing = store.get(cfg.tokenKey);
  if (existing) {
    fetch(AUTH + "/me", { headers: { Authorization: `Bearer ${existing}` } })
      .then(r => { if (r.ok) location.replace(cfg.home); else store.del(cfg.tokenKey); })
      .catch(() => {});
  }

  // ---------------------------------------------------------
  // Log in / sign up switch
  // ---------------------------------------------------------

  let mode = new URLSearchParams(location.search).get("mode") === "signup" ? "signup" : "login";

  const TEXT = {
    login: {
      title: "Welcome back", sub: "Log in to pick up where you left off.",
      submit: "Log in", switch: ["New here?", "Create an account", "signup"],
      pwAuto: "current-password",
    },
    signup: {
      title: "Create your account", sub: "It takes a few seconds, and it's free.",
      submit: "Create account", switch: ["Already have an account?", "Log in", "login"],
      pwAuto: "new-password",
    },
  };

  function setMode(next) {
    mode = next;
    const t = TEXT[mode];
    $("#authTitle").textContent = t.title;
    $("#authSub").textContent = t.sub;
    $("#authSubmit").textContent = t.submit;
    $("#nameField").hidden = mode !== "signup";
    $("#pwHint").hidden = mode !== "signup";
    $("#password").autocomplete = t.pwAuto;
    document.querySelectorAll(".auth-tabs [data-mode]").forEach(tab =>
      tab.setAttribute("aria-selected", String(tab.dataset.mode === mode)));
    const sw = $("#authSwitch");
    sw.replaceChildren(document.createTextNode(t.switch[0] + " "));
    const b = document.createElement("button");
    b.type = "button"; b.className = "link-btn"; b.dataset.mode = t.switch[2]; b.textContent = t.switch[1];
    sw.append(b);
    showError("");
    renderGoogleButton();
  }

  document.addEventListener("click", e => {
    const target = e.target.closest("[data-mode]");
    if (target && target.tagName === "BUTTON") { setMode(target.dataset.mode); $("#email").focus(); }
  });

  $("#pwToggle").addEventListener("click", () => {
    const input = $("#password");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    $("#pwToggle").textContent = show ? "Hide" : "Show";
    $("#pwToggle").setAttribute("aria-pressed", String(show));
    $("#pwToggle").setAttribute("aria-label", show ? "Hide password" : "Show password");
  });

  // ---------------------------------------------------------
  // Talking to the API
  // ---------------------------------------------------------

  function showError(msg) { $("#authError").textContent = msg; }

  async function post(path, body) {
    let res;
    try {
      res = await fetch(AUTH + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error(`Can't reach the server at ${API}.`);
    }
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const d = data && (data.detail ?? data.error);
      throw new Error(typeof d === "string" ? d
        : Array.isArray(d) ? d.map(x => x.msg).join("; ")
        : `Something went wrong (HTTP ${res.status}).`);
    }
    return data;
  }

  function finish(data) {
    store.set(cfg.tokenKey, data.access_token);
    store.set(cfg.userKey, JSON.stringify(data.user));
    location.replace(cfg.home);
  }

  function busy(on) {
    const b = $("#authSubmit");
    b.disabled = on;
    b.textContent = on ? (mode === "signup" ? "Creating account…" : "Logging in…") : TEXT[mode].submit;
  }

  $("#authForm").addEventListener("submit", async e => {
    e.preventDefault();
    const email = $("#email").value.trim();
    const password = $("#password").value;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { showError("Please enter a valid email address."); $("#email").focus(); return; }
    if (mode === "signup" && password.length < 8) { showError("Password must be at least 8 characters."); $("#password").focus(); return; }
    if (!password) { showError("Please enter your password."); $("#password").focus(); return; }

    showError("");
    busy(true);
    try {
      const body = mode === "signup"
        ? { name: $("#name").value.trim(), email, password }
        : { email, password };
      finish(await post(mode === "signup" ? "/signup" : "/login", body));
    } catch (err) {
      showError(err.message);
      busy(false);
    }
  });

  // ---------------------------------------------------------
  // Google sign-in (only shown if the server has a client id)
  // ---------------------------------------------------------

  let googleClientId = null;

  function renderGoogleButton() {
    if (!googleClientId || !window.google?.accounts?.id) return;
    const holder = $("#googleButton");
    holder.replaceChildren();
    const dark = document.documentElement.dataset.theme === "dark";
    google.accounts.id.renderButton(holder, {
      type: "standard", theme: dark ? "filled_black" : "outline", size: "large",
      text: mode === "signup" ? "signup_with" : "continue_with",
      shape: "pill", logo_alignment: "left",
      width: Math.min(holder.clientWidth || 360, 400),
    });
  }

  function startGoogle() {
    if (!googleClientId) return;
    if (!window.google?.accounts?.id) { setTimeout(startGoogle, 150); return; }
    google.accounts.id.initialize({
      client_id: googleClientId,
      callback: async ({ credential }) => {
        showError("");
        try { finish(await post("/google", { credential })); }
        catch (err) { showError(err.message); }
      },
    });
    $("#googleArea").hidden = false;
    renderGoogleButton();
  }

  fetch(AUTH + "/config")
    .then(r => r.ok ? r.json() : {})
    .then(c => { googleClientId = c.google_client_id || null; startGoogle(); })
    .catch(() => showError(`Can't reach the server at ${API}.`));

  // ---------------------------------------------------------
  // Start
  // ---------------------------------------------------------

  if (new URLSearchParams(location.search).has("expired")) {
    setMode(mode);
    showError("Your session ended. Please log in again.");
  } else {
    setMode(mode);
  }
  $("#email").focus();
})();
