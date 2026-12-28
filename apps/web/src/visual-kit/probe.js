/* Lati visual probe. When a visual is being checked, the host loads this after the kit and before the visual.
   It uses every control the way a learner would and posts what went wrong, in words the tutor can act on. */
(() => {
  const d = document, root = d.documentElement;
  const $$ = (q, el = d) => [...el.querySelectorAll(q)];
  const MAX_PROBLEMS = 10, MAX_STEPS = 40, TALLEST = 720;
  const GEOMETRY = "path,line,rect,circle,ellipse,polygon,polyline";
  const BAD_NUMBER = /\s(?:x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|width|height|d|points|transform)="[^"]*(?:NaN|undefined|Infinity)/;
  const NEGATIVE_SIZE = /\s(?:width|height|r|rx|ry)="-/;
  const JUNK = /\b(?:NaN|undefined|null|Infinity)\b|\[object/;

  const problems = [], seen = new Set();
  let doing = "at the start";
  // One report per kind of problem: the same slip usually shows at every step.
  const add = (key, fatal, text) => {
    if (seen.has(key) || problems.length >= MAX_PROBLEMS) return;
    seen.add(key);
    problems.push({ fatal, text: text.replace(/\s+/g, " ").trim().slice(0, 300) });
  };
  let errors = 0;
  const threw = (error) => {
    errors++;
    add("threw " + (error?.message ?? error), true, `The script threw ${doing}: ${error?.message ?? error}`);
  };
  addEventListener("error", (e) => e.target === window && threw(e.error ?? e.message));
  addEventListener("unhandledrejection", (e) => threw(e.reason));
  // For calls straight into the visual's own functions, which no event listener would catch.
  const safe = (call) => {
    try {
      return call();
    } catch (error) {
      threw(error);
    }
  };
  // Says what is about to happen, so a freeze can be pinned on it. The message only leaves once this task ends.
  const now = (what) => parent.postMessage({ lati: "doing", doing: (doing = what) }, "*");
  const channel = new MessageChannel();
  const turn = () => new Promise((resolve) => {
    channel.port1.onmessage = resolve;
    channel.port2.postMessage(0);
  });
  const quote = (text) => `"${String(text).replace(/\s+/g, " ").trim().slice(0, 40)}"`;

  // What the probe has seen of each drawing: its latest markup, and when it was looked at and found empty.
  const notes = new Map();
  const note = (svg) => notes.get(svg) ?? notes.set(svg, { looks: 0, empty: [] }).get(svg);

  const L = window.Lati;
  let run = null, runs = 0;
  const kitRun = L.run, kitPlot = L.plot;
  L.run = (spec) => {
    runs++;
    return (run = { spec, ...kitRun(spec) });
  };
  L.plot = (q, o) => {
    const svg = typeof q === "string" ? d.querySelector(q) : q;
    if (!svg) add("no plot", true, `Lati.plot(${quote(q)}) matches no element.`);
    const p = kitPlot(q, o), draw = p.draw;
    p.draw = (html) => {
      note(svg).marks = String(html);
      draw(html);
    };
    return p;
  };

  let fig;
  const stages = () => $$("svg.k-stage", fig);
  const outside = () => [...fig.children].filter((el) => !el.matches(".k-controls"));
  // Everything the learner can see change: the drawing, the cells and every word outside the controls.
  const picture = () => $$("svg.k-stage, .k-cells", fig).map((el) => el.innerHTML).join("|") + "|" + outside().map((el) => el.textContent).join("|");

  const look = () => {
    const width = root.clientWidth, at = `at ${width}px wide`;
    for (const svg of stages()) {
      const seenOf = note(svg), marks = seenOf.marks ?? svg.innerHTML;
      const shapes = $$(GEOMETRY, svg).filter((el) => !el.matches(".k-grid, .k-axis"));
      const box = svg.getBoundingClientRect();
      const inside = (r) => r.width + r.height > 0 && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
      seenOf.looks++;
      // A bar of no height or a dot of no size is markup, but nothing to look at.
      seenOf.bare ??= !shapes.some((el) => {
        const r = el.getBoundingClientRect();
        return /^(line|path|polyline)$/i.test(el.tagName) ? r.width + r.height > 0 : r.width > 0 && r.height > 0;
      });
      if (!/<\w/.test(marks)) seenOf.empty.push(doing);
      else if (shapes.length && !shapes.some((el) => inside(el.getBoundingClientRect()))) add("off", true, `Everything drawn falls outside the drawing area ${doing}: check the x and y ranges given to Lati.plot.`);
      if (BAD_NUMBER.test(marks)) add("nan", true, `The drawing has a NaN or undefined coordinate ${doing}.`);
      if (NEGATIVE_SIZE.test(marks)) add("negative", false, `A shape has a negative width, height or radius ${doing}, so it is not drawn.`);

      const black = [], unseen = [];
      for (const el of shapes) {
        if (el.closest(".k-handle")) continue;
        const style = getComputedStyle(el), tag = el.tagName.toLowerCase();
        if (style.fill === "rgb(0, 0, 0)" && tag !== "line") black.push(tag);
        else if (style.stroke === "none" && (style.fill === "none" || tag === "line")) unseen.push(tag);
      }
      if (black.length) add("black", true, `${black.length} <${black[0]}> shapes have no kit class, so they are filled solid black: give each one k-line, k-shape, k-dot or k-band.`);
      if (unseen.length) add("unseen", false, `${unseen.length} <${unseen[0]}> elements have no kit class, so they are invisible: give each one k-line.`);

      const texts = $$("text", svg).filter((el) => el.textContent.trim()).slice(0, 60).map((el) => [el, el.getBoundingClientRect()]);
      for (const [el, r] of texts) {
        if (r.left < box.left - 2 || r.right > box.right + 2 || r.top < box.top - 2 || r.bottom > box.bottom + 2) add("cut", false, `The label ${quote(el.textContent)} is cut off at the edge of the drawing ${at}, ${doing}.`);
      }
      for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
        const [a, ra] = texts[i], [b, rb] = texts[j];
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (w > 0 && h > 0 && w * h > 0.3 * Math.min(ra.width * ra.height, rb.width * rb.height)) add("overlap", false, `The labels ${quote(a.textContent)} and ${quote(b.textContent)} overlap ${at}, ${doing}.`);
      }
    }
    for (const el of $$("[data-out]", fig)) {
      const text = el.textContent.trim(), junk = JUNK.exec(text);
      if (!text) add("blank " + el.dataset.out, true, `The readout "${el.dataset.out}" is empty ${doing}: draw must return { ${el.dataset.out}: text }.`);
      else if (junk) add("junk " + el.dataset.out, true, `The readout "${el.dataset.out}" shows ${quote(text)} ${doing}.`);
    }
    if (root.scrollWidth > width + 1) {
      const wide = $$("*", fig).find((el) => el.getBoundingClientRect().right > width + 1 && !el.closest("svg"));
      add("wide", false, `The visual is wider than the screen ${at}${wide ? `: <${wide.tagName.toLowerCase()} class="${wide.className}"> sticks out` : ""}. Shorten labels or use fewer options.`);
    }
    const tall = Math.ceil(fig.getBoundingClientRect().height);
    if (tall > TALLEST) add("tall", false, `The visual is ${tall}px tall ${at}; it must fit in ${TALLEST}px. Cut text or controls.`);
  };

  const fire = (el) => el.dispatchEvent(new Event("input", { bubbles: true }));
  // Tries each setting of one control and says so if none of them changes anything.
  const vary = async (name, kind, settings) => {
    const pictures = new Set([picture() + walk()]);
    for (const [label, set] of settings) {
      now(`with ${kind} "${name}" set to ${label}`);
      await turn();
      set();
      look();
      pictures.add(picture() + walk());
    }
    if (pictures.size === 1) add("dead " + name, true, `The ${kind} "${name}" changes nothing in the drawing or the readouts.`);
  };

  // Presses Next to the end of every walk-through, and gives back the last pictures.
  const walk = () => {
    const where = doing, first = where === "at the start";
    let ends = "";
    for (const el of $$(".k-stepper", fig)) {
      const [prev, , next] = el.children;
      if (!next) continue;
      const failed = errors;
      let step = 1, same = 0, changed = 0, before = picture();
      for (; !/Restart/.test(next.textContent) && step <= MAX_STEPS && errors === failed; step++) {
        doing = `at step ${step + 1}, ${where}`;
        next.click();
        look();
        const after = picture();
        if (after === before) same ||= step + 1;
        else changed++;
        before = after;
      }
      ends += before;
      doing = where;
      if (errors === failed) {
        if (step === 1) add("one step", true, `The walk-through has only one step ${where}: data-count must be the number of steps, or the name of a list in state.`);
        else if (step > MAX_STEPS) add("long", false, `The walk-through has more than ${MAX_STEPS} steps ${where}.`);
        else if (!changed && first) add("dead steps", true, "Pressing Next step changes nothing in the drawing or the readouts.");
        // Where no step changes anything, the setting itself is the odd one, such as a rate of zero.
        else if (same && changed) add("same step", false, `Step ${same} of the walk-through shows the same picture as step ${same - 1}, ${where}: every step must change something, and the last one shows the result.`);
        prev.click();
        next.click();
        next.click();
      }
      safe(() => run.set({ [el.dataset.name || "step"]: 0 }));
    }
    return ends;
  };

  const check = async () => {
    fig = d.querySelector(".k-fig");
    if (!fig) return add("no figure", true, 'There is no <figure class="k-fig">.');
    if ($$(".k-fig").length > 1) add("figures", false, "There is more than one figure: write one visual for one idea.");
    if (!fig.querySelector(".k-note")?.textContent.trim()) add("note", false, 'The sentence on what to notice (<p class="k-note">) is missing.');
    if (!fig.querySelector(".k-ask")?.textContent.trim()) add("ask", false, 'The question to predict (<p class="k-ask">) is missing.');
    if (!fig.querySelector("svg.k-stage, .k-cells")) add("no drawing", true, 'There is no drawing: add <svg class="k-stage" id="plot"> or <div class="k-cells">.');
    if (stages().some((svg) => !svg.getAttribute("aria-label"))) add("label", false, 'The drawing needs role="img" and an aria-label that says what it shows.');
    if (!run) return add("no run", true, runs ? "Lati.run threw before the first picture was drawn." : "The script never calls Lati.run, so nothing is drawn and no control works.");

    const sliders = $$('input[type="range"]', fig), checks = $$('input[type="checkbox"]', fig), lists = $$("select", fig);
    const groups = Map.groupBy($$('input[type="radio"]', fig), (i) => i.name);
    const steppers = $$(".k-stepper", fig), plays = $$(".k-play", fig), drags = $$("svg[data-drag]", fig);
    const controls = sliders.length + checks.length + lists.length + groups.size + steppers.length + plays.length + drags.length;
    if (!controls) add("no controls", true, "Nothing can be changed: add a control that shows the idea.");
    if (controls > 3) add("controls", false, `There are ${controls} controls; the limit is three.`);

    look();
    const blank = stages().filter((svg) => note(svg).empty.length || note(svg).bare);
    walk();
    const start = picture();

    for (const i of sliders) {
      const first = i.value, middle = (+i.min + +i.max) / 2;
      const to = (v) => [v, () => ((i.value = v), fire(i))];
      await vary(i.name || i.closest("label")?.textContent.trim() || "slider", "slider", [to(i.min), to(i.max), to(middle), to(first)].slice(0, i.min === i.max ? 1 : 4));
    }
    for (const [name, options] of groups) {
      const first = options.find((i) => i.checked);
      await vary(name || "choice", "choice", [...options, ...(first ? [first] : [])].map((i) => [i.value, () => ((i.checked = true), fire(i))]));
    }
    for (const i of checks) await vary(i.name || "checkbox", "checkbox", [!i.checked, i.checked].map((on) => [on ? "on" : "off", () => ((i.checked = on), fire(i))]));
    for (const i of lists) await vary(i.name || "list", "list", [...i.options, i.selectedOptions[0]].filter(Boolean).map((o) => [o.value, () => ((i.value = o.value), fire(i))]));
    if (sliders.length > 1) for (const end of ["min", "max"]) {
      now(`with every slider at its ${end}`);
      await turn();
      for (const i of sliders) {
        i.value = i[end];
        fire(i);
      }
      look();
      walk();
    }

    const { spec } = run;
    if (plays.length && !spec.tick) add("no tick", true, "There is a play button but Lati.run has no tick, so it does nothing.");
    if (spec.tick && !plays.length) add("no play", false, 'Lati.run has a tick but there is no <button class="k-play">.');
    if (plays.length && spec.tick) {
      const before = picture();
      let moved = false;
      now("while playing");
      await turn();
      safe(() => {
        // Half a minute of animation, looked at three times a second: a swing may end where it began.
        for (let i = 1; i <= 900 && spec.tick(run.s, 1 / 30); i++) {
          if (i % 10) continue;
          run.render("tick");
          moved ||= picture() !== before;
        }
        run.render("tick");
      });
      look();
      if (!moved && picture() === before) add("dead play", true, "Pressing play changes nothing in the drawing or the readouts.");
      now("when play is pressed");
      plays[0].click();
      plays[0].click();
    }

    if (spec.drag && !drags.length) add("no drag", true, "Lati.run has a drag but no svg has data-drag, so nothing can be dragged.");
    for (const svg of drags) {
      const handles = $$(".k-handle", svg), p = svg._plot;
      if (!spec.drag) add("drag unset", true, "The drawing has data-drag but Lati.run has no drag, so the handle does not move.");
      else if (!handles.length || !p) add("no handle", true, "The drawing has data-drag but no handle to grab: draw one with p.handle(x, y, label, valueText, id).");
      else for (const id of new Set(handles.map((h) => h.dataset.id))) {
        const xs = [p.left, (p.left + p.right) / 2, p.right].map(p.x.inv), ys = [p.top, (p.top + p.bottom) / 2, p.bottom].map(p.y.inv);
        const spots = [[xs[0], ys[2]], [xs[2], ys[0]], [xs[0], ys[0]], [xs[2], ys[2]], [xs[1], ys[1]]];
        await vary(id, "handle", spots.map(([x, y]) => [`(${L.fmt(x, 2)}, ${L.fmt(y, 2)})`, () => safe(() => {
          spec.drag(run.s, { id, x, y });
          run.render("drag");
        })]));
      }
    }

    for (const svg of stages()) {
      const { empty, looks } = note(svg);
      if (empty.length === looks) add("empty", true, "The drawing stays empty whatever the learner does: p.draw must be given the SVG to show.");
      else if (blank.includes(svg)) add("empty", false, "The drawing is empty until the learner presses something. The first picture must already show the idea: start from a state with something in it.");
      else if (empty.length) add("empty", false, `The drawing is empty ${empty[0]}.`);
    }

    for (const reset of $$(".k-reset", fig).slice(0, 1)) {
      now("after reset");
      await turn();
      reset.click();
      look();
      if (picture() !== start) add("reset", false, "Reset does not bring back the starting picture: keep everything that changes inside state.");
    }
  };

  // A frame gets its size from the page around it a moment after it loads, and the first picture was laid out without it.
  const sized = async (tries) => {
    if (!root.clientWidth && tries) return setTimeout(sized, 25, tries - 1);
    try {
      safe(() => run?.render("resize"));
      await check();
    } catch (error) {
      add("probe", false, `The check stopped ${doing}: ${error?.message ?? error}`);
    }
    parent.postMessage({ lati: "report", problems }, "*");
  };
  addEventListener("load", () => setTimeout(sized, 60, 80));
})();
