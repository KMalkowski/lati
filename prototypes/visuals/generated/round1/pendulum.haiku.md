```lati-html
<figure class="k-fig">
<figcaption class="k-title">Period depends on length, not mass</figcaption>
<p class="k-note">Both bobs hang from equal lengths of string. Only the right bob's mass changes.</p>
<p class="k-ask">Make the right bob heavier. Do the two pendulums still swing in step?</p>
<svg class="k-stage" id="plot" role="img" aria-label="Two pendulums of equal length swinging together, one light and one heavy"></svg>
<div class="k-readout"><span>Length <b data-out="len"></b></span><span>Period <b data-out="period"></b></span></div>
<div class="k-controls">
<label class="k-slider">Length (m) <input type="range" name="len" min="0.2" max="2" step="0.1" value="1"></label>
<div class="k-seg" data-label="Right bob"><label><input type="radio" name="mass" value="0.2" checked>Light</label><label><input type="radio" name="mass" value="2">Heavy</label></div>
<button class="k-play">Play</button>
</div>
<p class="k-foot">Swing is about 20°, for illustration. Period from T = 2π√(L/g), g = 9.8 m/s².</p>
</figure>
<script>
Lati.run({
  state: { len: 1, mass: 0.2, t: 0 },
  draw(s, why) {
    const m = Number(s.mass);
    const T = 2 * Math.PI * Math.sqrt(s.len / 9.8);
    const th = 0.35 * Math.cos(2 * Math.PI * s.t / T);
    const p = Lati.plot("#plot", { x: [-1.6, 1.6], y: [-2.2, 0.3], xTicks: [], yTicks: [], square: true });
    let svg = "";
    const bob = (px, mass, name) => {
      const bx = px + s.len * Math.sin(th);
      const by = -s.len * Math.cos(th);
      const r = 7 + mass * 4;
      svg += `<line class="k-line" x1="${p.x(px)}" y1="${p.y(0)}" x2="${p.x(bx)}" y2="${p.y(by)}"/>`;
      svg += `<circle class="k-dot" cx="${p.x(bx)}" cy="${p.y(by)}" r="${r}"/>`;
      svg += `<circle class="k-dot" cx="${p.x(px)}" cy="${p.y(0)}" r="3"/>`;
      svg += `<text class="k-label" x="${p.x(px)}" y="${p.y(0.18)}" text-anchor="middle">${name}</text>`;
    };
    bob(-0.8, 0.2, "Light");
    bob(0.8, m, m < 1 ? "Light" : "Heavy");
    p.draw(svg);
    return { len: Lati.fmt(s.len, 1) + " m", period: Lati.fmt(T, 2) + " s" };
  },
  tick(s, seconds) {
    s.t += seconds;
    return true;
  }
});
</script>
```
