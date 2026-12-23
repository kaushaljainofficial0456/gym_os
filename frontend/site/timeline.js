// The opening scene's clock, in screens scrolled. The page (show.js) and the
// 3D (gl/bar.js) read the same marks, so words and metal land together.
//
// Upright screens, and phones on their side, run a shorter one: the film
// scrolls away like any other part of the page. Upright, the bar that rests
// under it grows into the room the film leaves, so the screen is never empty.
let first = 2.05;   // the first plate starts moving
let each = 0.66;    // and one more every so often
let move = 0.42;    // for this long
export const T = {
  open: [0.05, 0.75],       // the film grows to a cinema screen
  strip: [1.15, 1.9],       // the film goes, the bar is stripped
  intro: [1.62, 2.12],      // "Now load it."
  plate: (i) => [first + i * each, first + i * each + move],
  lift: [first + 4 * each + 0.04, first + 4 * each + 0.62],
  end: 5.5,
};
/** 'wide', 'tall' or 'low'. */
export function setClock(shape) {
  const flows = shape !== 'wide';
  [first, each, move] = { wide: [2.05, 0.66, 0.42], tall: [0.68, 0.43, 0.32], low: [1.2, 0.5, 0.36] }[shape];
  T.strip = { wide: [1.15, 1.9], tall: [0.48, 0.82], low: [0.6, 1.2] }[shape];
  T.intro = shape === 'tall' ? [0.27, 0.66] : [1.62, 2.12];
  T.lift = [first + 4 * each + 0.04, first + 4 * each + (flows ? 0.5 : 0.62)];
  T.end = { wide: 5.5, tall: 3.1, low: 3.85 }[shape];         // .show is this tall, plus one screen (landing.css)
}
