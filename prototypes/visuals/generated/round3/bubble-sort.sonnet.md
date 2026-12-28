```lati-html
<figure class="k-fig">
  <figcaption class="k-title">Bubble sort: the biggest sinks</figcaption>
  <p class="k-note">Each step compares two neighbours and swaps them only if the left one is bigger.</p>
  <p class="k-ask">After the first pass of five comparisons, which value will be at the right end, and will the other bars still be in their starting order?</p>
  <svg class="k-stage" id="plot" role="img" aria-label="Six bars of different heights being compared and swapped in pairs"></svg>
  <div class="k-readout">
    <span>Pass <b data-out="pass"></b></span>
    <span>Compared <b data-out="cmp"></b></span>
    <span>Swaps <b data-out="swaps"></b></span>
  </div>
  <div class="k-controls">
    <div class="k-stepper" data-count="16"></div>
    <button class="k-reset">Reset</button>
  </div>
  <p class="k-foot">Illustrative: the six values are chosen for the example.</p>
</figure>
<script>
const start = [4, 2, 6, 1, 5, 3];
const n = start.length;
const frames = [{ arr: start.slice(), j: -1, swapped: false, pass: 0, sorted: 0, swaps: 0, a: 0, b: 0 }];
(function build() {
  const arr = start.slice();
  let swaps = 0;
  for (let p = 0; p < n - 1; p++) {
    for (let j = 0; j < n - 1 - p; j++) {
      const a = arr[j], b = arr[j + 1];
      let sw = false;
      if (a > b) { arr[j] = b; arr[j + 1] = a; sw = true; swaps++; }
      const last = j === n - 2 - p;
      let sorted = last ? p + 1 : p;
      if (last && p === n - 2) sorted = n;
      frames.push({ arr: arr.slice(), j: j, swapped: sw, pass: p + 1, sorted: sorted, swaps: swaps, a: a, b: b });
    }
  }
})();

Lati.run({
  state: { step: 0 },
  draw(s) {
    const f = frames[Lati.clamp(s.step, 0, frames.length - 1)];
    const p = Lati.plot("#plot", { x: [0, n], y: [0, 7.6], xTicks: [], yTicks: [] });
    let svg = "";
    for (let i = 0; i < n; i++) {
      const v = f.arr[i];
      const x0 = p.x(i + 0.1), x1 = p.x(i + 0.9);
      const y0 = p.y(0), y1 = p.y(v);
      const inPair = f.j >= 0 && (i === f.j || i === f.j + 1);
      const isSorted = i >= n - f.sorted && f.sorted > 0 && !(f.sorted === n && false);
      let cls = "k-shape";
      if (inPair && f.swapped) cls = "k-shape k-on";
      else if (inPair) cls = "k-shape k-dash";
      else if (isSorted) cls = "k-shape k-soft";
      svg += '<rect class="' + cls + '" x="' + Math.min(x0, x1) + '" y="' + Math.min(y0, y1) +
        '" width="' + Math.abs(x1 - x0) + '" height="' + Math.abs(y0 - y1) + '"/>';
      svg += '<text class="k-label" text-anchor="middle" x="' + ((x0 + x1) / 2) + '" y="' + (Math.min(y0, y1) - 6) + '">' + v + '</text>';
    }
    p.draw(svg);
    let cmp = "–";
    if (f.j >= 0) cmp = f.a + " vs " + f.b + (f.swapped ? ", swap" : ", keep");
    if (s.step === frames.length - 1) cmp = "all sorted";
    return { pass: f.pass === 0 ? "–" : f.pass + " of " + (n - 1), cmp: cmp, swaps: String(f.swaps) };
  }
});
</script>
```
