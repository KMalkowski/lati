```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Monty Hall: stay or switch?</figcaption>
  <p class="k-note">Each game, the host opens a goat door. The same games are scored twice: once if you stay, once if you switch.</p>
  <p class="k-ask">Before you play: out of many games, which bar will end up taller, and roughly how tall will each be?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Two bars showing the percent of games won by staying and by switching"></svg>
  <div class="k-readout">
    <span>Games <b data-out="n"></b></span>
    <span>Stay wins <b data-out="stay"></b></span>
    <span>Switch wins <b data-out="swap"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Games <input type="range" name="games" min="0" max="600" step="10" value="0"></label>
    <button class="k-play">Play games</button>
    <button class="k-reset">Reset</button>
  </div>
  <p class="k-foot">Simulated with a fixed random seed; every game is a fresh random car and pick.</p>
</figure>
<script>
  const MAX = 600;
  const rnd = Lati.rng(7);
  const stayCum = [0];
  for (let i = 0; i < MAX; i++) {
    const car = Math.floor(rnd() * 3);
    const pick = Math.floor(rnd() * 3);
    stayCum.push(stayCum[i] + (pick === car ? 1 : 0));
  }

  Lati.run({
    state: { games: 0 },
    draw(s) {
      const n = Math.floor(Lati.clamp(s.games, 0, MAX));
      const stayW = stayCum[n];
      const swapW = n - stayW;
      const stayR = n ? (100 * stayW) / n : 0;
      const swapR = n ? (100 * swapW) / n : 0;

      const p = Lati.plot("#plot", { x: [0, 4], y: [0, 100], xTicks: [], yTicks: [0, 50, 100] });

      const bar = (x0, x1, rate, cls) => {
        const x = p.x(x0);
        const w = p.x(x1) - p.x(x0);
        const y = p.y(rate);
        const h = p.y(0) - p.y(rate);
        return `<rect class="k-band ${cls}" x="${x}" y="${y}" width="${w}" height="${h}"></rect>`;
      };
      const lab = (xc, rate, text) => {
        const y = Math.max(p.y(rate) - 6, 14);
        return `<text class="k-label" x="${p.x(xc)}" y="${y}" text-anchor="middle">${text}</text>`;
      };

      const stayText = n ? `Stay ${Lati.fmt(stayR, 0)}%` : "Stay";
      const swapText = n ? `Switch ${Lati.fmt(swapR, 0)}%` : "Switch";

      p.draw(
        bar(0.6, 1.6, stayR, "k-soft") +
        bar(2.4, 3.4, swapR, "k-on") +
        lab(1.1, stayR, stayText) +
        lab(2.9, swapR, swapText)
      );

      return {
        n: String(n),
        stay: n ? `${stayW} (${Lati.fmt(stayR, 0)}%)` : "–",
        swap: n ? `${swapW} (${Lati.fmt(swapR, 0)}%)` : "–"
      };
    },
    tick(s, seconds) {
      s.games = Math.min(MAX, s.games + seconds * 60);
      return s.games < MAX;
    }
  });
</script>
```
