```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Cosine and sine are coordinates</figcaption>
  <p class="k-note">The point on the circle has x = cos and y = sin. Watch the two legs as the point moves.</p>
  <p class="k-ask">Before you move it: at 150°, will x be positive or negative? And y? Predict, then check.</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Unit circle with a point at an angle, showing its x and y distances as cosine and sine" data-drag="xy"></svg>
  <div class="k-readout">
    <span>Angle <b data-out="angle"></b></span>
    <span>cos (x) <b data-out="cos"></b></span>
    <span>sin (y) <b data-out="sin"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Angle <input type="range" name="angle" min="0" max="360" step="1" value="40" data-unit="°"></label>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { angle: 40 },
  draw(s) {
    const p = Lati.plot("#plot", { x: [-1.4, 1.4], y: [-1.4, 1.4], xTicks: [-1, 0, 1], yTicks: [-1, 0, 1], square: true });
    const rad = s.angle * Math.PI / 180;
    const c = Math.cos(rad), n = Math.sin(rad);

    const circ = [];
    for (let a = 0; a <= 360; a += 4) {
      const r = a * Math.PI / 180;
      circ.push(p.x(Math.cos(r)) + "," + p.y(Math.sin(r)));
    }

    const arc = [];
    const steps = Math.max(2, Math.round(s.angle / 4));
    for (let i = 0; i <= steps; i++) {
      const r = (s.angle * i / steps) * Math.PI / 180;
      arc.push(p.x(0.25 * Math.cos(r)) + "," + p.y(0.25 * Math.sin(r)));
    }

    const sinSide = c >= 0 ? 0.12 : -0.12;
    const sinAnchorX = c + sinSide;
    const cosLabelY = n >= 0 ? -0.14 : 0.2;

    let svg = "";
    svg += '<polyline class="k-line k-soft" points="' + circ.join(" ") + '"/>';
    svg += '<polyline class="k-line k-soft" points="' + arc.join(" ") + '"/>';
    svg += '<line class="k-line k-soft" x1="' + p.x(0) + '" y1="' + p.y(0) + '" x2="' + p.x(c) + '" y2="' + p.y(n) + '"/>';
    svg += '<line class="k-line k-dash" x1="' + p.x(c) + '" y1="' + p.y(0) + '" x2="' + p.x(c) + '" y2="' + p.y(n) + '"/>';
    svg += '<line class="k-line k-on" x1="' + p.x(0) + '" y1="' + p.y(0) + '" x2="' + p.x(c) + '" y2="' + p.y(0) + '"/>';
    svg += '<text class="k-label" x="' + p.x(c / 2) + '" y="' + p.y(cosLabelY) + '">cos</text>';
    svg += '<text class="k-label" x="' + p.x(sinAnchorX) + '" y="' + p.y(n / 2) + '">sin</text>';
    svg += p.handle(c, n, "θ", Math.round(s.angle) + "°", "pt");
    p.draw(svg);

    const clean = v => Lati.fmt(Math.abs(v) < 0.005 ? 0 : v, 2);
    return {
      angle: Math.round(s.angle) + "°",
      cos: clean(c),
      sin: clean(n)
    };
  },
  drag(s, d) {
    let a = Math.atan2(d.y, d.x) * 180 / Math.PI;
    a = (a + 360) % 360;
    s.angle = Lati.clamp(Math.round(a), 0, 360);
  }
});
</script>
```
