```lati-html
<figure class="k-fig">
<figcaption class="k-title">Cosine and sine as coordinates</figcaption>
<p class="k-note">The dot sits on the unit circle. Its horizontal and vertical distances from the centre are the cosine and sine.</p>
<p class="k-ask">Drag the angle to 90°. What are the x and y coordinates of the dot?</p>
<svg class="k-stage" id="plot" role="img" aria-label="Unit circle with a dot at the chosen angle, projected onto both axes"></svg>
<div class="k-readout">
<span>cos (x) <b data-out="cos"></b></span>
<span>sin (y) <b data-out="sin"></b></span>
</div>
<div class="k-controls">
<label class="k-slider">Angle <input type="range" name="deg" min="0" max="360" step="1" value="30" data-unit="°"></label>
</div>
</figure>
<script>
Lati.run({
  state: { deg: 30 },
  draw(s, why) {
    const deg = Number(s.deg);
    const t = deg * Math.PI / 180;
    const c = Math.cos(t);
    const si = Math.sin(t);
    const p = Lati.plot("#plot", {
      x: [-1.4, 1.4], y: [-1.4, 1.4],
      xTicks: [-1, 1], yTicks: [-1, 1], square: true
    });
    const r = p.x(1) - p.x(0);
    const px = p.x(c), py = p.y(si);
    const svg =
      `<line x1="${p.x(-1.4)}" y1="${p.y(0)}" x2="${p.x(1.4)}" y2="${p.y(0)}" class="k-line k-soft"/>` +
      `<line x1="${p.x(0)}" y1="${p.y(-1.4)}" x2="${p.x(0)}" y2="${p.y(1.4)}" class="k-line k-soft"/>` +
      `<circle cx="${p.x(0)}" cy="${p.y(0)}" r="${r}" class="k-line k-soft" fill="none"/>` +
      `<line x1="${px}" y1="${py}" x2="${px}" y2="${p.y(0)}" class="k-line k-dash"/>` +
      `<line x1="${px}" y1="${py}" x2="${p.x(0)}" y2="${py}" class="k-line k-dash"/>` +
      `<line x1="${p.x(0)}" y1="${p.y(0)}" x2="${px}" y2="${py}" class="k-line k-on"/>` +
      `<circle cx="${px}" cy="${py}" r="6" class="k-dot k-on"/>` +
      `<text x="${px}" y="${p.y(0) + 16}" text-anchor="middle" class="k-label">cos</text>` +
      `<text x="${p.x(0) + 8}" y="${py - 8}" class="k-label">sin</text>`;
    p.draw(svg);
    return {
      cos: Lati.fmt(c, 2),
      sin: Lati.fmt(si, 2)
    };
  }
});
</script>
```
