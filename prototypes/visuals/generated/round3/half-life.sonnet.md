```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Half-life: half of what remains goes</figcaption>
  <p class="k-note">Each step removes half of what is left, so the bars shrink by less and less.</p>
  <p class="k-ask">After 4 half-lives, about how much of the original is left, and will it ever hit zero?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Bars showing the percent of a substance remaining after each half-life"></svg>
  <div class="k-readout">
    <span>Half-lives <b data-out="n"></b></span>
    <span>Left <b data-out="left"></b></span>
    <span>Gone <b data-out="gone"></b></span>
    <span>Zero yet? <b data-out="zero"></b></span>
  </div>
  <div class="k-controls">
    <div class="k-stepper" data-count="8"></div>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { step: 0 },
  draw(s) {
    const p = Lati.plot("#plot", {
      x: [-0.6, 7.6],
      y: [0, 118],
      xTicks: [0, 1, 2, 3, 4, 5, 6, 7],
      yTicks: [0, 50, 100]
    });
    const val = n => 100 / Math.pow(2, n);
    const w = 0.3;
    let svg = "";
    for (let n = 0; n <= s.step; n++) {
      const v = val(n);
      const cur = n === s.step;
      const x0 = p.x(n - w), x1 = p.x(n + w);
      if (cur && n > 0) {
        svg += `<rect class="k-shape k-dash k-off" x="${x0}" y="${p.y(100)}" width="${x1 - x0}" height="${p.y(v) - p.y(100)}"/>`;
      }
      svg += `<rect class="k-shape ${cur ? "k-on" : "k-soft"}" x="${x0}" y="${p.y(v)}" width="${x1 - x0}" height="${Math.max(p.y(0) - p.y(v), 1)}"/>`;
    }
    const v = val(s.step);
    const d = v >= 100 ? 0 : v >= 10 ? 1 : 2;
    svg += `<text class="k-label" x="${p.x(s.step)}" y="${p.y(v) - 6}" text-anchor="middle">${Lati.fmt(v, d)}%</text>`;
    p.draw(svg);
    return {
      n: String(s.step),
      left: Lati.fmt(v, d) + "%",
      gone: Lati.fmt(100 - v, 2) + "%",
      zero: "No"
    };
  }
});
</script>
```
