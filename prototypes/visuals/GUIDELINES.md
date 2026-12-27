# Lesson visuals: guidelines

A lesson visual is a small picture the learner can change, written by the tutor and shown inline in the lesson. It sits in a frame about 672px wide on the Mac and about 340px wide on a phone, and can open full screen.

The tutor writes only the idea. `kit.css` and `kit.js` supply the look, the controls, the theme, touch and keyboard handling, and the frame height.

Part A is the text to give the tutor model. Part B is the rules for people, with the reasons.

## Part A. Brief for the tutor

Paste this into the tutor's instructions as it stands.

```text
To add an interactive visual to a lesson, write one <figure class="k-fig"> and one <script>. The kit is already loaded: use only its classes and Lati helpers. No style attributes, colours, fonts, libraries, images or network.

One idea per visual, and only when changing something shows it better than a sentence.

Inside the figure, in order:
1. <figcaption class="k-title">: names the idea.
2. <p class="k-note">: one sentence on what to notice.
3. <p class="k-ask">: a question the learner predicts, then checks with the controls. The kit prints "Predict first." before it.
4. The drawing: <svg class="k-stage" id="plot" role="img" aria-label="what it shows">, or <div class="k-cells"> of <span class="k-cell"> for a row of values.
5. <div class="k-readout">: <span>Label <b data-out="key"></b></span>.
6. <div class="k-controls">: at most three controls.

Controls. An input's name becomes s.name.
- <label class="k-slider">Label <input type="range" name min max step value data-unit="%"></label>
- <div class="k-seg" data-label="Label"> of <label><input type="radio" name value>Text</label>
- <div class="k-stepper" data-count="4"> sets s.step from 0 to count − 1. Step 0 is the starting picture and the last step shows the result. Instead of a number, data-count may name a list in state; changing another control goes back to step 0.
- <button class="k-play">Label</button>, <button class="k-reset">Reset</button>

Script: Lati.run({ state, draw(s, why), tick(s, seconds), drag(s, {id, x, y}) }).
- draw returns { key: text } for every data-out. tick returns false when done.
- In draw: const p = Lati.plot("#plot", { x: [min, max], y: [min, max], xTicks: [values], yTicks: [values], square }), then p.draw(svgText). Use [] for no ticks.
- Build svgText from SVG elements placed with p.x(v) and p.y(v). Helpers that return a whole element: p.path(points, "k-line k-on"), p.area(over, under, "k-band"), p.arrow(from, to, cls, name), p.handle(x, y, label, valueText, id).
- Dragging: data-drag on the svg, or data-drag="xy" for two directions.
- Also Lati.fmt(n, digits), Lati.range, Lati.clamp, Lati.rng(seed).

Drawing classes: k-line for strokes, k-shape for filled boxes and bars, k-dot, k-band, k-label, changed by k-soft, k-dash, k-off and k-on. Draw the whole object, not only the moving part.

Rules:
- k-on is green. Put it only on the thing that changes.
- Anything green also differs by thickness, fill, dashes or a label.
- Keep the axes fixed while values change.
- Compute every number from the real formula. Label invented numbers "Illustrative" in <p class="k-foot">.
- The starting picture teaches with no interaction, and must not answer the question.
- Start simulations from Lati.rng.
- Fit a 340px phone: short labels, no fixed widths, no scrolling. Inside the drawing, labels of one or two words only.
- Never decoration or a board of numbers.
```

## Part B. The rules

Each rule has a name, so a review can say which one a visual breaks.

### 1. The One Idea Rule

A visual shows one relationship: one thing the learner changes and one thing that answers.

- **Do** name the idea in the title: "Growth on growth", "Each check throws away half".
- **Do** split it in two when the title needs "and".
- **Don't** add a second chart, a tab, or a mode switch that turns it into another visual.

### 2. The Predict First Rule

A question sits above the drawing, before any control. The learner answers it in their head, then uses the controls to find out.

- **Do** ask something the controls can settle: "If the rate doubles to 10%, does the final amount double too?"
- **Do** check the starting picture and readout. If they already show the answer, change the starting values or the question.
- **Don't** ask "What do you notice?". It has no answer to check.
- **Don't** let the note above the question answer it.

### 3. The Three Controls Rule

At most three controls. A slider, a choice, a stepper, a play button and a drag point each count as one. Reset is free.

- **Do** start with one control and add a second only if the idea needs it.
- **Do** use a choice of two to four set values when exact values matter more than the range.
- **Don't** offer a control that does not change the picture in a way the learner can see.
- **Don't** add speed, zoom or settings.

### 4. The Pine Is What Changes Rule

Pine marks the part of the picture that answers the learner, and the controls that drive it. Everything else is ink and gray.

- **Do** give Pine to one mark: the compound line, the number being checked, the sum arrow, the current run.
- **Do** draw the reference (the simple line, the 50% line, earlier runs) in neutral ink.
- **Don't** use a second colour. Moss, Amber, Rust and Brick mean outcomes, and topic hues belong to the knowledge map.
- **Don't** colour a wrong or ruled-out item red. It is dashed, struck through and gray.

### 5. The Works in Gray Rule

Every Pine mark also differs in a way that survives a gray screen: thicker, filled, solid against dashed, or named.

- **Do** pair them: Pine line 2.5px and solid, reference 1.75px and dashed. Pine cell filled with a tag under it, ruled-out cell dashed with the number struck through.
- **Do** put the same key beside the number in the readout, so the readout is the legend.
- **Don't** write "the green line" in the note or the lesson. Name the thing.

