/* =========================================================
   Login / sign-up / forgot-password page.
   Talks to the API's auth routes, saves the access token in
   localStorage, then sends the user to the app.
   Settings come from data-* attributes on <body>.

   Screens ("modes"):
     login   email + password
     signup  name + email + password
     forgot  email only; the server emails a reset link
     reset   new password; opened from that link (?reset=<token>)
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

  // The reset link carries a one-time token. Read it, then hide it from the
  // address bar so it doesn't linger in history or get shared by accident.
  const params = new URLSearchParams(location.search);
  const resetToken = params.get("reset");
  if (resetToken) history.replaceState(null, "", location.pathname);

  // Already logged in? Check the token is still good, then skip this page.
  const existing = store.get(cfg.tokenKey);
  if (existing && !resetToken) {
    fetch(AUTH + "/me", { headers: { Authorization: `Bearer ${existing}` } })
      .then(r => { if (r.ok) location.replace(cfg.home); else store.del(cfg.tokenKey); })
      .catch(() => {});
  }

  // ---------------------------------------------------------
  // Screens
  // ---------------------------------------------------------

  const TEXT = {
    login: {
      title: "Welcome back", sub: "Log in to pick up where you left off.",
      submit: "Log in", busy: "Logging in…",
      switch: ["New here?", "Create an account", "signup"],
    },
    signup: {
      title: "Create your account", sub: "It takes a few seconds, and it's free.",
      submit: "Create account", busy: "Creating account…",
      switch: ["Already have an account?", "Log in", "login"],
    },
    forgot: {
      title: "Forgot your password?", sub: "Enter your email and we'll send you a link to choose a new one.",
      submit: "Send reset link", busy: "Sending…",
      switch: ["Remembered it?", "Back to log in", "login"],
    },
    reset: {
      title: "Choose a new password", sub: "After this, you'll be logged in here and logged out everywhere else.",
      submit: "Save new password", busy: "Saving…",
      switch: ["Changed your mind?", "Back to log in", "login"],
    },
  };

  let mode = resetToken ? "reset" : params.get("mode") === "signup" ? "signup" : "login";
  let googleClientId = null;
  let googleReady = false;

  function setMode(next) {
    mode = next;
    const t = TEXT[mode];
    const tabbed = mode === "login" || mode === "signup";
    $("#authTitle").textContent = t.title;
    $("#authSub").textContent = t.sub;
    $("#authSubmit").textContent = t.submit;
    $("#authSubmit").disabled = false;

    $(".auth-tabs").hidden = !tabbed;
    $("#nameField").hidden = mode !== "signup";
    $("#emailField").hidden = mode === "reset";
    $("#passwordField").hidden = mode === "forgot";
    $("#forgotRow").hidden = mode !== "login";
    $("#pwHint").hidden = !(mode === "signup" || mode === "reset");
    $("#pwLabel").textContent = mode === "reset" ? "New password" : "Password";
    $("#password").autocomplete = mode === "login" ? "current-password" : "new-password";
    $("#authForm").hidden = false;
    $("#authDone").hidden = true;

    document.querySelectorAll(".auth-tabs [data-mode]").forEach(tab =>
      tab.setAttribute("aria-selected", String(tab.dataset.mode === mode)));

    const sw = $("#authSwitch");
    sw.replaceChildren(document.createTextNode(t.switch[0] + " "));
    const b = document.createElement("button");
    b.type = "button"; b.className = "link-btn"; b.dataset.mode = t.switch[2]; b.textContent = t.switch[1];
    sw.append(b);

    showError("");
    $("#googleArea").hidden = !(googleReady && tabbed);
    renderGoogleButton();
  }

  function focusFirst() {
    const first = mode === "signup" ? "#name" : mode === "reset" ? "#password" : "#email";
    $(first).focus();
  }

  document.addEventListener("click", e => {
    const target = e.target.closest("button[data-mode]");
    if (!target) return;
    setMode(target.dataset.mode);
    focusFirst();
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
    b.textContent = on ? TEXT[mode].busy : TEXT[mode].submit;
  }

  function showDone(message) {
    $("#authForm").hidden = true;
    $("#googleArea").hidden = true;
    $("#authDoneText").textContent = message;
    $("#authDone").hidden = false;
  }

  $("#authForm").addEventListener("submit", async e => {
    e.preventDefault();
    const email = $("#email").value.trim();
    const password = $("#password").value;

    if (mode !== "reset" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      showError("Please enter a valid email address."); $("#email").focus(); return;
    }
    if (mode !== "forgot") {
      if (!password) { showError("Please enter your password."); $("#password").focus(); return; }
      if ((mode === "signup" || mode === "reset") && password.length < 8) {
        showError("Password must be at least 8 characters."); $("#password").focus(); return;
      }
    }

    showError("");
    busy(true);
    try {
      if (mode === "signup") finish(await post("/signup", { name: $("#name").value.trim(), email, password }));
      else if (mode === "login") finish(await post("/login", { email, password }));
      else if (mode === "reset") finish(await post("/reset-password", { token: resetToken, password }));
      else showDone((await post("/forgot-password", { email })).message);
    } catch (err) {
      showError(err.message);
      busy(false);
    }
  });

  // ---------------------------------------------------------
  // Google sign-in (only shown if the server has a client id)
  // ---------------------------------------------------------

  function renderGoogleButton() {
    if (!googleReady || $("#googleArea").hidden) return;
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
    googleReady = true;
    $("#googleArea").hidden = !(mode === "login" || mode === "signup");
    renderGoogleButton();
  }

  fetch(AUTH + "/config")
    .then(r => r.ok ? r.json() : {})
    .then(c => { googleClientId = c.google_client_id || null; startGoogle(); })
    .catch(() => showError(`Can't reach the server at ${API}.`));

  // ---------------------------------------------------------
  // Start
  // ---------------------------------------------------------

  setMode(mode);
  if (params.has("expired")) showError("Your session ended. Please log in again.");
  focusFirst();
})();
