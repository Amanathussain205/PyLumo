/* =========================================================
   PyLumo landing page: entrance motion, parallax, and the
   little live demos. No libraries. Everything is skipped for
   people who ask their system for reduced motion.
   ========================================================= */
(() => {
  "use strict";

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---------------------------------------------------------
  // Already logged in? Point the buttons straight at the app.
  // ---------------------------------------------------------

  let loggedIn = false;
  try { loggedIn = !!localStorage.getItem("pylumo.token"); } catch { /* private mode */ }
  if (loggedIn) {
    $$("[data-cta]").forEach(a => {
      a.href = "./";
      const roll = $(".roll", a);
      if (roll) { roll.textContent = "Open PyLumo"; roll.dataset.text = "Open PyLumo"; }
      else a.textContent = "Open PyLumo";
    });
    $$("[data-guest]").forEach(a => { a.hidden = true; });
  }

  // ---------------------------------------------------------
  // Navigation turns to glass once you scroll
  // ---------------------------------------------------------

  const nav = $("#nav");
  const paintNav = () => nav.classList.toggle("scrolled", scrollY > 24);
  paintNav();

  // ---------------------------------------------------------
  // Fade-up entrances as sections come into view
  // ---------------------------------------------------------

  const reveals = $$(".reveal");
  if (reduce || !("IntersectionObserver" in window)) {
    reveals.forEach(n => n.classList.add("in"));
  } else {
    const io = new IntersectionObserver(entries => {
      entries.forEach(e => {
        if (!e.isIntersecting) return;
        e.target.classList.add("in");
        io.unobserve(e.target);
      });
    }, { threshold: 0.2, rootMargin: "0px 0px -6% 0px" });
    reveals.forEach(n => io.observe(n));
  }

  // ---------------------------------------------------------
  // Parallax: the preview drifts up, the hills in front move
  // faster, so the scene has depth (as in the original design).
  // ---------------------------------------------------------

  const mock = $("#mockWrap");
  const hills = $("#hills");
  const hero = $(".hero");
  const wide = matchMedia("(min-width: 821px)");
  let ticking = false;

  function parallax() {
    ticking = false;
    paintNav();
    if (reduce || !wide.matches) {
      mock.style.transform = hills.style.transform = "";
      return;
    }
    const y = Math.min(scrollY, hero.offsetHeight);
    mock.style.transform = `translate3d(0, ${(-y * 0.18).toFixed(1)}px, 0)`;
    hills.style.transform = `translate3d(0, ${(-y * 0.3).toFixed(1)}px, 0)`;
  }
  addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(parallax); } }, { passive: true });
  wide.addEventListener?.("change", parallax);
  parallax();

  // ---------------------------------------------------------
  // The chat in the preview plays out once
  // ---------------------------------------------------------

  const msgs = $$("#mockMsgs .m, #mockCode");
  const answer = $("#mockAnswer");
  const answerText = answer.dataset.text;

  function playChat() {
    if (reduce) {
      answer.textContent = answerText;
      msgs.forEach(m => m.classList.add("in"));
      return;
    }
    const show = (node, at) => setTimeout(() => node.classList.add("in"), at);
    show(msgs[0], 300);
    show(msgs[1], 1100);
    // The answer writes itself out, like in the app.
    setTimeout(() => {
      answer.classList.add("in");
      const words = answerText.split(" ");
      let i = 0;
      const t = setInterval(() => {
        answer.textContent = words.slice(0, ++i).join(" ");
        if (i >= words.length) { clearInterval(t); $("#mockCode").classList.add("in"); }
      }, 55);
    }, 2000);
  }
  answer.textContent = "";
  playChat();

  // ---------------------------------------------------------
  // Memory demo: five lamps fill, then a summary is written
  // ---------------------------------------------------------

  const dots = $$("#memoryDots i");
  const label = $("#memoryLabel");
  const summary = $("#memorySummary");

  function fill(n) {
    dots.forEach((d, i) => d.classList.toggle("on", i < n));
    label.textContent = n < 5 ? `Exchange ${n} of 5` : "Summary written. The next five start fresh.";
    summary.classList.toggle("waiting", n < 5);
  }

  function playMemory() {
    if (reduce) { fill(5); return; }
    let n = 0;
    fill(0);
    const t = setInterval(() => {
      fill(++n);
      if (n >= 5) clearInterval(t);
    }, 650);
  }

  if (reduce || !("IntersectionObserver" in window)) playMemory();
  else {
    const memoryIo = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      memoryIo.disconnect();
      playMemory();
    }, { threshold: 0.5 });
    memoryIo.observe($(".memory-card"));
    fill(0);
  }
})();
