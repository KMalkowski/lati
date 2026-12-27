```lati-html
<figure class="k-fig">
<figcaption class="k-title">Period depends on length, not mass</figcaption>
<p class="k-note">Watch the bob get heavier: the swing rate stays the same. Only the rod length sets it.</p>
<p class="k-ask">Predict: make the bob heavier. Does the period change?</p>
<svg class="k-stage" id="plot" role="img" aria-label="A pendulum swinging from a pivot. Heavier bobs are drawn larger."></svg>
<div class="k-readout">
<span>Period <b data-out="T"></b></span>
<span>Mass <b data-out="mass"></b></span>
</div>
<div class="k-controls">
<label class="k-slider">Length <input type="range" name="cm" min="20" max="200" step="5" value="100" data-unit=" cm"></label>
<div class="k-seg" data-label="Mass">
<label><input type="radio" name="m" value="0.5" checked>Light</label>
<label><input type="radio" name="m" value="5">Heavy</label>
</div>
<button class="k-play">Swing</button>
</div>
<p class="k-foot">Period from T = 2π√(L/g), with g = 9.8 m/s². Mass is not in the formula. The masses 0.5 kg and 5 kg are illustrative.</p>
</figure>
<script>
Lati.run({
  state: { cm: 100, m: "0.5", t: 0 },
  draw(s, why) {
    const L = s.cm / 100;
    const m = Number(s.m);
    const T = 2 * Math.PI * Math.sqrt(L / 9.8);
    const theta = 0.35 * Math.cos(2 * Math.PI * s.t / T);
    const bx = L * Math.sin(theta);
    const by = -L * Math.cos(theta);
    const r = 0.03 + 0.03 * Math.sqrt(m);
    const p = Lati.plot("#plot", {
      x: [-1.5, 1.5],
      y: [-2.3, 0.3],
      xTicks: [],
      yTicks: [],
      square: true
    });
    const rPx = p.x(r) - p.x(0);
    const svg =
      `<line class="k-line" x1="${p.x(-0.3)}" y1="${p.y(0)}" x2="${p.x(0.3)}" y2="${p.y(0)}"/>` +
      `<line class="k-line" x1="${p.x(0)}" y1="${p.y(0)}" x2="${p.x(bx)}" y2="${p.y(by)}"/>` +
      `<circle class="k-dot" cx="${p.x(0)}" cy="${p.y(0)}" r="4"/>` +
      `<circle class="k-shape k-on" cx="${p.x(bx)}" cy="${p.y(by)}" r="${rPx}"/>`;
    p.draw(svg);
    return { T: Lati.fmt(T, 2) + " s", mass: m + " kg" };
  },
  tick(s, seconds) {
    s.t += seconds;
    return s.t < 8;
  }
});
</script>
```
