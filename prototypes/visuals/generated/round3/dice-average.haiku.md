```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Dice averages settle near 3.5</figcaption>
  <p class="k-note">Watch the running average wobble early, then flatten out as more rolls pile up.</p>
  <p class="k-ask">After 5 rolls, will the average be close to 3.5, or still far from it? Check with the controls.</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Running average of fair dice rolls approaching 3.5"></svg>
  <div class="k-readout">
    <span>Rolls <b data-out="n"></b></span>
    <span>Average <b data-out="avg"></b></span>
  </div>
  <div class="k-controls">
    <div class="k-stepper" data-count="4"></div>
    <button class="k-play">Play</button>
    <button class="k-reset">Reset</button>
  </div>
  <p class="k-foot">Illustrative: rolls come from a seeded random generator, so the exact path is one sample.</p>
</figure>

<script>
const N = 200;
const steps = [5, 20, 80, 200];
const rand = Lati.rng(7);
const rolls = [];
for (let i = 0; i < N; i++) rolls.push(Math.floor(rand() * 6) + 1);

Lati.run({
  state: { step: 0, lastStep: 0, n: 5 },
  draw(s, why) {
    // A stepper change jumps the count to that step's value.
    if (s.step !== s.lastStep) {
      s.n = steps[s.step] || 5;
      s.lastStep = s.step;
    }
    const n = Math.max(1, Math.min(N, Math.round(s.n)));
    const p = Lati.plot("#plot", { x: [0, N], y: [1, 6], xTicks: [0, 50, 100, 150, 200], yTicks: [1, 2, 3.5, 4, 5, 6], square: false });
    const pts = [];
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += rolls[i];
      pts.push([i + 1, sum / (i + 1)]);
    }
    const guide = p.path([[0, 3.5], [N, 3.5]], "k-line k-dash");
    const trace = p.path(pts.map(([x, y]) => [p.x(x), p.y(y)]), "k-line k-on");
    const avg = sum / n;
    const svg = guide + trace + p.handle(p.x(n), p.y(avg), "avg", Lati.fmt(avg, 2), "avg");
    p.draw(svg);
    return { n: String(n), avg: Lati.fmt(avg, 2) };
  },
  // Play sweeps the roll count from 5 up to N over a few seconds, then stops.
  tick(s, seconds) {
    if (s.n === undefined) s.n = 5;
    s.n = Math.min(N, s.n + seconds * 40);
    s.lastStep = s.step;
    return s.n < N;
  }
});
</script>
```