### 6. The Still Picture Rule

A learner who never touches the visual still gets the idea, and so does one with reduced motion on.

- **Do** start in a state that shows the idea: the gap already open, one finished run already drawn.
- **Do** give the drawing an `aria-label` that states what it shows, as a full sentence.
- **Do** let Play jump straight to the end under reduced motion. The kit does this.
- **Don't** start anything moving on its own.
- **Don't** hide the point behind a step, a hover or a finished animation.

### 7. The Honest Numbers Rule

Every number on screen comes from the real formula or a real simulation. Anything else is labelled.

- **Do** compute values in the script from the formula, never type results in.
- **Do** keep the axes fixed while a value changes, so a bigger value looks bigger.
- **Do** say "Illustrative" in the footnote when the numbers are invented, and "Simulated" when they are random.
- **Do** start a simulation from `Lati.rng(seed)`, so the first picture is one you have checked.
- **Don't** rescale the axis to fit each new value. The line would hold still while the labels change.
- **Don't** claim more than the maths gives: "about 95 in 100 runs", not "all runs".

### 8. The Phone First Rule

The visual is complete at 340px wide and under a thumb.

- **Do** keep buttons, choices and slider thumbs at least 44px tall on touch screens. The kit does this.
- **Do** keep a row of cells to about 11 items, so each stays readable at phone width.
- **Do** keep the note and question short. On a phone they sit above the drawing and push it down.
- **Don't** depend on hover, a right click or a keyboard shortcut.
- **Don't** set a width in pixels.

### 9. The Steady Frame Rule

Nothing scrolls inside the frame, and nothing jumps as values change.

- **Do** let the frame grow to its content. The kit tells the host the height, and the height only grows at a given width.
- **Do** let the readout hold its widest value, with equal-width digits. The kit does this.
- **Do** keep the changing sentence to two lines on the Mac and three on a phone.
- **Don't** make a list, table or drawing that needs its own scrollbar.
- **Don't** place a control below text that changes length.

### 10. The Real Pixels Rule

Text inside a drawing is drawn at its real size and never shrinks with the drawing.

- **Do** use `Lati.plot`. It lays the drawing out in screen pixels, so labels stay 11px to 12px and lines keep their weight at any width.
- **Do** keep labels in the drawing to one or two words: "a", "a + b", "30 years". Sentences go in the note or the changing sentence below.
- **Do** let the kit thin out tick labels when they would touch.
- **Don't** write an SVG with a fixed `viewBox` and text inside. At phone width that text falls to 5px or 6px.
- **Don't** put a formula or a paragraph in the picture.

### 11. The Keyboard Rule

Everything a finger can do, the keyboard can do, with a visible focus ring.

- **Do** use the kit's controls. Tab reaches each one; arrow keys move sliders, choices, steps and drag points; Shift with an arrow moves a drag point five steps.
- **Do** give each drag point a name and a value in words: "Tip of b", "(1, 2), length 2.2".
- **Don't** build a control from a plain `div` or a bare SVG shape.

### 12. The Sibling Rule

A visual looks like the fixed figures in `LessonFigure.tsx`: a Quiet background, 16px corners, 20px of padding, a serif title, no border and no shadow.

- **Do** leave the look to the kit. The tutor writes no CSS and no `style` attribute.
- **Do** use the serif for the title only. Labels, numbers and buttons use the system font.
- **Don't** put a card inside the frame, a gradient, an emoji or an icon the kit does not supply.

## A visual is never

- **Decoration.** If removing it loses nothing from the lesson, remove it.
- **A dashboard.** No rows of number tiles, no several charts, no progress meters.
- **A quiz that gives the answer away.** The starting picture, the note and the readout must not answer the question above them. Graded questions stay in question cards and never get a visual beside them that shows the answer.
- **A game.** No score, streak, timer, lives or confetti.
- **A slideshow.** If each step only changes a sentence, use the existing steps figure.
- **An animation that plays by itself.** Motion starts when the learner asks.
- **A verdict.** No red, no "wrong". A ruled-out item is gray.
- **Made-up data passed off as real.** Label it "Illustrative" or compute it.

## What the kit provides

| Part | How to write it |
| --- | --- |
| Frame, title, note, question | `k-fig`, `k-title`, `k-note`, `k-ask` (`data-lead` changes "Predict first") |
| Changing sentence, footnote | `k-say` with `data-out`, `k-foot` |
| Drawing | `k-stage` with `Lati.plot`: axes, grid, ticks, `path`, `area`, `arrow`, `handle` |
| Marks | `k-line`, `k-dot`, `k-band`, `k-label`, changed by `k-soft`, `k-dash`, `k-on` |
| Row of values | `k-cells`, `k-cell`, with `k-on`, `k-off` and `data-tag` |
| Readout and legend | `k-readout`, `k-legend`, `k-key` |
| Controls | `k-slider`, `k-seg`, `k-stepper`, `k-play`, `k-reset`, `k-btn` |
| Helpers | `Lati.run`, `Lati.plot`, `Lati.fmt`, `Lati.range`, `Lati.clamp`, `Lati.rng`, `Lati.reduced` |

The host picks the theme with `?theme=dark` in the address or a `{ type: "lati:theme", theme }` message. With neither, the visual follows the device. The visual sends `{ type: "lati:height", height }` to its parent.

The four samples start with five lines that load the kit, so each opens on its own. In the app the host can add those lines, and the tutor then writes only the figure and the script.
