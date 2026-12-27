```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Euclid's algorithm: replace the larger with the remainder</figcaption>
  <p class="k-note">Each step keeps the smaller number and replaces the larger with the remainder. The last nonzero number is the GCD.</p>
  <p class="k-ask">Predict the remainder of 252 ÷ 105, then press step to check.</p>
  <div class="k-cells">
    <span class="k-cell" data-out="c0"></span>
    <span class="k-cell" data-out="c1"></span>
    <span class="k-cell" data-out="c2"></span>
    <span class="k-cell" data-out="c3"></span>
    <span class="k-cell" data-out="c4"></span>
  </div>
  <div class="k-readout">
    <span>Division <b data-out="div"></b></span>
    <span>GCD <b data-out="gcd"></b></span>
  </div>
  <div class="k-controls">
    <div class="k-stepper" data-count="steps"></div>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { step: 0 },
  draw(s) {
    const r = [252, 105];
    for (let j = 2; j < 5; j++) r[j] = r[j - 2] % r[j - 1];
    const d = Lati.clamp(s.step || 0, 0, 3);
    const out = {};
    for (let j = 0; j < 5; j++) {
      out["c" + j] = j <= d + 1 ? String(r[j]) : "?";
    }
    out.div = d === 0
      ? "none yet"
      : `${r[d - 1]} mod ${r[d]} = ${r[d - 1] % r[d]}`;
    out.gcd = d >= 1 && r[d + 1] === 0 ? String(r[d]) : "–";
    return out;
  }
});
</script>
```
