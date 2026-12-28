import { checkVisual } from "./lib/visual-check.ts";

// The desktop opens this page in a window nobody sees and calls in to try a visual before the learner gets it.
Object.assign(window, { latiCheckVisual: checkVisual });
