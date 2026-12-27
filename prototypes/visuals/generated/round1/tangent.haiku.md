```lati-html
<figure class="k-fig">
<figcaption class="k-title">The secant slides onto the tangent</figcaption>
<p class="k-note">The green secant runs through the fixed point P and a moving point Q on y = x²; the dashed line is the tangent at P.</p>
<p class="k-ask">Predict: as the gap h shrinks toward 0, what does the secant slope approach? Then check with the slider.</p>
<svg class="k-stage" id="plot" role="img" aria-label="Curve y equals x squared with a green secant through fixed point P at x equals 1 and moving point Q, and a dashed tangent at P"></svg>
<div class="k-readout">
<span>Gap h <b data-out="gap"></b></span>
<span>Secant slope <b data-out="slope"></b></span>
</div>
<div class="k-controls">
<label class="k-slider">Gap h <input type="range" name="h" min="0.01" max="2" step="0.01" value="1"></label>
<button class="k-reset">Reset</button>
</div>
</figure>
<script>
Lati.run({
  state: { h: 1 },
  draw(s) {
    const p = Lati.plot("#plot", {
      x: [0, 3.5],
      y: [-4, 12],
      xTicks: [0, 1, 2, 3],
      yTicks: [0, 4, 8, 12]
    });
    const h = s.h;
    const m = 2 + h;          // secant slope through (1,1) and (1+h, (1+h)^2)
    const x2 = 1 + h;
    const y2 = x2 * x2;

    let d = "";
    for (let i = 0; i <= 40; i++) {
      const x = 3.5 * i / 40;
      d += (i ? "L" : "M") + p.x(x) + " " + p.y(x * x) + " ";
    }

    const svg = `
      <path class="k-line" d="${d}"/>
      <line class="k-line k-dash" x1="${p.x(0)}" y1="${p.y(-1)}" x2="${p.x(3.5)}" y2="${p.y(6)}"/>
      <line class="k-line k-on" x1="${p.x(0)}" y1="${p.y(1 - m)}" x2="${p.x(3.5)}" y2="${p.y(1 + 2.5 * m)}"/>
      <circle class="k-dot" cx="${p.x(1)}" cy="${p.y(1)}" r="5"/>
      <circle class="k-dot k-on" cx="${p.x(x2)}" cy="${p.y(y2)}" r="5"/>
      <text class="k-label" x="${p.x(1) - 10}" y="${p.y(1) + 18}">P</text>
      <text class="k-label" x="${p.x(x2) + 8}" y="${p.y(y2) - 8}">Q</text>
      <text class="k-label" x="${p.x(3.5) - 6}" y="${p.y(6) - 8}" text-anchor="end">tangent</text>
    `;
    p.draw(svg);

    return {
      gap: Lati.fmt(h, 2),
      slope: Lati.fmt(m, 2)
    };
  }
});
</script>
```
