```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Bubble sort: the largest value sinks</figcaption>
  <p class="k-note">Each comparison swaps a pair only if the left value is bigger, so 8 keeps moving right.</p>
  <p class="k-ask">Predict first: where does 8 end up after one full pass?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Five cells in a row; one pass of bubble sort moves 8 to the last cell"></svg>
  <div class="k-readout">
    <span>8 is at position <b data-out="pos"></b></span>
    <span>Order <b data-out="order"></b></span>
  </div>
  <div class="k-controls">
    <div class="k-stepper" data-count="5"></div>
    <button class="k-reset">Reset</button>
  </div>
</figure>
<script>
Lati.run({
  state: { step: 0 },
  draw(s) {
    const start = [5, 8, 1, 4, 2];
    const a = start.slice();
    const trace = [{ arr: a.slice(), pair: null }];
    for (let j = 0; j < 4; j++) {
      if (a[j] > a[j + 1]) { [a[j], a[j + 1]] = [a[j + 1], a[j]]; }
      trace.push({ arr: a.slice(), pair: j });
    }
    const t = trace[s.step];
    const big = t.arr.indexOf(8);
    const p = Lati.plot("#plot", { x: [0, 5], y: [0, 1.2], xTicks: [], yTicks: [], square: false });
    let svg = "";
    t.arr.forEach((v, i) => {
      const x0 = i + 0.1, x1 = i + 0.9;
      let cls = "k-line";
      if (i === big) cls = "k-line k-on";
      else if (t.pair !== null && (i === t.pair || i === t.pair + 1)) cls = "k-dash";
      const pts = [[x0, 0.3], [x1, 0.3], [x1, 0.9], [x0, 0.9], [x0, 0.3]];
      svg += p.path(pts, cls);
      svg += `<text class="k-label" x="${p.x(i + 0.5)}" y="${p.y(0.6)}" text-anchor="middle">${v}</text>`;
    });
    if (t.pair !== null) {
      svg += `<text class="k-label" x="${p.x(t.pair + 1)}" y="${p.y(0.1)}" text-anchor="middle">compare</text>`;
    }
    p.draw(svg);
    return { pos: big + 1, order: t.arr.join(" ") };
  }
});
</script>
```