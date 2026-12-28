```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Most positives come from healthy people</figcaption>
  <p class="k-note">Each dot is one person; the green dots are the sick ones, and the rings mark who tests positive.</p>
  <p class="k-ask">Out of 1000 people, 10 are sick. What share of the positive results are sick people?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="1000 dots, 10 sick, with positive test results circled"></svg>
  <div class="k-readout">
    <span>Sick if positive <b data-out="ppv"></b></span>
    <span>Positive results <b data-out="pos"></b></span>
  </div>
  <div class="k-controls">
    <div class="k-stepper" data-count="4"></div>
    <button class="k-reset">Reset</button>
  </div>
  <p class="k-foot">Illustrative: 1% sick, 90% of sick test positive, 5% of healthy test positive. Dots round 49.5 healthy positives to 50.</p>
</figure>
<script>
Lati.run({
  state: { step: 0 },
  draw(s, why) {
    const p = Lati.plot("#plot", { x: [0, 40], y: [0, 25], xTicks: [], yTicks: [], square: true });
    let svg = "";
    for (let i = 0; i < 1000; i++) {
      const c = i % 40, r = Math.floor(i / 40);
      const cx = p.x(c + 0.5), cy = p.y(r + 0.5);
      const sick = i < 10;
      const posSick = sick && i < 9;
      const posHealthy = !sick && i < 60;
      let cls = "k-dot";
      if (sick && s.step >= 1) cls = "k-dot k-on";
      if (!sick && s.step >= 3) cls = "k-dot k-soft";
      svg += `<circle cx="${cx}" cy="${cy}" r="4" class="${cls}"/>`;
      if (s.step >= 2 && posSick) {
        svg += `<circle cx="${cx}" cy="${cy}" r="7" class="k-line k-on"/>`;
      } else if (s.step >= 2 && posHealthy) {
        svg += `<circle cx="${cx}" cy="${cy}" r="7" class="k-line k-dash"/>`;
      }
    }
    p.draw(svg);
    const tp = 9, fp = 49.5;
    const ppv = tp / (tp + fp) * 100;
    return {
      ppv: s.step >= 2 ? Lati.fmt(ppv, 0) + "%" : "?",
      pos: s.step >= 2 ? Lati.fmt(tp + fp, 1) + " of 1000" : "?"
    };
  }
});
</script>
```
