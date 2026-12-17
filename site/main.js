// Moneta site: hero opening, carousel, typed terminal, motif columns, section reveals.
// Every effect runs once. The opening is skipped at a hash or when the page is scrolled past the title. With prefers-reduced-motion, final states show immediately.
(() => {
  "use strict";
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const hasIO = "IntersectionObserver" in window;

  // Run fn once when el enters the viewport.
  function onceVisible(el, fn, threshold = 0.2) {
    if (!el) return;
    if (!hasIO) { fn(); return; }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (e.isIntersecting) { io.disconnect(); fn(); }
      });
    }, { threshold, rootMargin: "0px 0px -8% 0px" });
    io.observe(el);
  }

  // 4. Section reveals. On a tall screen they wait for the opening to reach the screenshot.
  const armReveals = () => document.querySelectorAll(".reveal").forEach((el) => {
    if (reduced) { el.classList.add("in"); return; }
    onceVisible(el, () => el.classList.add("in"), 0.08);
  });
  // The head script sets "intro" unless motion is reduced or the page opens at a hash.
  if (document.documentElement.classList.contains("intro")) openHero(armReveals);
  else armReveals();
  clearTimeout(window.showAll);

  // 0. Opening: the title is written, the text and buttons fade in, then the screenshot rises.
  function openHero(onShot) {
    const root = document.documentElement;
    const hero = document.querySelector(".hero");
    const h1 = hero.querySelector("h1");
    const rest = hero.querySelectorAll(".lead, .ctas, .hint");
    const shot = document.querySelector(".shot-hero");
    const text = h1.firstChild;
    const canWrite = "highlights" in CSS && typeof Highlight === "function";
    const TITLE = canWrite ? 1000 : 400;        // ms to write the title, or to fade it in whole
    const REST = TITLE - 50, SHOT = TITLE + 300;

    // When each letter appears: an even pace, with a short breath after the first sentence.
    const stop = text.data.indexOf(".") + 1;
    const beats = text.length + 5;
    const writtenAt = (ms) => {
      const n = Math.floor((ms / TITLE) * beats);
      return Math.min(text.length, n <= stop ? n : Math.max(stop, n - 5));
    };

    let raf = 0, done = false, shotShown = false;
    let caret = null, unwritten = null;

    const showRest = () => rest.forEach((el) => el.classList.add("in"));
    const showShot = () => {
      if (shotShown) return;
      shotShown = true;
      const rise = () => shot.classList.add("in");
      // Any part on screen rises now. Below the fold, it rises when scrolled to.
      const card = shot.querySelector(".browser");
      if (card.getBoundingClientRect().top < innerHeight) rise();
      else onceVisible(card, rise, 0.08);
      onShot();
    };
    // The title keeps its full text. A transparent highlight covers the letters still to come.
    const write = (n) => {
      unwritten.setStart(text, n);
      const at = document.createRange();
      const i = Math.max(0, text.data.slice(0, n).trimEnd().length - 1);
      at.setStart(text, i);
      at.setEnd(text, i + 1);
      const r = at.getBoundingClientRect(), box = hero.getBoundingClientRect();
      const size = parseFloat(getComputedStyle(h1).fontSize);
      const x = (n ? r.right + size * 0.07 : r.left) - box.left;
      const y = r.top + (r.height - size * 0.9) / 2 - box.top;
      caret.style.cssText = `width:${Math.max(2, size * 0.045)}px;height:${size * 0.9}px;transform:translate(${x}px,${y}px)`;
    };
    const endTitle = () => {
      if (!caret) return;
      CSS.highlights.delete("unwritten");
      const c = caret;
      caret = null;
      c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250, fill: "forwards" }).onfinish = () => c.remove();
    };
    const stopWatching = () => {
      removeEventListener("scroll", onScroll);
      hero.removeEventListener("focusin", showRest);
    };
    // Past the title there is nothing left to watch: show the final state at once.
    const finish = () => {
      done = true;
      cancelAnimationFrame(raf);
      root.classList.remove("intro");
      endTitle();
      showRest();
      showShot();
      stopWatching();
    };
    // An early scroll does not wait for the title: the rest starts now.
    function onScroll() {
      if (h1.getBoundingClientRect().bottom < 0) finish();
      else if (scrollY > 8) { showRest(); showShot(); }
    }

    const start = () => {
      if (done) return;
      if (canWrite) {
        unwritten = document.createRange();
        unwritten.selectNodeContents(h1);
        CSS.highlights.set("unwritten", new Highlight(unwritten));
        caret = document.createElement("span");
        caret.className = "hero-caret";
        caret.setAttribute("aria-hidden", "true");
        hero.append(caret);
        write(0);
      } else h1.classList.add("fade");
      h1.classList.add("in");

      let t0 = 0, n = 0;
      const frame = (now) => {
        t0 = t0 || now;
        const ms = now - t0;
        if (caret) {
          const next = writtenAt(ms);
          if (next !== n) write(n = next);
          if (ms >= TITLE) endTitle();
        }
        if (ms >= REST) showRest();
        if (ms >= SHOT) { showShot(); stopWatching(); return; }
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    };

    addEventListener("scroll", onScroll, { passive: true });
    hero.addEventListener("focusin", showRest);
    onScroll();
    // Wait for the title's font, but only briefly.
    const font = document.fonts ? document.fonts.load("800 1em Manrope", text.data).catch(() => {}) : null;
    Promise.race([font, new Promise((r) => setTimeout(r, 250))]).then(start);
  }

  // 3. Distribution motif: solid column first, then the dashed ones (delays in CSS)
  const cols = document.querySelector(".cols");
  if (cols) onceVisible(cols, () => cols.classList.add("in"), 0.4);

  // 5. Juno strip: load the coins first, then let them fall once (timing in CSS)
  const juno = document.querySelector(".juno");
  if (juno) onceVisible(juno, () => {
    const fall = () => juno.classList.add("in");
    const coins = [...juno.querySelectorAll(".coin")].filter((c) => c.offsetParent);
    Promise.all(coins.map((c) => { c.loading = "eager"; return c.decode(); })).then(fall, fall);
  }, 0.4);

  // 2. Docker terminal types once
  const term = document.getElementById("term");
  if (term && !reduced) {
    const typed = term.querySelector(".typed");
    const lines = term.querySelectorAll(".out .line");
    const text = typed.dataset.text;
    typed.textContent = "";
    term.classList.add("pre", "typing");
    onceVisible(term, () => {
      let i = 0;
      const step = () => {
        typed.textContent = text.slice(0, ++i);
        if (i < text.length) { setTimeout(step, 55 + Math.random() * 45); return; }
        setTimeout(() => {
          term.classList.remove("typing");
          lines.forEach((l, n) => setTimeout(() => l.classList.add("in"), 380 * (n + 1)));
        }, 350);
      };
      setTimeout(step, 400);
    }, 0.6);
  }

  // 1. Carousel: native scroll-snap, plus buttons, keys and a position indicator
  const car = document.querySelector(".carousel");
  if (car) {
    const track = car.querySelector(".track");
    const slides = [...track.querySelectorAll(".slide")];
    const prev = car.querySelector('[data-dir="-1"]');
    const next = car.querySelector('[data-dir="1"]');
    const dots = [...car.querySelectorAll(".dots i")];
    const pos = car.querySelector(".pos");
    let current = 0;

    const go = (i) => {
      i = Math.max(0, Math.min(slides.length - 1, i));
      track.scrollTo({ left: slides[i].offsetLeft - track.offsetLeft, behavior: reduced ? "auto" : "smooth" });
    };
    const update = () => {
      const stride = slides[0].offsetWidth + (parseFloat(getComputedStyle(track).columnGap) || 0);
      const i = Math.round(track.scrollLeft / (stride || 1));
      current = Math.max(0, Math.min(slides.length - 1, i));
      dots.forEach((d, n) => d.classList.toggle("on", n === current));
      pos.textContent = `${current + 1} de ${slides.length}`;
      prev.disabled = current === 0;
      next.disabled = current === slides.length - 1;
      slides.forEach((s, n) => s.setAttribute("aria-hidden", n === current ? "false" : "true"));
    };
    let raf = 0;
    track.addEventListener("scroll", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update); }, { passive: true });
    prev.addEventListener("click", () => go(current - 1));
    next.addEventListener("click", () => go(current + 1));
    track.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") { e.preventDefault(); go(current + 1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); go(current - 1); }
      else if (e.key === "Home") { e.preventDefault(); go(0); }
      else if (e.key === "End") { e.preventDefault(); go(slides.length - 1); }
    });
    window.addEventListener("resize", update);
    update();
  }
})();

// Copy a command. The label shows the result and role="status" announces it.
(() => {
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    const code = document.getElementById(btn.dataset.copy);
    const label = btn.querySelector(".cmd-label");
    const status = btn.parentElement.querySelector('[role="status"]');
    let timer = 0;
    btn.addEventListener("click", async () => {
      clearTimeout(timer);
      let ok = true;
      try {
        await navigator.clipboard.writeText(code.textContent.trim());
      } catch {
        // No clipboard access: select the command so Ctrl+C works.
        ok = false;
        window.getSelection().selectAllChildren(code);
      }
      btn.classList.toggle("done", ok);
      label.textContent = ok ? "Copiado" : "Ctrl+C";
      status.textContent = ok ? "Comando copiado." : "Não deu para copiar. O comando está selecionado, copia com Ctrl+C.";
      timer = setTimeout(() => {
        btn.classList.remove("done");
        label.textContent = "Copiar";
        status.textContent = "";
      }, 2500);
    });
  });
})();
