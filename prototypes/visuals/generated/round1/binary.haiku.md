```lati-html
<figure class="k-fig">
<figcaption class="k-title">Place values</figcaption>
<p class="k-note">Each cell is worth double the cell on its right. The lit cells add up to the number.</p>
<p class="k-ask">Predict which cells light up for 200. Then drag the slider to check.</p>
<svg class="k-stage" id="plot" role="img" aria-label="Eight cells, each worth double the one to its right, lit where the bit is 1"></svg>
<div class="k-readout"><span>Value <b data-out="value"></b></span><span>Binary <b data-out="bits"></b></span></div>
<div class="k-controls">
<label class="k-slider">Number <input type="range" name="n" min="0" max="255" step="1" value="37"></label>
<button class="k-reset">Reset</button>
</div>
</figure>
<script>
Lati.run({
  state: { n: 37 },
  draw(s) {
    const p = Lati.plot("#plot", { x: [0, 8], y: [0, 2], xTicks: [], yTicks: [], square: false });
    const bin = s.n.toString(2).padStart(8, "0");
    let svg = "";
    for (let c = 0; c < 8; c++) {
      const on = bin[c] === "1";
      const place = 2 ** (7 - c);
      const x = p.x(c + 0.1);
      const w = p.x(c + 0.9) - p.x(c + 0.1);
      const top = p.y(1.6);
      const h = p.y(0.4) - p.y(1.6);
      svg += `<rect class="k-cell ${on ? "k-on" : "k-off"}" x="${x}" y="${top}" width="${w}" height="${h}" rx="6"/>`;
      svg += `<text class="k-label" x="${x + w / 2}" y="${top + h / 2 + 5}" text-anchor="middle">${bin[c]}</text>`;
      svg += `<text class="k-label" x="${x + w / 2}" y="${p.y(0.2)}" text-anchor="middle">${place}</text>`;
    }
    p.draw(svg);
    return { value: String(s.n), bits: bin };
  }
});
</script>
```
