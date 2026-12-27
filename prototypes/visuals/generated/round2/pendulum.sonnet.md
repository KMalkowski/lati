```lati-html
<figure class="k-fig">
  <figcaption class="k-title">A pendulum's period depends on length, not bob weight</figcaption>
  <p class="k-note">Watch how long one full swing takes as you change the string and the bob.</p>
  <p class="k-ask">Make the bob 4 times heavier, then the string 4 times longer. Which one changes the period, and by how much?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="A pendulum with a string and a bob hanging from a fixed support, released from the side"></svg>
  <div class="k-readout">
    <span>Length <b data-out="len"></b></span>
    <span>Mass <b data-out="mass"></b></span>
    <span>Period T <b data-out="per"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Length <input type="range" name="L" min="0.5" max="2" step="0.05" value="0.5" data-unit="m"></label>
    <label class="k-slider">Mass <input type="range" name="m" min="0.5" max="2" step="0.1" value="0.5" data-unit="kg"></label>
    <button class="k-play">Swing</button>
  </div>
</figure>
<script>
Lati.run({
  state: { L: 0.5, m: 0.5, ph: 0 },
  draw(s) {
    const g = 9.81;
    const T = 2 * Math.PI * Math.sqrt(s.L / g);
    const amp = 0.3;
    const th = amp * Math.cos(s.ph);
    const p = Lati.plot("#plot", { x: [-1.2, 1.2], y: [-2.4, 0.3], xTicks: [], yTicks: [] });
    const px = p.x(0), py = p.y(0);
    const bx = p.x(s.L * Math.sin(th)), by = p.y(-s.L * Math.cos(th));
    const r = 8 + 6 * s.m;
    const svg =
      `<line class="k-line k-dash k-soft" x1="${px}" y1="${py}" x2="${px}" y2="${p.y(-2.2)}"/>` +
      `<line class="k-line" x1="${p.x(-0.3)}" y1="${py}" x2="${p.x(0.3)}" y2="${py}"/>` +
      `<line class="k-line" x1="${px}" y1="${py}" x2="${bx}" y2="${by}"/>` +
      `<circle class="k-shape" cx="${bx}" cy="${by}" r="${r}"/>` +
      `<text class="k-label" x="${bx + r + 6}" y="${by + 4}">${Lati.fmt(s.m, 1)} kg</text>`;
    p.draw(svg);
    return {
      len: Lati.fmt(s.L, 2) + " m",
      mass: Lati.fmt(s.m, 1) + " kg",
      per: Lati.fmt(T, 2) + " s"
    };
  },
  tick(s, seconds) {
    const T = 2 * Math.PI * Math.sqrt(s.L / 9.81);
    s.ph += 2 * Math.PI * seconds / T;
    return true;
  }
});
</script>
```
