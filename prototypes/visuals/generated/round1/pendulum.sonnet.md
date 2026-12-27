```lati-html
<figure class="k-fig">
  <figcaption class="k-title">A pendulum's period depends on length, not mass</figcaption>
  <p class="k-note">The green bar is the period T, the time for one full swing back and forth.</p>
  <p class="k-ask">If you make the bob heavier, does T get longer, shorter, or stay the same? What about a longer string?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="A pendulum bob on a rod above a green bar whose length shows the period"></svg>
  <div class="k-readout">
    <span>Length <b data-out="len"></b></span>
    <span>Mass <b data-out="mass"></b></span>
    <span>Period T <b data-out="period"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Length <input type="range" name="len" min="0.25" max="2" step="0.05" value="1" data-unit=" m"></label>
    <label class="k-slider">Mass <input type="range" name="mass" min="0.2" max="2" step="0.1" value="1" data-unit=" kg"></label>
    <button class="k-play">Swing</button>
  </div>
  <p class="k-foot">Small swing (about 17°) and g = 9.81 m/s². The bob's size only hints at its mass.</p>
</figure>
<script>
Lati.run({
  state: { len: 1, mass: 1, phase: 0, clock: 0 },
  draw(s, why) {
    const g = 9.81;
    const T = 2 * Math.PI * Math.sqrt(s.len / g);
    const theta = 0.3 * Math.cos(s.phase);
    const p = Lati.plot("#plot", { x: [-1.5, 1.5], y: [-2.8, 0.2], square: true });
    const bx = s.len * Math.sin(theta);
    const by = -s.len * Math.cos(theta);
    const r = p.x(0.08 + 0.08 * s.mass) - p.x(0);
    const barStart = -1.3;
    const barEnd = barStart + T * 0.8;
    const svg =
      `<line class="k-line k-soft k-dash" x1="${p.x(0)}" y1="${p.y(0)}" x2="${p.x(0)}" y2="${p.y(-s.len)}"/>` +
      `<line class="k-line" x1="${p.x(-0.3)}" y1="${p.y(0)}" x2="${p.x(0.3)}" y2="${p.y(0)}"/>` +
      `<line class="k-line" x1="${p.x(0)}" y1="${p.y(0)}" x2="${p.x(bx)}" y2="${p.y(by)}"/>` +
      `<circle class="k-dot" cx="${p.x(bx)}" cy="${p.y(by)}" r="${r}"/>` +
      `<line class="k-line k-soft k-dash" x1="${p.x(barStart)}" y1="${p.y(-2.55)}" x2="${p.x(1.1)}" y2="${p.y(-2.55)}"/>` +
      `<line class="k-line k-on" x1="${p.x(barStart)}" y1="${p.y(-2.55)}" x2="${p.x(barEnd)}" y2="${p.y(-2.55)}"/>` +
      `<text class="k-label" x="${p.x(barStart)}" y="${p.y(-2.35)}">period T</text>`;
    p.draw(svg);
    return {
      len: Lati.fmt(s.len, 2) + " m",
      mass: Lati.fmt(s.mass, 1) + " kg",
      period: Lati.fmt(T, 2) + " s"
    };
  },
  tick(s, seconds) {
    const T = 2 * Math.PI * Math.sqrt(s.len / 9.81);
    s.phase += 2 * Math.PI * seconds / T;
    s.clock += seconds;
    return s.clock < 60;
  }
});
</script>
```
