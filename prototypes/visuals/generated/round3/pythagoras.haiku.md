```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Squares on the sides of a right triangle</figcaption>
  <p class="k-note">Notice that the two small squares together fill the same area as the big square on the hypotenuse.</p>
  <p class="k-ask">Move the legs. Does the big square's area always equal the two small squares' areas added together?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Right triangle with a square on each side; the hypotenuse square is highlighted"></svg>
  <div class="k-readout">
    <span>a² + b² <b data-out="sum"></b></span>
    <span>c² <b data-out="sc"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Leg a <input type="range" name="a" min="1" max="4" step="0.5" value="3"></label>
    <label class="k-slider">Leg b <input type="range" name="b" min="1" max="4" step="0.5" value="4"></label>
  </div>
</figure>
<script>
Lati.run({
  state: { a: 3, b: 4 },
  draw(s) {
    const a = s.a, b = s.b;
    const c2 = a * a + b * b;
    const p = Lati.plot("#plot", {
      x: [-5, 9], y: [-5, 9], xTicks: [], yTicks: [], square: true
    });
    const pts = arr => arr.map(q => p.x(q[0]) + "," + p.y(q[1])).join(" ");
    const P = [a, 0], Q = [0, b], T = [b, a + b], R = [a + b, a];
    const hyp = [P, R, T, Q];
    const cx = hyp.reduce((t, q) => t + q[0], 0) / 4;
    const cy = hyp.reduce((t, q) => t + q[1], 0) / 4;
    let g = "";
    g += `<polygon class="k-shape" points="${pts([[0,0],[a,0],[a,-a],[0,-a]])}"/>`;
    g += `<polygon class="k-shape" points="${pts([[0,0],[0,b],[-b,b],[-b,0]])}"/>`;
    g += `<polygon class="k-shape k-on" points="${pts(hyp)}"/>`;
    g += `<polygon class="k-line" points="${pts([[0,0], P, Q])}"/>`;
    g += `<text class="k-label" x="${p.x(a/2)}" y="${p.y(-a/2)}" text-anchor="middle">a²</text>`;
    g += `<text class="k-label" x="${p.x(-b/2)}" y="${p.y(b/2)}" text-anchor="middle">b²</text>`;
    g += `<text class="k-label" x="${p.x(cx)}" y="${p.y(cy)}" text-anchor="middle">c²</text>`;
    p.draw(g);
    return {
      sum: Lati.fmt(c2 - 0 === c2 ? a * a + b * b : 0, 1),
      sc: Lati.fmt(Math.hypot(a, b) ** 2, 1)
    };
  }
});
</script>
```
