# motion/core — levels and rules

The level is chosen in the brief (`PROJECT.md → motion`). Motion explains change, guides attention and gives feedback; if it does none of these, remove it.

## Levels
| Level | What | Tools | Recipe |
| --- | --- | --- | --- |
| L0 | none: forms, docs, reduced motion | — | — |
| L1 | micro-interactions: hover, press, focus, toggles, menus | CSS transitions, `@starting-style` | `motion/micro` |
| L2 | reveals, stagger, page transitions, layout changes | View Transitions, IntersectionObserver, Motion (React), GSAP timelines | `motion/transitions` |
| L3 | scroll storytelling: pinning, scrubbing, video and frame sequences | GSAP ScrollTrigger, canvas | `motion/scroll-story` |
| L4 | WebGL and 3D | three.js, R3F | `3d/runtime` |
Each level includes the ones below it. A page has at most one L3 or L4 moment per screenful.

## Rules
1. **Reduced motion is a design, not an off switch.** Under `prefers-reduced-motion: reduce` keep opacity and color changes, drop movement, parallax, scrubbing and autoplay; show final states and posters.
2. **Choose the cheapest tool:** CSS → Web Animations API → GSAP or Motion. No library for what a transition can do.
3. **Animate `transform` and `opacity` only.** Never width, height, top, left, margin or box-shadow on scroll. `will-change` only on elements about to animate, removed afterwards.
4. **Interruptible and user-driven.** Animations respond to the user and can be interrupted; nothing blocks input; no animation longer than 300 ms stands between a click and its result.
5. **Small distances.** Reveals move 8–24 px; scale 0.96–1.02 for UI; rotation only with meaning.
6. **One easing family** from the tokens: ease-out for entering, ease-in for leaving, ease-in-out for moving between states. No bounce or elastic unless the brand is playful.
7. **Durations:** 120–200 ms UI feedback, 200–300 ms menus and dialogs, 300–600 ms reveals, longer only for hero storytelling.
8. **Content first.** Text is readable without waiting: no headline revealed letter by letter, no opacity 0 before JS loads (guard with a `.js` class on `<html>`).
9. **Clean up.** Kill timelines and ScrollTriggers when a component unmounts or a page swaps (`gsap.context()` / `useGSAP`, `ScrollTrigger.killAll()` on teardown); stop rAF loops off-screen.

## Reduced motion with GSAP
```js
const mm = gsap.matchMedia();
mm.add({ motion: '(prefers-reduced-motion: no-preference)', reduce: '(prefers-reduced-motion: reduce)' }, (ctx) => {
  if (ctx.conditions.reduce) { gsap.set('.reveal', { autoAlpha: 1 }); return; }
  gsap.from('.reveal', { y: 16, autoAlpha: 0, duration: 0.5, ease: 'power2.out', stagger: 0.06 });
});
```

## Browser support
- View Transitions: same-document in Chrome 111+, Firefox 144+, Safari 18+; cross-document in Chrome 126+ and Safari 18.2+, not yet in Firefox — always a progressive enhancement.
- CSS scroll-driven animations (`animation-timeline`): Chrome 115+, Safari 26+, Firefox 159+ — wrap in `@supports (animation-timeline: view())`.
- GSAP (all plugins free, including ScrollTrigger and SplitText) for anything that must work everywhere.

## Checks
- INP ≤ 200 ms on interactions near animated elements (Chrome DevTools trace).
- No long tasks > 50 ms from animation code; 60 fps in the Performance panel on scroll.
- Toggle reduced motion in DevTools → page still makes sense, nothing is hidden.
