```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Each bit doubles the one to its right</figcaption>
  <p class="k-note">A lit cell adds its place value, and the number is the sum of the lit cells.</p>
  <p class="k-ask">What is the biggest number you can make with all 8 bits on? Predict it, then drag the slider to check.</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Eight binary cells with place values 128 down to 1, lit where the bit is 1"></svg>
  <div class="k-readout">
    <span>Binary <b data-out="bin"></b></span>
    <span>Adds <b data-out="sum"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Number <input type="range" name="n" min="0" max="255" step="1" value="5"></label>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { n: 5 },
  draw(s) {
    const n = Lati.clamp(Math.round(+s.n), 0, 255);
    const p = Lati.plot("#plot", { x: [0, 8], y: [0, 3], xTicks: 0, yTicks: 0 });
    let svg = "";
    let bin = "";
    const terms = [];
    for (let c = 0; c < 8; c++) {
      const place = Math.pow(2, 7 - c);
      const on = (n & place) !== 0;
      bin += on ? "1" : "0";
      if (on) terms.push(place);
      const x0 = p.x(c + 0.08);
      const w = p.x(c + 0.92) - x0;
      const y0 = p.y(2.1);
      const h = p.y(0.9) - y0;
      svg += '<rect class="k-cell ' + (on ? "k-on" : "k-off") + '" x="' + x0 + '" y="' + y0 + '" width="' + w + '" height="' + h + '"></rect>';
      svg += '<text class="k-label" text-anchor="middle" dy="0.35em" x="' + p.x(c + 0.5) + '" y="' + p.y(1.5) + '">' + (on ? "1" : "0") + '</text>';
      svg += '<text class="k-label" text-anchor="middle" x="' + p.x(c + 0.5) + '" y="' + p.y(2.6) + '">' + place + '</text>';
    }
    p.draw(svg);
    return {
      bin: bin,
      sum: terms.length ? terms.join("+") + " = " + n : "0"
    };
  }
});
</script>
```
