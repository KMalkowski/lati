```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Cosine and sine are the point's coordinates</figcaption>
  <p class="k-note">On the unit circle, the point's x-distance from the centre is the cosine and its y-distance is the sine.</p>
  <p class="k-ask">At 210°, will x and y each be positive or negative? Drag the point or use the slider to check.</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Unit circle with a movable point. A solid green segment shows its x-coordinate, the cosine, and a dashed green segment shows its y-coordinate, the sine." data-drag="xy"></svg>
  <div class="k-readout">
    <span>Angle <b data-out="deg"></b></span>
    <span>x = cos <b data-out="cos"></b></span>
    <span>y = sin <b data-out="sin"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Angle <input type="range" name="deg" min="0" max="360" step="1" value="30" data-unit="°"></label>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { deg: 30 },
  draw(s) {
    const a = s.deg * Math.PI / 180;
    const c = Math.cos(a), sn = Math.sin(a);
    const p = Lati.plot("#plot", {
      x: [-1.4, 1.4], y: [-1.4, 1.4],
      xTicks: [-1, 0, 1], yTicks: [-1, 0, 1],
      square: true
    });

    const circle = [];
    for (let d = 0; d <= 360; d += 3) {
      const r = d * Math.PI / 180;
      circle.push([Math.cos(r), Math.sin(r)]);
    }
    const arc = [];
    for (let d = 0; d <= s.deg; d += 2) {
      const r = d * Math.PI / 180;
      arc.push([0.2 * Math.cos(r), 0.2 * Math.sin(r)]);
    }
    arc.push([0.2 * c, 0.2 * sn]);

    const axes =
      `<line class="k-line k-soft" x1="${p.x(-1.3)}" y1="${p.y(0)}" x2="${p.x(1.3)}" y2="${p.y(0)}"/>` +
      `<line class="k-line k-soft" x1="${p.x(0)}" y1="${p.y(-1.3)}" x2="${p.x(0)}" y2="${p.y(1.3)}"/>`;

    const ring = `<path class="k-line k-soft" d="${p.path(circle)}"/>`;
    const angle = s.deg > 0 ? `<path class="k-line k-soft" d="${p.path(arc)}"/>` : "";

    const cosSeg = `<line class="k-line k-on" x1="${p.x(0)}" y1="${p.y(0)}" x2="${p.x(c)}" y2="${p.y(0)}"/>`;
    const sinSeg = `<line class="k-line k-on k-dash" x1="${p.x(c)}" y1="${p.y(0)}" x2="${p.x(c)}" y2="${p.y(sn)}"/>`;

    const radius = p.arrow([0, 0], [c, sn], "k-line");

    // Labels only when their segment is long enough to hold them.
    const cosLabel = Math.abs(c) > 0.2
      ? `<text class="k-label" x="${p.x(c / 2)}" y="${p.y(0) + (sn >= 0 ? 16 : -8)}" text-anchor="middle">cos</text>`
      : "";
    const sinLabel = Math.abs(sn) > 0.2
      ? `<text class="k-label" x="${p.x(c) + (c >= 0 ? 10 : -10)}" y="${p.y(sn / 2)}" text-anchor="${c >= 0 ? "start" : "end"}">sin</text>`
      : "";

    const handle = p.handle(c, sn, "θ", Lati.fmt(s.deg, 0) + "°", "pt");

    p.draw(axes + ring + angle + radius + cosSeg + sinSeg + cosLabel + sinLabel + handle);

    return {
      deg: Lati.fmt(s.deg, 0) + "°",
      cos: Lati.fmt(c, 2),
      sin: Lati.fmt(sn, 2)
    };
  },
  drag(s, d) {
    let deg = Math.atan2(d.y, d.x) * 180 / Math.PI;
    if (deg < 0) deg += 360;
    s.deg = Lati.clamp(Math.round(deg), 0, 360);
  }
});
</script>
```
