```lati-html
<figure class="k-fig">
  <figcaption class="k-title">A lever balances on weight × distance</figcaption>
  <p class="k-note">Each side pulls down with its weight times its distance from the pivot, so compare those two products.</p>
  <p class="k-ask">With the right weight at 3, how far from the pivot must it sit to balance the left side?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="A lever on a pivot with a fixed weight of 4 on the left and an adjustable weight on the right"></svg>
  <div class="k-readout">
    <span>Left 4 × 3 <b data-out="left"></b></span>
    <span>Right <b data-out="right"></b></span>
    <span>Result <b data-out="result"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Right weight <input type="range" name="w" min="2" max="6" step="1" value="3"></label>
    <label class="k-slider">Right distance <input type="range" name="d" min="1" max="6" step="0.5" value="2"></label>
    <button class="k-reset">Reset</button>
  </div>
  <p class="k-foot">Illustrative: units are arbitrary. Tilt is exaggerated and grows with the difference.</p>
</figure>
<script>
Lati.run({
  state: { w: 3, d: 2 },
  draw(s) {
    const L = 12;
    const R = s.w * s.d;
    const diff = R - L;
    const deg = Lati.clamp(diff * 2, -12, 12);
    const th = deg * Math.PI / 180;
    const c = Math.cos(th), sn = Math.sin(th);
    const p = Lati.plot("#plot", { x: [-7, 7], y: [-3, 4], xTicks: [], yTicks: [], square: true });

    const box = (cx, by, size, cls, txt) => {
      const x0 = p.x(cx - size / 2);
      const w = p.x(size) - p.x(0);
      const h = p.y(0) - p.y(size);
      return `<rect class="${cls}" x="${x0}" y="${p.y(by + size)}" width="${w}" height="${h}"/>` +
        `<text class="k-label" x="${p.x(cx)}" y="${p.y(by + size / 2)}" text-anchor="middle" dominant-baseline="middle">${txt}</text>`;
    };

    const lx = -3 * c, ly = 3 * sn;
    const rx = s.d * c, ry = -s.d * sn;
    const lsize = 0.35 + 0.12 * 4;
    const rsize = 0.35 + 0.12 * s.w;

    let g = "";
    g += `<polygon class="k-shape k-soft" points="${p.x(0)},${p.y(0)} ${p.x(-0.9)},${p.y(-1.8)} ${p.x(0.9)},${p.y(-1.8)}"/>`;
    g += `<line class="k-line k-soft" x1="${p.x(-6.5)}" y1="${p.y(-1.8)}" x2="${p.x(6.5)}" y2="${p.y(-1.8)}"/>`;
    [2, 4, 6].forEach(v => {
      g += `<text class="k-label" x="${p.x(-v)}" y="${p.y(-2.5)}" text-anchor="middle">${v}</text>`;
      g += `<text class="k-label" x="${p.x(v)}" y="${p.y(-2.5)}" text-anchor="middle">${v}</text>`;
    });
    g += p.path([[-6.5 * c, 6.5 * sn], [6.5 * c, -6.5 * sn]], "k-line");
    g += `<circle class="k-dot" cx="${p.x(0)}" cy="${p.y(0)}" r="5"/>`;
    g += box(lx, ly, lsize, "k-shape k-soft", "4");
    g += box(rx, ry, rsize, "k-shape k-on", s.w);
    p.draw(g);

    let result = "Balanced";
    if (diff < 0) result = "Left side down";
    if (diff > 0) result = "Right side down";
    return {
      left: "= " + L,
      right: s.w + " × " + Lati.fmt(s.d, 1) + " = " + Lati.fmt(R, 1),
      result: result
    };
  }
});
</script>
```
