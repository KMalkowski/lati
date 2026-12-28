```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Squares on the sides of a right triangle</figcaption>
  <p class="k-note">Each side of the triangle carries a square, and each square's area is shown below.</p>
  <p class="k-ask">When you lengthen either short side, how does the area of the green square compare with the other two squares put together?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="A right triangle with a square drawn on each of its three sides"></svg>
  <div class="k-readout">
    <span>Area a² <b data-out="a2"></b></span>
    <span>Area b² <b data-out="b2"></b></span>
    <span>Area c² <b data-out="c2"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Short side a <input type="range" name="a" min="1" max="6" step="0.5" value="2"></label>
    <label class="k-slider">Short side b <input type="range" name="b" min="1" max="6" step="0.5" value="3"></label>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { a: 2, b: 3 },
  draw(s) {
    const a = s.a, b = s.b;
    const p = Lati.plot("#plot", { x: [-8, 14], y: [-8, 14], xTicks: [], yTicks: [], square: true });
    const pts = arr => arr.map(q => p.x(q[0]) + "," + p.y(q[1])).join(" ");
    const sqA = [[0,0],[a,0],[a,-a],[0,-a]];
    const sqB = [[0,0],[0,b],[-b,b],[-b,0]];
    const sqC = [[a,0],[0,b],[b,a+b],[a+b,a]];
    const tri = [[0,0],[a,0],[0,b],[0,0]];
    const mark = [[0.6,0],[0.6,0.6],[0,0.6]];
    const hyp = Math.sqrt(a * a + b * b);
    const cx = a / 2 + b + 0.9 * b / hyp;
    const cy = b / 2 + a + 0.9 * a / hyp;
    const svg =
      '<polygon class="k-shape" points="' + pts(sqA) + '"/>' +
      '<polygon class="k-shape" points="' + pts(sqB) + '"/>' +
      '<polygon class="k-shape k-on" points="' + pts(sqC) + '"/>' +
      p.path(tri, "k-line") +
      p.path(mark, "k-line k-soft") +
      '<text class="k-label" text-anchor="middle" x="' + p.x(a/2) + '" y="' + p.y(-a - 0.9) + '">a²</text>' +
      '<text class="k-label" text-anchor="end" x="' + p.x(-b - 0.3) + '" y="' + p.y(b/2) + '">b²</text>' +
      '<text class="k-label" text-anchor="middle" x="' + p.x(cx) + '" y="' + p.y(cy) + '">c²</text>';
    p.draw(svg);
    const c2 = (0 - a) * (0 - a) + (b - 0) * (b - 0);
    return {
      a2: Lati.fmt(a * a, 2),
      b2: Lati.fmt(b * b, 2),
      c2: Lati.fmt(c2, 2)
    };
  }
});
</script>
```
