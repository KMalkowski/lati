```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Why a positive is usually a false alarm</figcaption>
  <p class="k-note">Each dot is one of 1000 people. Count the false alarms against the truly sick who test positive.</p>
  <p class="k-ask">When the test says positive, what share of those people are really sick? Guess, then step to the test result and change the sliders.</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Grid of 1000 people, a few sick, with test results shown after stepping"></svg>
  <div class="k-readout">
    <span>Sick in 1000 <b data-out="sick"></b></span>
    <span>Positives <b data-out="pos"></b></span>
    <span>Sick if positive <b data-out="share"></b></span>
  </div>
  <div class="k-controls">
    <div class="k-stepper" data-count="2"></div>
    <label class="k-slider">Sick people <input type="range" name="prev" min="1" max="50" step="1" value="2" data-unit="%"></label>
    <label class="k-slider">Test accuracy <input type="range" name="acc" min="80" max="99" step="1" value="90" data-unit="%"></label>
    <button class="k-reset">Reset</button>
  </div>
  <p class="k-foot">Illustrative: 1000 people; the test is equally accurate on sick and healthy people.</p>
</figure>
<script>
const N = 1000, COLS = 40, ROWS = 25;
const rnd = Lati.rng(7);
const rank = Lati.range(0, N - 1).slice ? Array.from({ length: N }, (_, i) => i) : [];
for (let i = N - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  const t = rank[i]; rank[i] = rank[j]; rank[j] = t;
}

Lati.run({
  state: { prev: 2, acc: 90, step: 0 },
  draw(s) {
    const p = Lati.plot("#plot", { x: [0, COLS], y: [-4, ROWS], xTicks: [], yTicks: [] });
    const nSick = Math.round(N * s.prev / 100);
    const nHealthy = N - nSick;
    const tp = Math.round(nSick * s.acc / 100);
    const fp = Math.round(nHealthy * (100 - s.acc) / 100);
    const cs = Math.abs(p.x(1) - p.x(0));
    const r = cs * 0.34;
    const ring = cs * 0.48;
    const tested = s.step === 1;
    let svg = "";
    for (let i = 0; i < N; i++) {
      const cx = p.x((i % COLS) + 0.5);
      const cy = p.y(ROWS - Math.floor(i / COLS) - 0.5);
      const k = rank[i];
      const sick = k < nSick;
      let cls, rg = false;
      if (!tested) {
        cls = sick ? "k-dot" : "k-dot k-soft";
      } else if (sick) {
        cls = k < tp ? "k-dot k-on" : "k-dot k-off";
      } else {
        const pos = (k - nSick) < fp;
        cls = pos ? "k-dot k-soft" : "k-dot k-soft k-off";
        rg = pos;
      }
      svg += `<circle class="${cls}" cx="${cx}" cy="${cy}" r="${r}"></circle>`;
      if (rg) svg += `<circle class="k-line" cx="${cx}" cy="${cy}" r="${ring}" fill="none"></circle>`;
    }
    const ly = p.y(-2);
    if (!tested) {
      svg += `<circle class="k-dot" cx="${p.x(1)}" cy="${ly}" r="${r * 1.4}"></circle>`;
      svg += `<text class="k-label" x="${p.x(2.2)}" y="${ly}" dominant-baseline="middle">sick</text>`;
      svg += `<circle class="k-dot k-soft" cx="${p.x(21)}" cy="${ly}" r="${r * 1.4}"></circle>`;
      svg += `<text class="k-label" x="${p.x(22.2)}" y="${ly}" dominant-baseline="middle">healthy</text>`;
    } else {
      svg += `<circle class="k-dot k-on" cx="${p.x(1)}" cy="${ly}" r="${r * 1.4}"></circle>`;
      svg += `<text class="k-label" x="${p.x(2.2)}" y="${ly}" dominant-baseline="middle">sick, positive</text>`;
      svg += `<circle class="k-dot k-soft" cx="${p.x(21)}" cy="${ly}" r="${r * 1.4}"></circle>`;
      svg += `<circle class="k-line" cx="${p.x(21)}" cy="${ly}" r="${ring * 1.3}" fill="none"></circle>`;
      svg += `<text class="k-label" x="${p.x(22.4)}" y="${ly}" dominant-baseline="middle">false alarm</text>`;
    }
    p.draw(svg);
    const pos = tp + fp;
    return {
      sick: String(nSick),
      pos: tested ? tp + " sick + " + fp + " healthy" : "–",
      share: tested ? Lati.fmt(100 * tp / pos, 0) + "%" : "–"
    };
  }
});
</script>
```