```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Euclid's algorithm as squares</figcaption>
  <p class="k-note">Each step cuts the biggest squares that fit off the rectangle. The dashed rectangle is the remainder that is left.</p>
  <p class="k-ask">Before you step: which square size do you think will tile this whole rectangle at the end? Step to the end to check.</p>
  <svg class="k-stage" id="plot" role="img" aria-label="A rectangle being cut into squares, step by step, leaving a smaller dashed rectangle each time"></svg>
  <div class="k-readout">
    <span>Division <b data-out="eq"></b></span>
    <span>Remainder <b data-out="rem"></b></span>
    <span>GCD <b data-out="gcd"></b></span>
  </div>
  <div class="k-controls">
    <div class="k-seg" data-label="Pair">
      <label><input type="radio" name="pair" value="48,18" checked>48 &amp; 18</label>
      <label><input type="radio" name="pair" value="60,25">60 &amp; 25</label>
      <label><input type="radio" name="pair" value="43,13">43 &amp; 13</label>
    </div>
    <div class="k-stepper" data-count="steps"></div>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
function build(a, b) {
  let r = { x: 0, y: 0, w: a, h: b };
  const out = [];
  while (r.w > 0 && r.h > 0) {
    const sq = [];
    let big, small, q, rem, rest;
    if (r.w >= r.h) {
      small = r.h; big = r.w;
      q = Math.floor(big / small);
      rem = big - q * small;
      for (let i = 0; i < q; i++) sq.push({ x: r.x + i * small, y: r.y, s: small });
      rest = { x: r.x + q * small, y: r.y, w: rem, h: small };
    } else {
      small = r.w; big = r.h;
      q = Math.floor(big / small);
      rem = big - q * small;
      for (let i = 0; i < q; i++) sq.push({ x: r.x, y: r.y + i * small, s: small });
      rest = { x: r.x, y: r.y + q * small, w: small, h: rem };
    }
    out.push({ big, small, q, rem, sq, rest });
    r = rest;
  }
  return out;
}

Lati.run({
  state: { pair: "48,18", step: 0, steps: 3 },
  draw(s) {
    const [a, b] = s.pair.split(",").map(Number);
    const st = build(a, b);
    const k = Lati.clamp(s.step, 0, st.length);
    const p = Lati.plot("#plot", { x: [0, 60], y: [0, 25], xTicks: 0, yTicks: 0, square: true });

    const R = (x, y, w, h, c) => {
      const x1 = p.x(x), x2 = p.x(x + w);
      const y1 = p.y(y), y2 = p.y(y + h);
      return '<rect class="' + c + '" x="' + Math.min(x1, x2) + '" y="' + Math.min(y1, y2) +
        '" width="' + Math.abs(x2 - x1) + '" height="' + Math.abs(y2 - y1) + '"/>';
    };
    const T = (x, y, w, h, t) =>
      '<text class="k-label" text-anchor="middle" dominant-baseline="middle" x="' +
      (p.x(x) + p.x(x + w)) / 2 + '" y="' + (p.y(y) + p.y(y + h)) / 2 + '">' + t + '</text>';

    let svg = "";
    for (let i = 0; i < k; i++) {
      const fresh = i === k - 1;
      for (const q of st[i].sq) {
        svg += R(q.x, q.y, q.s, q.s, fresh ? "k-band k-on" : "k-band k-soft");
        svg += R(q.x, q.y, q.s, q.s, fresh ? "k-line k-on" : "k-line k-soft");
        if (q.s >= 4) svg += T(q.x, q.y, q.s, q.s, q.s);
      }
    }
    const rest = k === 0 ? { x: 0, y: 0, w: a, h: b } : st[k - 1].rest;
    if (rest.w > 0 && rest.h > 0) {
      svg += R(rest.x, rest.y, rest.w, rest.h, "k-line k-dash");
      if (rest.w >= 8 && rest.h >= 4) svg += T(rest.x, rest.y, rest.w, rest.h, rest.w + "×" + rest.h);
    }
    p.draw(svg);

    if (k === 0) return { eq: "none yet", rem: "—", gcd: "?" };
    const t = st[k - 1];
    return {
      eq: t.big + " = " + t.q + "×" + t.small + " + " + t.rem,
      rem: String(t.rem),
      gcd: t.rem === 0 ? String(t.small) : "not yet"
    };
  }
});
</script>
```
