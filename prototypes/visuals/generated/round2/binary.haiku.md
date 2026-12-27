```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Place values in one byte</figcaption>
  <p class="k-note">Each cell is worth twice the cell to its right, and the lit cells add up to the number.</p>
  <p class="k-ask">Predict the lit cells for 100, then slide to check.</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Eight cells, each worth twice the one to its right, lit where the bit is 1"></svg>
  <div class="k-readout">
    <span>Value <b data-out="value"></b></span>
    <span>Binary <b data-out="bits"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Number <input type="range" name="n" min="0" max="255" step="1" value="0"></label>
  </div>
</figure>
<script>
Lati.run({
  state: { n: 0 },
  draw(s) {
    const p = Lati.plot("#plot", {
      x: [0, 8], y: [0, 3], xTicks: [], yTicks: [], square: false
    });
    const places = [128, 64, 32, 16, 8, 4, 2, 1];
    let svg = "";
    for (let i = 0; i < 8; i++) {
      const bit = (s.n >> (7 - i)) & 1;
      const x = p.x(i + 0.1);
      const w = p.x(i + 0.9) - p.x(i + 0.1);
      const top = p.y(2.2);
      const h = p.y(0.8) - p.y(2.2);
      const cx = p.x(i + 0.5);
      const cls = bit ? "k-shape k-on" : "k-shape k-soft";
      svg += `<rect class="${cls}" x="${x}" y="${top}" width="${w}" height="${h}"></rect>`;
      svg += `<text class="k-label" x="${cx}" y="${p.y(1.5)}" text-anchor="middle">${bit}</text>`;
      svg += `<text class="k-label" x="${cx}" y="${p.y(2.6)}" text-anchor="middle">${places[i]}</text>`;
    }
    p.draw(svg);
    return {
      value: String(s.n),
      bits: s.n.toString(2).padStart(8, "0")
    };
  }
});
</script>
```
