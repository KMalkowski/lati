```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Secant slopes approach the tangent slope</figcaption>
  <p class="k-note">Move Q toward P. The line through both points turns into the tangent at P.</p>
  <p class="k-ask">As the gap h gets smaller, what does the secant slope approach?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Curve y = x squared with a secant line through P and Q and the dashed tangent at P"></svg>
  <div class="k-readout">
    <span>Gap h <b data-out="h"></b></span>
    <span>Secant slope <b data-out="sec"></b></span>
    <span>Tangent slope <b data-out="tan"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Gap h <input type="range" name="h" min="0.01" max="1" step="0.01" value="1"></label>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { h: 1 },
  draw(s, why) {
    const h = Number(s.h);
    const p = Lati.plot("#plot", {
      x: [-0.5, 2.5],
      y: [-4, 7],
      xTicks: [],
      yTicks: [],
      square: false
    });

    const f = (x) => x * x;
    const X = (v) => Lati.fmt(p.x(v), 1);
    const Y = (v) => Lati.fmt(p.y(v), 1);

    // Curve y = x^2 sampled across the plot
    let curveD = "";
    for (let i = 0; i <= 60; i++) {
      const x = -0.5 + i * 3 / 60;
      curveD += (i === 0 ? "M" : "L") + X(x) + " " + Y(f(x)) + " ";
    }

    // Point P fixed at x = 1
    const px = 1, py = f(1);
    // Point Q at x = 1 + h
    const qx = 1 + h, qy = f(qx);

    // Secant slope = (f(1+h) - f(1)) / h = 2 + h
    const secM = (qy - py) / h;
    // Tangent slope at x = 1 is f'(1) = 2
    const tanM = 2;

    const lineD = (m) =>
      "M" + X(-0.5) + " " + Y(py + m * (-0.5 - px)) +
      " L" + X(2.5) + " " + Y(py + m * (2.5 - px));

    const svg =
      '<path class="k-line" d="' + curveD + '"/>' +
      '<path class="k-line k-dash" d="' + lineD(tanM) + '"/>' +
      '<path class="k-line k-on" d="' + lineD(secM) + '"/>' +
      '<circle class="k-dot" cx="' + X(px) + '" cy="' + Y(py) + '" r="4"/>' +
      '<circle class="k-dot k-on" cx="' + X(qx) + '" cy="' + Y(qy) + '" r="4"/>' +
      '<text class="k-label" x="' + (Number(X(px)) + 6) + '" y="' + (Number(Y(py)) + 16) + '">P</text>' +
      '<text class="k-label k-on" x="' + (Number(X(qx)) + 6) + '" y="' + (Number(Y(qy)) - 6) + '">Q</text>';

    p.draw(svg);

    return {
      h: Lati.fmt(h, 2),
      sec: Lati.fmt(secM, 2),
      tan: Lati.fmt(tanM, 2)
    };
  }
});
</script>
```
