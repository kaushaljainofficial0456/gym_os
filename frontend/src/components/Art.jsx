/**
 * The app's 3D objects: a dumbbell, a coin stack, a trophy.
 *
 * REAL 3D, RENDERED ONCE. They are modelled and lit in Blender (one set of
 * materials -- platinum, graphite, blush) and shipped as transparent WebP,
 * 8-16 kB each, loaded only when one comes into view. A live WebGL scene in
 * the same spot would cost 186 kB of three.js, a GPU context and a warm
 * phone to show an object that does not need to move.
 *
 * Decorative by definition: the words beside it say what it means, so it
 * has no alt text and is hidden from screen readers. `size` is the box; the
 * files are 360px so they stay sharp on a 3x phone at 120px.
 */
export const ART = ['bell', 'bowl', 'calendar', 'chat', 'clipboard', 'coins', 'dumbbell', 'flame', 'kettlebell', 'lock', 'moon', 'people', 'qr', 'search', 'shield', 'trophy'];

export default function Art({ name, size = 112, className = '', eager, style }) {
  return (
    <img className={`art ${className}`} src={`/art/${name}.webp`} width={size} height={size} alt="" aria-hidden="true"
      loading={eager ? 'eager' : 'lazy'} decoding="async" draggable="false" style={style} />
  );
}
