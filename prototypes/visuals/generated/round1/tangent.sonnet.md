```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Tangent slope as a limit of secant slopes</figcaption>
  <p class="k-note">The green line passes through P and Q. Watch its slope as Q moves along the curve.</p>
  <p class="k-ask">As Q slides toward P, what number will the secant's slope settle near? Predict, then drag Q or use the slider.</p>
  <svg class="k-stage" id="plot" role="img" aria-label="A curve with fixed point P and a movable point Q, joined by a green secant line" data-drag="x"></svg>
  <div class="k-readout">
    <span>Gap h <b data-out="gap"></b></span>
    <span>Secant slope <b data-out="slope"></b></span>
    <span>Tangent slope <b data-out="tang"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Gap h <input type="range" name="h" min="0.05" max="3" step="0.05" value="2"></label>
    <div class="k-seg" data-label="Tangent line">
      <label><input type="radio" name="tan" value="off" checked>Hide</label>
      <label><input type="radio" name="tan" value="on">Show</label>
    </div>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { h: 2, tan: "off" },
  draw(s) {
    const f = x => 0.25 * x * x + 1;
    const a = 1;
    const fa = f(a);
    const qx = a + s.h;
    const qy = f(qx);
    const m = (qy - fa) / s.h;
    const p = Lati.plot("#plot", { x: [0, 4.4], y: [0, 6.5], xTicks: 4, yTicks: 6 });

    const pts = [];
    for (let x = 0; x <= 4.4001; x += 0.1) pts.push([x, f(x)]);
    const curve = "M" + pts.map(q => p.x(q[0]) + " " + p.y(q[1])).join("L");

    const x0 = 0, x1 = 4.4;
    const secant = "M" + p.x(x0) + " " + p.y(fa + m * (x0 - a)) +
                   "L" + p.x(x1) + " " + p.y(fa + m * (x1 - a));

    const tm = 0.5 * a;
    const tangent = "M" + p.x(x0) + " " + p.y(fa + tm * (x0 - a)) +
                    "L" + p.x(x1) + " " + p.y(fa + tm * (x1 - a));

    let svg = "";
    svg += '<path class="k-line k-soft" d="' + curve + '"/>';
    svg += '<path class="k-line k-soft k-dash" d="M' + p.x(a) + " " + p.y(fa) + "L" + p.x(qx) + " " + p.y(fa) + "L" + p.x(qx) + " " + p.y(qy) + '"/>';
    if (s.tan === "on") {
      svg += '<path class="k-line k-dash" d="' + tangent + '"/>';
      svg += '<text class="k-label" x="' + p.x(3.3) + '" y="' + (p.y(fa + tm * (3.3 - a)) + 18) + '">Tangent</text>';
    }
    svg += '<path class="k-line k-on" d="' + secant + '"/>';
    svg += '<circle class="k-dot" cx="' + p.x(a) + '" cy="' + p.y(fa) + '" r="5"/>';
    svg += '<text class="k-label" x="' + (p.x(a) - 14) + '" y="' + (p.y(fa) - 10) + '">P</text>';
    svg += p.handle(qx, qy, "Q", "", "q");
    p.draw(svg);

    return {
      gap: Lati.fmt(s.h, 2),
      slope: Lati.fmt(m, 3),
      tang: s.tan === "on" ? Lati.fmt(0.5 * a, 3) : "hidden"
    };
  },
  drag(s, d) {
    s.h = Lati.clamp(Math.round((d.x - 1) / 0.05) * 0.05, 0.05, 3);
  }
});
</script>
```
