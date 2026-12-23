// The opening scene's clock, in screens scrolled. The page (show.js) and the
// 3D (gl/bar.js) read the same marks, so words and metal land together.
const FIRST = 2.05;   // the first plate starts moving
const EACH = 0.66;    // and one more every so often
export const T = {
  open: [0.05, 0.75],       // the film grows to a cinema screen
  strip: [1.15, 1.9],       // the film goes, the bar is stripped
  intro: [1.62, 2.12],      // "Now load it."
  plate: (i) => [FIRST + i * EACH, FIRST + i * EACH + 0.42],
  lift: [FIRST + 4 * EACH + 0.04, FIRST + 4 * EACH + 0.62],
  end: 5.5,
};
