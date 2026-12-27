```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Stay or switch: count the wins</figcaption>
  <p class="k-note">The car is behind one door at random, and the host always opens a goat door you did not pick.</p>
  <p class="k-ask">Before you press play: which choice wins more rounds, staying or switching?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Three doors. The last round shows the car, your first pick, and the goat door the host opened."></svg>
  <div class="k-readout">
    <span>Stay wins <b data-out="stay"></b></span>
    <span>Switch wins <b data-out="switch"></b></span>
    <span>Rounds <b data-out="n"></b></span>
  </div>
  <div class="k-controls">
    <button class="k-play">Play 300 rounds</button>
    <button class="k-reset">Reset</button>
  </div>
  <p class="k-foot">Simulated rounds. Exact odds: staying wins 1 in 3, switching wins 2 in 3.</p>
</figure>
<script>
Lati.run({
  state: { rounds: 0, stay: 0, switch: 0, last: null, r: null },

  draw(s) {
    const p = Lati.plot("#plot", { x: [0, 3], y: [0, 1] });
    let svg = "";
    for (let d = 0; d < 3; d++) {
      const x0 = p.x(d + 0.15), x1 = p.x(d + 0.85);
      const yTop = p.y(0.9), yBot = p.y(0.25);
      const isCar = s.last && s.last.car === d;
      const cls = isCar ? "k-cell k-on" : "k-cell";
      const cx = (x0 + x1) / 2;
      svg += `<rect class="${cls}" x="${Math.min(x0, x1)}" y="${Math.min(yTop, yBot)}" width="${Math.abs(x1 - x0)}" height="${Math.abs(yBot - yTop)}"/>`;
      svg += `<text class="k-label" x="${cx}" y="${Math.min(yTop, yBot) + 22}" text-anchor="middle">${d + 1}</text>`;
      if (s.last) {
        let tag = "";
        if (s.last.car === d) tag = "car";
        else if (s.last.opened === d) tag = "goat, opened";
        else tag = "goat";
        if (s.last.pick === d) tag += " (your pick)";
        svg += `<text class="k-label" x="${cx}" y="${Math.max(yTop, yBot) - 10}" text-anchor="middle">${tag}</text>`;
      }
    }
    p.draw(svg);
    return {
      stay: `${s.stay} of ${s.rounds}`,
      switch: `${s.switch} of ${s.rounds}`,
      n: `${s.rounds}`
    };
  },

  tick(s) {
    if (!s.r) s.r = Lati.rng(7);
    const r = s.r;
    for (let i = 0; i < 3 && s.rounds < 300; i++) {
      const car = Math.floor(r() * 3);
      const pick = Math.floor(r() * 3);
      const goats = [0, 1, 2].filter(d => d !== pick && d !== car);
      const opened = goats.length === 1 ? goats[0] : goats[Math.floor(r() * goats.length)];
      const other = [0, 1, 2].find(d => d !== pick && d !== opened);
      s.rounds++;
      if (car === pick) s.stay++;
      if (car === other) s.switch++;
      s.last = { car, pick, opened, other };
    }
    return s.rounds < 300;
  }
});
</script>
```
