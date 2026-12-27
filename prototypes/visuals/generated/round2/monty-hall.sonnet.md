```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Monty Hall: stay or switch</figcaption>
  <p class="k-note">Both strategies play the same games. The lines show the share of games each has won so far, from 0 to 100%.</p>
  <p class="k-ask">After 300 games, about what share will staying have won, and what share will switching have won?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Running win share for staying and for switching over 300 simulated Monty Hall games"></svg>
  <div class="k-readout">
    <span>Games <b data-out="games"></b></span>
    <span>Stay <b data-out="stay"></b></span>
    <span>Switch <b data-out="sw"></b></span>
  </div>
  <div class="k-controls">
    <label class="k-slider">Games played <input type="range" name="n" min="0" max="300" step="1" value="0"></label>
    <button class="k-play">Play games</button>
    <button class="k-reset">Reset</button>
  </div>
  <p class="k-foot">Simulated: a random door hides the car, you pick a random door, and the host opens a goat door you did not pick.</p>
</figure>
<script>
  const N = 300;
  const rnd = Lati.rng(7);
  const stayWins = [0];
  const switchWins = [0];
  for (let i = 1; i <= N; i++) {
    const car = Math.floor(rnd() * 3);
    const pick = Math.floor(rnd() * 3);
    const stayWon = pick === car ? 1 : 0;
    stayWins.push(stayWins[i - 1] + stayWon);
    switchWins.push(switchWins[i - 1] + (1 - stayWon));
  }

  Lati.run({
    state: { n: 0 },
    draw(s) {
      const n = Math.max(0, Math.min(N, Math.floor(s.n)));
      const p = Lati.plot("#plot", {
        x: [0, N],
        y: [0, 100],
        xTicks: [0, 100, 200, 300],
        yTicks: [0, 50, 100]
      });
      let svg = "";
      if (n > 0) {
        const stayPts = [];
        const swPts = [];
        for (let i = 1; i <= n; i++) {
          stayPts.push([i, 100 * stayWins[i] / i]);
          swPts.push([i, 100 * switchWins[i] / i]);
        }
        const stayNow = 100 * stayWins[n] / n;
        const swNow = 100 * switchWins[n] / n;
        if (n > 1) {
          svg += '<path class="k-line k-dash" d="' + p.path(stayPts) + '"/>';
          svg += '<path class="k-line k-on" d="' + p.path(swPts) + '"/>';
        }
        svg += '<circle class="k-dot" cx="' + p.x(n) + '" cy="' + p.y(stayNow) + '" r="4"/>';
        svg += '<circle class="k-dot k-on" cx="' + p.x(n) + '" cy="' + p.y(swNow) + '" r="5"/>';
        svg += '<text class="k-label" text-anchor="end" x="' + p.x(N) + '" y="' + p.y(Math.min(96, swNow + 8)) + '">Switch</text>';
        svg += '<text class="k-label" text-anchor="end" x="' + p.x(N) + '" y="' + p.y(Math.max(4, stayNow - 8)) + '">Stay</text>';
      }
      p.draw(svg);
      const pct = (w) => n > 0 ? Lati.fmt(100 * w / n, 0) + "%" : "–";
      return {
        games: String(n),
        stay: n > 0 ? stayWins[n] + " won, " + pct(stayWins[n]) : "–",
        sw: n > 0 ? switchWins[n] + " won, " + pct(switchWins[n]) : "–"
      };
    },
    tick(s, seconds) {
      s.n = Math.min(N, Math.floor(s.n) + Math.max(1, Math.round(seconds * 40)));
      return s.n < N;
    }
  });
</script>
```
