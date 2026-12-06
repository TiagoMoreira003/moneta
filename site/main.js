// Moneta site: carousel, typed terminal, motif columns, section reveals.
// Every effect runs once. With prefers-reduced-motion, final states show immediately.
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

  // 4. Section reveals
  document.querySelectorAll(".reveal").forEach((el) => {
    if (reduced) { el.classList.add("in"); return; }
    onceVisible(el, () => el.classList.add("in"), 0.08);
  });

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

// Brokers marquee pause/play (WCAG 2.2.2). CSS also pauses on hover and focus.
(() => {
  const sec = document.querySelector(".links");
  const btn = sec && sec.querySelector(".mq-toggle");
  if (!btn) return;
  btn.addEventListener("click", () => {
    const paused = sec.classList.toggle("paused");
    btn.setAttribute("aria-pressed", String(paused));
    btn.textContent = paused ? "Retomar" : "Pausar";
  });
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
