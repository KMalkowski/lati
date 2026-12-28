```lati-html
<figure class="k-fig">
<figcaption class="k-title">Stay or switch, played many times</figcaption>
<p class="k-note">Each bar shows the share of simulated games that a strategy wins, from the same fixed set of games.</p>
<p class="k-ask">Over many games, which strategy wins more often?</p>
<svg class="k-stage" id="plot" role="img" aria-label="Bars showing the win share for staying and for switching"></svg>
<div class="k-readout">
<span>Stay wins <b data-out="stay"></b></span>
<span>Switch wins <b data-out="sw"></b></span>
</div>
<div class="k-controls">
<label class="k-slider">Games <input type="range" name="n" min="12" max="300" step="1" value="12"></label>
<button class="k-reset">Reset</button>
</div>
<p class="k-foot">Simulated games with a fixed seed. Move Games to see more of them.</p>
</figure>
<script>
Lati.run({
  state: { n: 12 },
  draw(s) {
    // Extra room below 0 so the labels sit inside the drawing at any width.
    const p = Lati.plot("#plot", { x: [0, 10], y: [-20, 100], xTicks: [], yTicks: [], square: false });
    const rnd = Lati.rng(7);
    let stay = 0, sw = 0;
    for (let i = 0; i < s.n; i++) {
      const car = Math.floor(rnd() * 3);   // car door: 0, 1 or 2
      const pick = 0;                      // contestant always picks door 0
      // host opens a goat door that is not the pick
      let opened;
      if (car === pick) opened = rnd() < 0.5 ? 1 : 2;
      else opened = car === 1 ? 2 : 1;
      const switchDoor = 3 - opened;       // the remaining closed door
      if (car === pick) stay++;
      if (car === switchDoor) sw++;
    }
    const stayPct = s.n ? (stay / s.n) * 100 : 0;
    const swPct = s.n ? (sw / s.n) * 100 : 0;
    const base = p.y(0);
    const topStay = p.y(stayPct);
    const topSw = p.y(swPct);
    const labelY = p.y(-10);
    // Both bars are the same kind of shape; the labels and the solid/dashed
    // outline tell them apart, so no colour is needed to read the picture.
    const svg =
      '<rect class="k-shape" x="' + p.x(1.5) + '" y="' + topStay + '" width="' + (p.x(3.5) - p.x(1.5)) +
      '" height="' + (base - topStay) + '"/>' +
      '<rect class="k-shape k-dash" x="' + p.x(6.5) + '" y="' + topSw + '" width="' + (p.x(8.5) - p.x(6.5)) +
      '" height="' + (base - topSw) + '"/>' +
      '<text class="k-label" x="' + p.x(2.5) + '" y="' + labelY + '" text-anchor="middle">Stay</text>' +
      '<text class="k-label" x="' + p.x(7.5) + '" y="' + labelY + '" text-anchor="middle">Switch</text>';
    p.draw(svg);
    return {
      stay: s.n ? Math.round(stayPct) + "% (" + stay + " of " + s.n + ")" : "–",
      sw: s.n ? Math.round(swPct) + "% (" + sw + " of " + s.n + ")" : "–"
    };
  }
});
</script>
```
