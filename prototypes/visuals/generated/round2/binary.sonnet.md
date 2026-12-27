```lati-html
<figure class="k-figure k-fig">
  <figcaption class="k-title">Each bit doubles the one to its right</figcaption>
  <p class="k-note">Each box has a place value twice its right neighbour's. A lit box adds its value to the total.</p>
  <p class="k-ask">Which whole number lights all 8 boxes at once?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Eight binary digit boxes with place values 128, 64, 32, 16, 8, 4, 2, 1, lit when the bit is 1"></svg>
  <div class="k-readout">
    <span>Number <b data-out="n"></b></span>
    <span>Sum <b data-out="sum"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Number <input type="range" name="n" min="0" max="255" step="1" value="37"></label>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { n: 37 },
  draw(s) {
    const p = Lati.plot("#plot", { x: [0, 8], y: [0, 3], xTicks: [], yTicks: [] });
    const n = Math.round(s.n);
    let svg = "";
    const parts = [];
    for (let i = 0; i < 8; i++) {
      const v = Math.pow(2, 7 - i);
      const on = Math.floor(n / v) % 2 === 1;
      if (on) parts.push(v);
      const x0 = p.x(i + 0.08);
      const x1 = p.x(i + 0.92);
      const yTop = p.y(2);
      const yBot = p.y(1);
      svg += '<rect class="k-shape ' + (on ? "k-on" : "k-off") + '" x="' + x0 + '" y="' + yTop + '" width="' + (x1 - x0) + '" height="' + (yBot - yTop) + '"/>';
      svg += '<text class="k-label" text-anchor="middle" x="' + p.x(i + 0.5) + '" y="' + p.y(2.4) + '">' + v + '</text>';
      svg += '<text class="k-label" text-anchor="middle" x="' + p.x(i + 0.5) + '" y="' + p.y(1.4) + '">' + (on ? 1 : 0) + '</text>';
      svg += '<text class="k-label ' + (on ? "" : "k-soft") + '" text-anchor="middle" x="' + p.x(i + 0.5) + '" y="' + p.y(0.5) + '">' + (on ? "+" + v : "0") + '</text>';
    }
    p.draw(svg);
    return {
      n: String(n),
      sum: parts.length ? parts.join(" + ") : "0"
    };
  }
});
</script>
```
