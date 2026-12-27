```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Euclid's algorithm as cutting squares</figcaption>
  <p class="k-note">Each cut removes the biggest squares that fit, and the leftover strip becomes the next, smaller pair.</p>
  <p class="k-ask">When nothing is left over, what side will the last squares have?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="A rectangle cut into squares step by step, with a leftover strip after each cut"></svg>
  <div class="k-readout">
    <span>Pair <b data-out="pair"></b></span>
    <span>Last cut <b data-out="rule"></b></span>
    <span>GCD <b data-out="gcd"></b></span>
  </div>
  <div class="k-controls">
    <div class="k-seg" data-label="Start with">
      <label><input type="radio" name="pair" value="0" checked>48, 18</label>
      <label><input type="radio" name="pair" value="1">55, 20</label>
      <label><input type="radio" name="pair" value="2">77, 28</label>
    </div>
    <div class="k-stepper" data-count="4"></div>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
const PAIRS = [[48, 18], [55, 20], [77, 28]];

function build(a, b) {
  const list = [];
  let rect = { x: 0, y: 0, w: a, h: b };
  let big = a, small = b;
  while (small > 0 && rect) {
    const q = Math.floor(big / small);
    const r = big % small;
    const horiz = rect.w >= rect.h;
    const sq = [];
    for (let i = 0; i < q; i++) {
      sq.push(horiz
        ? { x: rect.x + i * small, y: rect.y, s: small }
        : { x: rect.x, y: rect.y + i * small, s: small });
    }
    let next = null;
    if (r > 0) {
      next = horiz
        ? { x: rect.x + q * small, y: rect.y, w: r, h: rect.h }
        : { x: rect.x, y: rect.y + q * small, w: rect.w, h: r };
    }
    list.push({ big, small, q, r, sq, next });
    rect = next;
    big = small;
    small = r;
  }
  return list;
}

Lati.run({
  state: { pair: "0", step: 0 },
  draw(s) {
    const idx = Number(s.pair) || 0;
    const a = PAIRS[idx][0], b = PAIRS[idx][1];
    const list = build(a, b);
    const k = Math.min(s.step || 0, list.length);

    const p = Lati.plot("#plot", {
      x: [-1, 79], y: [-1, 29], xTicks: [], yTicks: [], square: true
    });

    const rectPath = (x, y, w, h, cls) =>
      `<path class="k-line ${cls}" d="M${p.x(x)} ${p.y(y)}L${p.x(x + w)} ${p.y(y)}L${p.x(x + w)} ${p.y(y + h)}L${p.x(x)} ${p.y(y + h)}Z"/>`;
    const box = (x, y, w, h, cls) =>
      `<rect class="k-shape ${cls}" x="${p.x(x)}" y="${p.y(y + h)}" width="${p.x(x + w) - p.x(x)}" height="${p.y(y) - p.y(y + h)}"/>`;
    const label = (x, y, w, h, text) =>
      `<text class="k-label" text-anchor="middle" x="${p.x(x + w / 2)}" y="${p.y(y + h / 2) + 4}">${text}</text>`;

    let svg = "";

    for (let j = 0; j < k; j++) {
      const cls = j === k - 1 ? "k-on" : "k-soft";
      for (const q of list[j].sq) {
        svg += box(q.x, q.y, q.s, q.s, cls);
      }
    }
    for (let j = 0; j < k; j++) {
      for (const q of list[j].sq) {
        svg += label(q.x, q.y, q.s, q.s, q.s);
      }
    }

    svg += rectPath(0, 0, a, b, "");

    if (k === 0) {
      svg += label(0, 0, a, b, a + " × " + b);
    } else {
      const nx = list[k - 1].next;
      if (nx) {
        svg += rectPath(nx.x, nx.y, nx.w, nx.h, "k-dash");
        svg += label(nx.x, nx.y, nx.w, nx.h, nx.w + "×" + nx.h);
      }
    }

    p.draw(svg);

    let pair, rule, gcd;
    if (k === 0) {
      pair = a + ", " + b;
      rule = "none yet";
      gcd = "?";
    } else {
      const st = list[k - 1];
      pair = st.small + ", " + st.r;
      rule = st.big + " = " + st.q + " × " + st.small + " + " + st.r;
      gcd = st.r === 0 ? String(st.small) : "?";
    }
    return { pair, rule, gcd };
  }
});
</script>
```
