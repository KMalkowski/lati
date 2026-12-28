```lati-html
<figure class="k-fig">
<figcaption class="k-title">Half-life: halving, never zero</figcaption>
<p class="k-note">Each half-life cuts the remaining amount in half, so the curve drops fast and then flattens toward zero without touching it.</p>
<p class="k-ask">What fraction is left after 3 half-lives?</p>
<svg class="k-stage" id="plot" role="img" aria-label="Fraction remaining against half-lives elapsed, halving at each half-life"></svg>
<div class="k-readout"><span>Left <b data-out="left"></b></span><span>Amount <b data-out="amount"></b></span></div>
<div class="k-controls">
<label class="k-slider">Half-lives <input type="range" name="n" min="0" max="6" step="1" value="0"></label>
</div>
<p class="k-foot">Illustrative: the starting amount is 100 units.</p>
</figure>
<script>
Lati.run({
  state: { n: 0 },
  draw(s) {
    const p = Lati.plot("#plot", {
      x: [0, 6], y: [0, 1],
      xTicks: [0, 1, 2, 3, 4, 5, 6],
      yTicks: [0, 0.5, 1]
    });
    let d = "";
    for (let i = 0; i <= 60; i++) {
      const t = i / 10;
      const v = Math.pow(0.5, t);
      d += (i ? "L" : "M") + p.x(t).toFixed(1) + " " + p.y(v).toFixed(1);
    }
    const n = s.n;
    const v = Math.pow(0.5, n);
    const px = Number(p.x(n).toFixed(1));
    const py = Number(p.y(v).toFixed(1));
    // Keep the label inside the drawing: below the dot when it sits at the top,
    // to the left when it sits at the right edge.
    const atTop = n <= 1;
    const atRight = n >= 4;
    const lx = atRight ? px - 10 : px + 10;
    const ly = atTop ? py + 20 : py - 10;
    const anchor = atRight ? "end" : "start";
    const svg =
      '<path d="' + d + '" class="k-line"/>' +
      '<line x1="' + px + '" y1="' + p.y(0).toFixed(1) + '" x2="' + px + '" y2="' + py + '" class="k-line k-dash"/>' +
      '<circle cx="' + px + '" cy="' + py + '" r="6" class="k-dot k-on"/>' +
      '<text x="' + lx + '" y="' + ly + '" text-anchor="' + anchor + '" class="k-label">now</text>';
    p.draw(svg);
    return {
      left: Lati.fmt(v * 100, 1) + "%",
      amount: Lati.fmt(100 * v, 1)
    };
  }
});
</script>
```
