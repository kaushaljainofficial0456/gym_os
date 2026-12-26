# SK OS Design System

**For:** Manavi (frontend) · **Branch:** `ui-manavi`
**Live showcase:** run `npm run dev`, open **`/design`** — no login needed.

Everything here is **additive**. No existing component was rewritten, and no page
had to change to land it. `components/UI.jsx`, `components/motion.jsx` and
`utils.js`'s `cls()` all still work exactly as before.

---

## 0. The current look (December 2026)

Read this first; where an older section below disagrees, this one wins.

- **Colour.** Dark mode is neutral graphite with blush-white text. Light mode is
  warm paper. The one bright thing on a screen is the main button
  (`.btn-primary`: platinum in dark, burgundy in light, the gym's own colour in
  a branded gym). Other colour belongs to data and to the soft tint behind an
  icon (`--m-training`, `--m-nutrition`, `--m-body`...).
- **Food colours.** Calories are rose (`--m-nutrition`). Protein, carbs and fat
  are one warm family, `--mac-p` champagne, `--mac-c` rose gold, `--mac-f` wine,
  always with the name beside them. A tick is one colour, never split into the
  three. (Green, orange and blue were tried and looked like a flag.)
- **Filled buttons and selected chips** use `--accent-grad` or `--cta-solid`
  with `--cta-ink` for the text. Not `--ink` on `--bg`, which ignores branding.
- **Type.** SF Pro on Apple devices, Inter everywhere else (one file, with the
  optical-size axis). Sentient only for sign-in titles. Nothing
  below 12px, and no wide-tracked capitals: section labels are 13px sentence
  case (`.t-micro`, `.section-title`, `.kicker`). Bar and phone tab labels are
  the one exception.
- **Icons.** `<Icon name>` is one family: a thin line over a soft fill. Use it
  instead of typing ✓, × or an emoji into the page.
- **3D.** `<Art name>` shows a rendered object from `public/art` (10-18 kB each).
  Use it for empty states and one hero per page at most. Live 3D stays for the
  body model, loads lazily and renders only when something changes.
- **Charts.** `<TrendArea>` draws lines and areas; pass `value: null` for a day
  with nothing logged, `snap` to read the nearest reading, `mark: true` to ring a
  point. Amounts per day or week are `<Columns>` (`pages/client/progress/parts.jsx`):
  equal-size columns counted back from today, today never averaged in while it is
  unfinished. One axis, a figure above every chart, text in ink colours. There is
  no chart library.
- **Motion.** One spring (`--app-spring`, `--ws-spring`), `transform` and
  `opacity` only, nothing that repeats forever, and reduced motion respected.
- **How pages move** is one shared piece, `components/shell/pageFeel.js`, used by
  all three layouts. Pages open at their top and slide in from the side their tab
  is on; Back returns to where you were; the page title tucks into the top bar;
  cards below the fold rise the first time they are reached. You get this for
  free from `.card`, `.ws-group` or `.mp-card`. Add `data-rise` to anything else that
  should arrive the same way, `data-fill` to the coloured part of a progress bar
  (its track must clip), and `data-still` to opt out. Do not add a second
  scroll-into-view animation to a card. `e2e/motion.spec.js` scrolls every main page
  and fails if a card stays hidden.
- **New CSS** goes in the lazy file of the portal that uses it. `theme.css` loads
  before the first screen and has a size limit (`npm run check:bundle`).
- **Choosing a date, a time or one of a list.** Never the browser's own
  control (`<input type="date">`, `<select>`): use `components/pick/`
  (`DateField`, `TimeField`, `DateTimeField`, `SelectField`, `Select`). They
  take the same props and answer with the same strings. The folder is copied
  as it is into `admin/`; a test fails if the two differ or a browser control
  comes back. A choice of two to five short words is `workout/Choice.jsx`.
- **Things that change place.** When a row opens, or a card is added, taken
  away or dragged, its neighbours travel to their new place: `useGlide()`
  (`design/motion/glide.js`) on the box, `data-glide` on each part,
  `data-glide="in"` on one that also fades in. It measures once per change
  and moves with `translate` only, so it stays smooth on a cheap phone. It
  does nothing when the window is resized or the phone is turned.
- **Numbers that change** roll to their new value with `Roll`
  (`design/motion/roll.jsx`), from the value on screen, never from zero.
  What a member just did shows at once and is saved behind it;
  if saving fails it goes back and says so.
