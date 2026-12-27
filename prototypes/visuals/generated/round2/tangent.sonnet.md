```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Tangent as a limit of secants</figcaption>
  <p class="k-note">The green line passes through P and a second point Q on the curve y = x². The dashed line is the tangent at P.</p>
  <p class="k-ask">As Q slides toward P, what number will the green line's slope settle near?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Curve y equals x squared with a fixed point P at x equals 1, a movable point Q to its right, the secant line through them, and the dashed tangent at P"></svg>
  <div class="k-readout">
    <span>Gap h <b data-out="h"></b></span>
    <span>Secant slope <b data-out="slope"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Gap h <input type="range" name="h" min="0.05" max="2" step="0.05" value="2"></label>
    <button class="k-play">Slide Q in</button>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { h: 2 },
  draw(s) {
    const f = x => x * x;
    const p = Lati.plot("#plot", {
      x: [0, 3.4], y: [-1, 10],
      xTicks: [0, 1, 2, 3], yTicks: [0, 5, 10]
    });
    const x0 = 1, y0 = f(x0);
    const x1 = x0 + s.h, y1 = f(x1);
    const m = (y1 - y0) / s.h;

    const curve = [];
    for (let x = 0; x <= 3.4001; x += 0.05) curve.push([x, f(x)]);

    const a = 0.4, b = 3.2;
    const sec = [[a, y0 + m * (a - x0)], [b, y0 + m * (b - x0)]];
    const tm = 2;
    const tan = [[a, y0 + tm * (a - x0)], [b, y0 + tm * (b - x0)]];

    const svg =
      '<path class="k-line" d="' + p.path(curve).replace(/^.*d="|".*$/g, "") + '"/>' ;

    p.draw(
      p.path(curve, "k-line") +
      p.path(tan, "k-line k-dash k-soft") +
      p.path(sec, "k-line k-on") +
      '<circle class="k-dot" cx="' + p.x(x0) + '" cy="' + p.y(y0) + '" r="5"/>' +
      '<circle class="k-dot k-on" cx="' + p.x(x1) + '" cy="' + p.y(y1) + '" r="6"/>' +
      '<text class="k-label" x="' + (p.x(x0) - 14) + '" y="' + (p.y(y0) + 16) + '">P</text>' +
      '<text class="k-label" x="' + (p.x(x1) + 8) + '" y="' + (p.y(y1) + 16) + '">Q</text>'
    );

    return { h: Lati.fmt(s.h, 2), slope: Lati.fmt(m, 2) };
  },
  tick(s, seconds) {
    if (s.h <= 0.05) return false;
    s.h = Math.max(0.05, s.h * Math.pow(0.5, seconds * 1.2));
    return s.h > 0.05;
  }
});
</script>
```
