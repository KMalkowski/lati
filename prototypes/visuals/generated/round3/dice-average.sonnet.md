```lati-html
<figure class="k-fig">
  <figcaption class="k-title">The average of dice rolls settles at 3.5</figcaption>
  <p class="k-note">The line is the running average of every roll so far. Watch how much it swings early compared with late.</p>
  <p class="k-ask">How far from 3.5 will the average be after 300 rolls, compared with now?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Running average of dice rolls against the number of rolls, with a dashed line at 3.5"></svg>
  <div class="k-readout">
    <span>Rolls <b data-out="n"></b></span>
    <span>Average <b data-out="avg"></b></span>
    <span>Off by <b data-out="off"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Rolls <input type="range" name="n" min="1" max="300" step="1" value="5"></label>
    <button class="k-play">Roll more</button>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
const r = Lati.rng(7);
const avg = [];
let sum = 0;
for (let i = 1; i <= 300; i++) {
  sum += Math.floor(r() * 6) + 1;
  avg.push(sum / i);
}
Lati.run({
  state: { n: 5, avg: avg },
  draw(s) {
    const n = Math.max(1, Math.min(300, Math.floor(s.n)));
    const p = Lati.plot("#plot", { x: [0, 300], y: [1, 6], xTicks: [0, 100, 200, 300], yTicks: [1, 2, 3, 4, 5, 6] });
    const pts = [];
    for (let i = 1; i <= n; i++) pts.push([i, s.avg[i - 1]]);
    const a = s.avg[n - 1];
    const guide = '<line class="k-line k-dash" x1="' + p.x(0) + '" x2="' + p.x(300) + '" y1="' + p.y(3.5) + '" y2="' + p.y(3.5) + '"/>' +
      '<text class="k-label" x="' + (p.x(2) + 4) + '" y="' + (p.y(3.5) - 6) + '">3.5</text>';
    const line = n > 1 ? p.path(pts, "k-line k-on") : "";
    const dot = '<circle class="k-dot k-on" cx="' + p.x(n) + '" cy="' + p.y(a) + '" r="5"/>';
    p.draw(guide + line + dot);
    return {
      n: String(n),
      avg: Lati.fmt(a, 2),
      off: Lati.fmt(Math.abs(a - 3.5), 2)
    };
  },
  tick(s, seconds) {
    s.n = Math.min(300, s.n + seconds * 30);
    return s.n < 300;
  }
});
</script>
```