- **Work that can wait** (a chart, a sheet's code, a second list) starts after
  the page has moved: `useLater()` and `warmAll()`.
- **Inner screens count.** Every sheet, tab and opened row is measured at 320,
  390 and 1440 px by `e2e/layoutAudit.js` (see `e2e/workout.spec.js`): nothing
  cut, nothing lying on something else, every control reachable. A new view
  gets a line in that list.

---

## 1. What this is, in one paragraph

Three layers: **tokens** (colour/motion/elevation defined once), **motion**
(framer-motion primitives for things CSS can't do), and **3D** (a lazy,
performance-tiered R3F wrapper). Import from one place:

```js
import { cn, Reveal, Tilt, Pressable, AnimatedNumber, AmbientBackdrop } from '../design';
```

---

## 2. Tokens — the important change

### The problem it fixes

Light mode was implemented by overriding individual Tailwind classes with
`!important` — **110 of them** in `theme.css`. The same brand colour existed in
four places at once (Tailwind config hex, CSS variable, a hardcoded
`linear-gradient(...)` inside three components, and again as a light-mode
override). Two token *names* had also drifted from their values: `ember` was
`#0A8A85` (a teal, not an ember) and `gold` was `#14C4BC` (a cyan, not a gold).

### How it works now

A colour is defined **once**, as a CSS variable, in channel form:

```css
:root       { --accent-rgb: 20 196 188; }   /* dark  */
.light      { --accent-rgb: 140 106 77; }   /* light */
```

Tailwind consumes it so opacity modifiers keep working:

```js
accent: 'rgb(var(--accent-rgb) / <alpha-value>)'
```

```jsx
<div className="bg-accent" />       {/* full opacity      */}
<div className="bg-accent/30" />    {/* 30% — still works */}
```

Light mode now needs **no override for these** — it redefines the variable.

### Use these names

| Use | Not |
|---|---|
| `accent`, `accent-deep` | ~~`gold`~~, ~~`ember`~~ |

`gold`/`ember` still work — ~120 usages depend on them — but they're aliases now
and shouldn't be used in new code.

### ⚠️ One deliberate exception — don't "fix" it

`line`, `mute`, `faint` are **still literal `rgba()`**, not channel tokens.

They bake in an alpha and are used *both* bare (`border-line` must stay a `.07`
hairline) *and* with modifiers (`border-line/40`). A channel token can't serve
both: Tailwind substitutes `<alpha-value>` with `1` when there's no modifier,
which would turn **every hairline border in the app into solid white**.

Converting them "for consistency" is a visible regression. The reasoning is
also in `src/design/tokens.js`.

---

## 3. Motion

CSS keyframes in `theme.css` are fine and stay. framer-motion is for what CSS
can't do: **interruptible** and **gesture-driven** motion.

| Primitive | Use for |
|---|---|
| `<Reveal>` | Scroll-into-view entrance. **Same API** as `components/motion.jsx` — drop-in |
| `<Stagger>` | Sequenced children |
| `<PageTransition>` | Route change |
| `<Tilt>` | Pointer-tracked 3D card tilt — **CSS transform, no WebGL** |
| `<Pressable>` | Press feedback. Renders a real `<button>` |
| `<AnimatedNumber>` | Springs to a value, retargets mid-flight |

One house easing curve, `cubic-bezier(.22, .8, .3, 1)`, shared with the existing
CSS so both engines feel identical. A second "house curve" would just make the
app feel like two apps.

**Reduced motion is enforced in JS, not just CSS.** `theme.css` zeroes CSS
animation durations under `prefers-reduced-motion`, but that rule cannot reach
framer-motion, which animates via inline style. Every primitive above checks the
preference itself and renders the final state directly.

**`Tilt` is the one to reach for most.** It gives depth for the cost of a CSS
transform, so it works anywhere — unlike a real 3D `Stage`.

---

## 4. 3D

### Use it for

- Ambient backdrops behind a hero or empty state
- **One** standout moment (workout complete, streak milestone)
- Genuinely spatial content (a muscle map)

### Do not use it for

- Anything behind a number the user reads — motion hurts legibility
- More than one `Stage` on screen at once
- Decoration a CSS gradient or `<Tilt>` would achieve
- Lists, tables, anything that scrolls

### Usage

```jsx
<div className="relative overflow-hidden">
  <AmbientBackdrop />
  {/* content */}
</div>
```

That's the whole API. It handles: lazy-loading three.js, gating on visibility,
device tiering, reduced-motion, missing WebGL, and re-tinting on theme change.

### ⚠️ The rule that actually matters

**Never import `Stage` or a scene from `design/index.js`, and never import them
statically from a screen.**

This was measured, not theorised. The first version of this system exported
`Stage` from the barrel, assuming lazy-loading the *scene* was enough. It isn't
— `Stage` imports `Canvas` from `@react-three/fiber`, so anything reaching it
statically pulls in the whole renderer. The entry chunk went from **224 kB to
509 kB gzipped**, with three.js hoisted out of its lazy chunk into the bundle
every user downloads on first paint.

`AmbientBackdrop` is the lazy boundary and contains no 3D imports — that's why
it's the only 3D thing exported. New 3D surface? Put it behind its own
`React.lazy`.

### Measured bundle impact

| Chunk | gzip | When downloaded |
|---|---:|---|
| entry | **224.4 kB** | always |
| `three.module` | 189.7 kB | first 3D surface only |
| `AmbientBackdropImpl` (R3F) | 44.8 kB | first 3D surface only |
| `AuroraField` scene | 0.9 kB | first 3D surface only |
| `DesignSystem` (`/design`) | 49.2 kB | only if visited |

Baseline entry before any of this work: **224.3 kB**. The design system costs
**+0.1 kB** on first load. Everything else is deferred.

### Performance tiering

`Stage` picks DPR / antialiasing / shadows from a device tier
(`deviceMemory`, `hardwareConcurrency`, pointer type), then **downgrades** if
frames run over a 22 ms budget for 45 consecutive frames. Downgrade is one-way
on purpose — a renderer that upgrades and downgrades at the boundary produces
visible quality pumping, which is worse than running a notch lower.

Scenes read the resolved tier via `useStageTier()` and scale their own workload
(`AuroraField` draws 60/140/260 particles). Without that, tiering would only
control renderer settings while the scene kept drawing the same load.

DPR clamping matters most: an unclamped DPR of 3 renders **nine times** the
pixels of DPR 1 — the most common cause of a beautiful scene at 15 fps.

---

## 5. `cn()` vs `cls()`

`cls()` (in `utils.js`) joins strings. `cn()` also **resolves Tailwind
conflicts**:

```js
cls('p-5', 'p-2')  // "p-5 p-2" — winner depends on stylesheet order
cn('p-5', 'p-2')   // "p-2"     — caller wins, predictably
```

Use `cn()` in anything that accepts a `className` prop meant to override a
default. `cls()` is untouched and still used by existing components.

---

## 6. What is NOT done — honest list

1. **~102 `!important` light-mode overrides still exist in `theme.css`.** Only
   the ones for `.btn-primary`, `.tab.active` and `.navlink.active` were
   removed (those three are now token-driven). The rest are *redundant* now
   for tokenised colours — they set the same value the variable already
   produces — but removing them is a separate, visually-verifiable pass, and
   deleting ~100 rules while a teammate is actively editing the same file is
   how you get a merge conflict *and* a regression at once.
2. **`line`/`mute`/`faint` still theme via override**, by design — see §2.
3. **One deliberate visual change:** the light-mode primary button was a *solid*
   brown; it is now a brown→tan gradient, matching how dark mode has always
   treated it. Verified in-browser. If you prefer the flat fill, set
   `--accent-grad` in `.light` to a single-colour gradient — one line, one
   place.
4. **`lucide-react` is installed but unused.** The app currently uses emoji as
   icons (`🫙`, `⚠️`, `✕`). Swapping to a real icon set is a genuine polish win
   but touches many files, so it wasn't bundled into this change.
5. **Pre-existing vulnerabilities were left alone** — `vite`/`esbuild`
   (dev-server only) and `react-router-dom`. Neither comes from the new
   packages. `npm audit fix --force` installs Vite 8, a breaking change; that's
   a team decision, not a silent one.
6. **No existing page uses the new primitives yet.** The system is built and
   proven on `/design`; adopting it screen-by-screen is the next step.

---

## 7. Files

| Path | Purpose |
|---|---|
| `src/design/tokens.js` | Source of truth — colour, motion, perf, radius, z |
| `src/design/cn.js` | className merge helper |
| `src/design/motion/index.jsx` | Motion primitives |
| `src/design/three/AmbientBackdrop.jsx` | **Lazy boundary** — the 3D entry point |
| `src/design/three/AmbientBackdropImpl.jsx` | 3D half; never import statically |
| `src/design/three/Stage.jsx` | Canvas wrapper, tiering, gating |
| `src/design/three/webgl.js` | Capability check, deliberately three-free |
| `src/design/three/useDeviceTier.js` | Tier detection + adaptive downgrade |
| `src/design/three/scenes/AuroraField.jsx` | Default ambient scene |
| `src/pages/DesignSystem.jsx` | The `/design` showcase |

Questions on any of this — ask before building around it.
