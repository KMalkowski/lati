```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Balance on a lever</figcaption>
  <p class="k-note">Watch the two turns, weight times distance, as you move the right weight.</p>
  <p class="k-ask">The left side is 2 kg at 2 m. What right distance balances a 1 kg weight?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="A lever with a 2 kg weight on the left and a movable weight on the right, around a pivot"></svg>
  <div class="k-readout">
    <span>Left turn <b data-out="left"></b></span>
    <span>Right turn <b data-out="right"></b></span>
    <span>State <b data-out="state"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Right distance <input type="range" name="dist" min="0.5" max="4.5" step="0.5" value="3" data-unit=" m"></label>
    <div class="k-seg" data-label="Right weight">
      <label><input type="radio" name="w" value="1" checked>1 kg</label>
      <label><input type="radio" name="w" value="2">2 kg</label>
      <label><input type="radio" name="w" value="3">3 kg</label>
    </div>
  </div>
</figure>
<script>
Lati.run({
  state: { dist: 3, w: 1 },
  draw(s) {
    const p = Lati.plot("#plot", { x: [-5, 5], y: [-2, 3], xTicks: [], yTicks: [], square: false });
    const w = Number(s.w);
    const d = Number(s.dist);
    const L = 2 * 2;
    const R = w * d;
    const bal = Math.abs(L - R) < 1e-9;
    const status = bal ? "Balanced" : (R > L ? "Right side down" : "Left side down");
    const svg =
      p.path([[-4.5, 0], [4.5, 0]], "k-line") +
      p.path([[0, 0], [-0.4, -1.2], [0.4, -1.2], [0, 0]], "k-shape") +
      `<circle class="k-dot" cx="${p.x(-2)}" cy="${p.y(0.6)}" r="14"/>` +
      `<text class="k-label" x="${p.x(-2)}" y="${p.y(1.5)}" text-anchor="middle">2 kg</text>` +
      `<circle class="${bal ? "k-dot k-on" : "k-dot"}" cx="${p.x(d)}" cy="${p.y(0.6)}" r="${8 + w * 4}"/>` +
      `<text class="k-label" x="${p.x(d)}" y="${p.y(1.5)}" text-anchor="middle">${w} kg</text>` +
      `<text class="k-label" x="${p.x(0)}" y="${p.y(2.5)}" text-anchor="middle">${status}</text>`;
    p.draw(svg);
    return {
      left: Lati.fmt(L, 1) + " m·kg",
      right: Lati.fmt(R, 1) + " m·kg",
      state: status
    };
  }
});
</script>
```
