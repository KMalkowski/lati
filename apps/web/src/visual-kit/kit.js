/* Lati visual kit. The host loads this before the visual's own script.
   Lati.run({ state, draw, tick, drag }) ties every named control to state and redraws.
   Lati.plot(svg, opts) lays a drawing out in real pixels, so text and strokes never scale. */
(() => {
  const d = document, root = d.documentElement;
  const $ = (q, el = d) => (typeof q === "string" ? el.querySelector(q) : q);
  const $$ = (q, el = d) => [...el.querySelectorAll(q)];
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const r1 = (v) => Math.round(v * 10) / 10;
  const icon = (path) => `<svg class="k-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  const ICON = {
    prev: "M19 12H5m7 7-7-7 7-7",
    next: "M5 12h14m-7-7 7 7-7 7",
    reset: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5",
    play: "M7 4l12 8-12 8z",
    pause: "M7 5v14M17 5v14",
  };

  // The host picks the theme: ?theme=dark, or a { type: "lati:theme", theme } message.
  const setTheme = (t) => (t === "light" || t === "dark" ? (root.dataset.theme = t) : delete root.dataset.theme);
  setTheme(new URLSearchParams(location.search).get("theme"));
  addEventListener("message", (e) => e.data?.type === "lati:theme" && setTheme(e.data.theme));

  addEventListener("DOMContentLoaded", () => {
    for (const g of $$(".k-seg")) {
      g.setAttribute("role", "radiogroup");
      g.setAttribute("aria-label", g.dataset.label || "");
    }
    for (const p of $$(".k-say")) p.setAttribute("aria-live", "polite");
    // The stylesheet prints "Predict first." before the question. One that brings its own would say it twice.
    for (const p of $$(".k-ask")) {
      const text = p.firstChild?.nodeType === 3 && p.firstChild;
      if (text && /^\s*predict first\b/i.test(text.data)) text.data = text.data.replace(/^\s*predict first[.:,]?\s*/i, "").replace(/^./, (c) => c.toUpperCase());
    }
    // Tell the host how tall the visual is. The height only grows at a given width, so the lesson never jumps.
    const fig = $(".k-fig") || d.body;
    let width = 0, tallest = 0;
    new ResizeObserver(() => {
      if (root.clientWidth !== width) {
        width = root.clientWidth;
        tallest = 0;
      }
      const h = Math.ceil(fig.getBoundingClientRect().height);
      if (h > tallest) parent.postMessage({ type: "lati:height", height: (tallest = h) }, "*");
    }).observe(fig);
  });

  const L = (window.Lati = {
    reduced: () => still.matches,
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
    range: (a, b, step = 1) => Array.from({ length: Math.floor((b - a) / step + 1e-9) + 1 }, (_, i) => a + i * step),
    fmt(n, digits = 0) {
      const v = +n.toFixed(digits) || 0;
      return v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }).replace("-", "−");
    },
    // A repeatable random source, so a simulation's first picture is the same for everyone.
    rng: (a) => () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },

    plot(q, o) {
      const svg = $(q), w = svg.clientWidth || 300, h = svg.clientHeight || 180;
      svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      // Ticks are a list of values. A plain count is spread evenly, since that is what a model often sends.
      const ticks = (t, a, b) => (Array.isArray(t) ? t : t > 0 ? Array.from({ length: Math.min(t, 12) + 1 }, (_, i) => +(a + ((b - a) * i) / Math.min(t, 12)).toFixed(6)) : []);
      const [x0, x1] = o.x, [y0, y1] = o.y, xt = ticks(o.xTicks, x0, x1), yt = ticks(o.yTicks, y0, y1);
      const label = (v, f) => String(f ? f(v) : L.fmt(v, Number.isInteger(v) ? 0 : 1));
      const yl = yt.map((v) => label(v, o.yFmt));
      let left = yl.length ? Math.max(...yl.map((t) => t.length)) * 6.4 + 12 : 8, top = 8;
      let pw = w - left - 10, ph = h - top - (xt.length ? 24 : 8);
      if (o.square) {
        const k = Math.min(pw / (x1 - x0), ph / (y1 - y0));
        left += (pw - k * (x1 - x0)) / 2;
        top += (ph - k * (y1 - y0)) / 2;
        pw = k * (x1 - x0);
        ph = k * (y1 - y0);
      }
      const x = (v) => r1(left + ((v - x0) / (x1 - x0)) * pw);
      const y = (v) => r1(top + ((y1 - v) / (y1 - y0)) * ph);
      x.inv = (px) => x0 + ((px - left) / pw) * (x1 - x0);
      y.inv = (px) => y1 - ((px - top) / ph) * (y1 - y0);
      const right = r1(left + pw), bottom = r1(top + ph);
      let grid = "";
      const yEvery = yt.length > 1 ? Math.max(1, Math.ceil(18 / Math.abs(y(yt[1]) - y(yt[0])))) : 1;
      const yZero = Math.max(0, yt.indexOf(0));
      yt.forEach((v, i) => {
        grid += `<line class="k-grid" x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}"/>`;
        if ((i - yZero) % yEvery === 0) grid += `<text x="${left - 8}" y="${y(v)}" dy=".34em" text-anchor="end">${yl[i]}</text>`;
      });
      const every = xt.length > 1 ? Math.max(1, Math.ceil((o.square ? 26 : 44) / Math.abs(x(xt[1]) - x(xt[0])))) : 1;
      const zero = Math.max(0, xt.indexOf(0));
      xt.forEach((v, i) => {
        const anchor = o.square ? "middle" : v === x1 ? "end" : v === x0 && !yl.length ? "start" : "middle";
        if (o.square) grid += `<line class="k-grid" x1="${x(v)}" x2="${x(v)}" y1="${top}" y2="${bottom}"/>`;
        if ((i - zero) % every === 0) grid += `<text x="${x(v) + (anchor === "end" ? 4 : 0)}" y="${bottom + 17}" text-anchor="${anchor}">${label(v, o.xFmt)}</text>`;
      });
      const base = y0 < 0 && y1 > 0 ? y(0) : bottom;
      grid += `<line class="k-axis" x1="${left}" x2="${right}" y1="${base}" y2="${base}"/>`;
      if (o.square && x0 < 0 && x1 > 0) grid += `<line class="k-axis" x1="${x(0)}" x2="${x(0)}" y1="${top}" y2="${bottom}"/>`;

      const line = (points) => points.map(([a, b], i) => (i ? "L" : "M") + x(a) + " " + y(b)).join("");
      // With class names these give a whole <path>; without, only the text for its d attribute.
      const whole = (shape, cls) => (cls ? `<path class="${cls}" d="${shape}"/>` : shape);
      const path = (points, cls) => whole(line(points), cls);
      L.last = svg;
      svg._drawn = false;
      return (svg._plot = {
        w, h, x, y, left, top, right, bottom,
        path,
        // The closed shape between two lines, for a k-band.
        area: (over, under, cls) => whole(line(over) + line([...under].reverse()).replace("M", "L") + "Z", cls),
        // An arrow in plot units, with an optional name just past its tip.
        arrow([a, b], [c, e], cls = "", name = "") {
          const ax = x(a), ay = y(b), bx = x(c), by = y(e), len = Math.hypot(bx - ax, by - ay);
          if (len < 1) return "";
          const ux = (bx - ax) / len, uy = (by - ay) / len, n = Math.min(9, len / 2);
          const head = `M${r1(bx - n * (ux - uy * 0.6))} ${r1(by - n * (uy + ux * 0.6))}L${bx} ${by}L${r1(bx - n * (ux + uy * 0.6))} ${r1(by - n * (uy - ux * 0.6))}`;
          const text = name && `<text class="k-label" text-anchor="middle" x="${r1(L.clamp(bx + ux * 21, left + 14, right - 14))}" y="${r1(L.clamp(by + uy * 21, top + 9, bottom - 9))}" dy=".34em">${name}</text>`;
          return `<path class="k-line ${cls}" d="M${ax} ${ay}L${bx} ${by}${head}"/>${text}`;
        },
        // A grab point at (a, b). It takes focus, and arrow keys move it one step.
        handle: (a, b, name, value, id = "h") =>
          `<g class="k-handle" tabindex="0" role="slider" data-id="${id}" data-x="${a}" data-y="${b}" aria-label="${name}" aria-valuetext="${value}" transform="translate(${x(a)} ${y(b)})"><circle class="k-hit" r="22"/><circle class="k-ring" r="14"/><circle class="k-knob" r="7"/></g>`,
        draw(html) {
          const held = svg.contains(d.activeElement) && d.activeElement.dataset.id;
          svg.innerHTML = grid + html;
          svg._drawn = true;
          if (held) svg.querySelector(`[data-id="${held}"]`)?.focus();
        },
      });
    },

    run({ state = {}, draw, tick, drag }) {
      const fresh = () => (typeof state === "function" ? state() : structuredClone(state));
      const s = fresh(), inputs = $$("input[name], select[name]");
      const first = inputs.map((i) => [i, i.value, i.checked]);
      const num = (v) => (v !== "" && !isNaN(v) ? +v : v);
      const read = () => {
        for (const i of inputs) {
          if (i.type === "checkbox") s[i.name] = i.checked;
          else if (i.type !== "radio" || i.checked) s[i.name] = num(i.value);
        }
      };
      const widest = new Map();
      let playing = false, shown, last = 0;

      const render = (why) => {
        const out = draw(s, why) || {};
        // A drawing handed back as { svg } instead of passed to p.draw still gets drawn.
        if (typeof out.svg === "string" && L.last && !L.last._drawn) L.last._plot.draw(out.svg);
        for (const el of $$("[data-out]")) {
          const text = String(out[el.dataset.out] ?? "");
          if (el._text === text) continue;
          el.innerHTML = el._text = text;
          if (!el.closest(".k-readout")) continue;
          // Hold the widest value seen, so the row does not shuffle as digits change.
          el.style.minWidth = "";
          widest.set(el, Math.max(widest.get(el) || 0, Math.ceil(el.getBoundingClientRect().width)));
          el.style.minWidth = widest.get(el) + "px";
        }
        for (const [i, o] of sliders) {
          const v = +i.value;
          o.textContent = L.fmt(v, (i.step.split(".")[1] || "").length) + (i.dataset.unit || "");
          i.style.setProperty("--p", ((v - i.min) / (i.max - i.min)) * 100 + "%");
          i.setAttribute("aria-valuetext", o.textContent);
        }
        for (const st of steppers) st.sync();
        const face = playing ? "Pause" : out.play || playLabel;
        if (play && shown !== face) play.innerHTML = icon(playing ? ICON.pause : ICON.play) + (shown = face);
      };

      const sliders = $$(".k-slider input").map((i) => {
        const o = d.createElement("output");
        i.before(o);
        return [i, o];
      });

      const steppers = $$(".k-stepper").map((el) => {
        const name = el.dataset.name || "step";
        el.innerHTML = `<button type="button" class="k-btn">${icon(ICON.prev)}<span>Previous</span></button><span class="k-count"></span><button type="button" class="k-btn k-primary"></button>`;
        const [prev, count, next] = el.children;
        // data-count is a number, or the name of a state value: a number or a list, which draw may change.
        const total = () => {
          const named = s[el.dataset.count];
          return +el.dataset.count || (Array.isArray(named) ? named.length : +named) || 1;
        };
        const go = (by, wrap) => {
          const i = s[name], end = total() - 1;
          s[name] = wrap && i >= end ? 0 : L.clamp(i + by, 0, end);
          render(name);
        };
        prev.onclick = () => go(-1);
        next.onclick = () => go(1, true);
        el.onkeydown = (e) => {
          const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!by) return;
          e.preventDefault();
          go(by);
        };
        let was;
        return {
          name,
          sync() {
            const i = s[name], n = total(), key = i + "/" + n;
            if (key === was) return;
            was = key;
            count.textContent = `Step ${i + 1} of ${n}`;
            prev.setAttribute("aria-disabled", !i);
            next.innerHTML = i >= n - 1 ? "Restart" + icon(ICON.reset) : "Next step" + icon(ICON.next);
          },
        };
      });
      for (const st of steppers) s[st.name] ??= 0;

      // Play runs tick(s, seconds) each frame until it returns false. With reduced motion it jumps to the end.
      const play = tick && $(".k-play"), playLabel = play?.textContent.trim() || "Play";
      const frame = (now) => {
        if (!playing) return;
        playing = !!tick(s, Math.min(0.05, (now - last) / 1000));
        last = now;
        render("tick");
        if (playing) requestAnimationFrame(frame);
      };
      if (play) {
        play.classList.add("k-btn", "k-primary");
        play.onclick = () => {
          if (playing) return (playing = false), render("pause");
          if (still.matches) {
            for (let i = 0; tick(s, 1 / 30) && i < 5000; i++);
            return render("tick");
          }
          playing = true;
          last = performance.now();
          requestAnimationFrame(frame);
          render("play");
        };
      }

      for (const b of $$(".k-reset")) {
        b.classList.add("k-btn");
        b.innerHTML = icon(ICON.reset) + (b.textContent.trim() || "Reset");
        b.onclick = () => {
          playing = false;
          for (const [i, value, checked] of first) {
            i.value = value;
            i.checked = checked;
          }
          for (const k in s) delete s[k];
          Object.assign(s, fresh());
          for (const st of steppers) s[st.name] = 0;
          read();
          render("reset");
        };
      }

      // Dragging: drag(s, { id, x, y }) gets the new position in the plot's own units, from a pointer or the arrow keys.
      if (drag) for (const svg of $$("svg[data-drag]")) {
        let id = null;
        const at = (e) => {
          const box = svg.getBoundingClientRect(), p = svg._plot;
          drag(s, { id, x: p.x.inv(e.clientX - box.left), y: p.y.inv(e.clientY - box.top) });
          render("drag");
        };
        svg.addEventListener("pointerdown", (e) => {
          const handle = e.target.closest(".k-handle") || (svg.dataset.drag !== "xy" && $(".k-handle", svg));
          if (!handle || e.button) return;
          id = handle.dataset.id;
          svg.setPointerCapture(e.pointerId);
          at(e);
        });
        svg.addEventListener("pointermove", (e) => id !== null && svg.hasPointerCapture(e.pointerId) && at(e));
        svg.addEventListener("pointerup", () => (id = null));
        svg.addEventListener("pointercancel", () => (id = null));
        svg.addEventListener("keydown", (e) => {
          const xy = svg.dataset.drag === "xy";
          const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: xy ? [0, 1] : [1, 0], ArrowDown: xy ? [0, -1] : [-1, 0] }[e.key];
          const handle = e.target.closest(".k-handle");
          if (!move || !handle) return;
          e.preventDefault();
          const by = (+svg.dataset.step || 1) * (e.shiftKey ? 5 : 1);
          drag(s, { id: handle.dataset.id, x: +handle.dataset.x + move[0] * by, y: +handle.dataset.y + move[1] * by });
          render("drag");
        });
      }

      // Changing an input starts a walk-through again: its old step may no longer exist.
      d.addEventListener("input", (e) => {
        if (!e.target.name) return;
        for (const st of steppers) s[st.name] = 0;
        read();
        render(e.target.name);
      });
      let width = root.clientWidth;
      new ResizeObserver(() => root.clientWidth !== width && ((width = root.clientWidth), render("resize"))).observe(root);
      read();
      render("init");
      return { s, render, set: (patch) => (Object.assign(s, patch), render("set")) };
    },
  });
})();
