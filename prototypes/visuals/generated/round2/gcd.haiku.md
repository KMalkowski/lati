```lati-html
<figure class="k-fig">
<figcaption class="k-title">Euclid's algorithm: divide, keep the remainder</figcaption>
<p class="k-note">Each step fits copies of the smaller number into the larger one. The leftover becomes the new smaller number.</p>
<p class="k-ask">How many 18s fit into 48, and what is left over?</p>
<svg class="k-stage" id="plot" role="img" aria-label="Top bar 48 split into copies of the bottom bar with a leftover piece"></svg>
<div class="k-readout">
<span>Divide <b data-out="divide"></b></span>
<span>Remainder <b data-out="rem"></b></span>
<span>Next <b data-out="next"></b></span>
</div>
<div class="k-controls">
<div class="k-stepper" data-count="4"></div>
</div>
</figure>
<script>
const a0 = 48, b0 = 18;
const divs = [];
let x = a0, y = b0;
while (true) {
  const q = Math.floor(x / y), r = x % y;
  divs.push({ a: x, b: y, q, r });
  if (r === 0) break;
  x = y; y = r;
}

Lati.run({
  state: { step: 0 },
  draw(s) {
    const p = Lati.plot("#plot", { x: [0, 54], y: [0, 2.4], xTicks: [], yTicks: [], square: false });
    const rect = (x0, x1, y0, y1, cls) =>
      `<rect class="${cls}" x="${p.x(x0)}" y="${p.y(y1)}" width="${p.x(x1) - p.x(x0)}" height="${p.y(y0) - p.y(y1)}"/>`;
    const txt = (x0, y0, t) => `<text class="k-label" x="${p.x(x0)}" y="${p.y(y0)}">${t}</text>`;

    const d = s.step === 0 ? null : divs[s.step - 1];
    const A = d ? d.a : a0;
    const B = d ? d.b : b0;

    let svg = rect(0, A, 1.2, 2, "k-line") + rect(0, B, 0.2, 0.8, "k-line")
            + txt(A + 1, 1.6, A) + txt(B + 1, 0.5, B);

    if (d) {
      for (let i = 0; i < d.q; i++) {
        svg += rect(i * B, (i + 1) * B, 1.2, 2, "k-shape");
      }
      svg += txt(0, 2.25, d.q + " × " + B);
      if (d.r > 0) {
        svg += rect(d.q * B, A, 1.2, 2, "k-shape k-on");
        svg += txt(d.q * B, 2.25, "left " + d.r);
      }
    }

    return {
      divide: d ? `${A} ÷ ${B} = ${d.q} r ${d.r}` : "start: 48 and 18",
      rem: d ? String(d.r) : "?",
      next: d ? (d.r === 0 ? `stop, GCD = ${B}` : `${B} and ${d.r}`) : "?",
      svg
    };
  }
});
</script>
```
