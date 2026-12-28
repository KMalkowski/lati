```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Cosine is x, sine is y</figcaption>
  <p class="k-note">The point stays on the unit circle. Its horizontal distance from the origin is cos, and its vertical distance is sin.</p>
  <p class="k-ask">Before you move the slider: at 90°, what are x and y?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Unit circle with a point at the chosen angle, showing its x and y coordinates"></svg>
  <div class="k-readout">
    <span>Angle <b data-out="deg"></b></span>
    <span>x = cos <b data-out="c"></b></span>
    <span>y = sin <b data-out="s"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Angle <input type="range" name="deg" min="0" max="360" step="5" value="30" data-unit="°"></label>
  </div>
</figure>
<script>
Lati.run({
  state: { deg: 30 },
  draw(s) {
    const p = Lati.plot("#plot", {
      x: [-1.3, 1.3], y: [-1.3, 1.3],
      xTicks: [-1, 0, 1], yTicks: [-1, 0, 1],
      square: true
    });
    const t = s.deg * Math.PI / 180;
    const c = Math.abs(Math.cos(t)) < 1e-9 ? 0 : Math.cos(t);
    const sn = Math.abs(Math.sin(t)) < 1e-9 ? 0 : Math.sin(t);

    const ring = [];
    for (let i = 0; i <= 120; i++) {
      const a = i * 2 * Math.PI / 120;
      ring.push([Math.cos(a), Math.sin(a)]);
    }

    let svg = "";
    svg += p.path(ring, "k-line");
    svg += p.arrow([0, 0], [c, sn], "k-line k-soft", "radius");
    svg += p.path([[0, 0], [c, 0]], "k-line k-on");
    svg += p.path([[c, 0], [c, sn]], "k-line k-dash");
    svg += p.handle(c, sn, "", "", "pt");
    p.draw(svg);

    return {
      deg: Lati.fmt(s.deg, 0) + "°",
      c: Lati.fmt(c, 2),
      s: Lati.fmt(sn, 2)
    };
  }
});
</script>
```
