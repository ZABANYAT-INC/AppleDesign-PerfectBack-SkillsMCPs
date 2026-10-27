# motion/transitions — L2 reveals, stagger, page and layout transitions

## Reveals on scroll
Content is visible by default; motion is added only when JS runs and the user allows motion.
```html
<script>document.documentElement.classList.add('js')</script>
```
```css
@media (prefers-reduced-motion: no-preference) {
  .js .reveal { opacity: 0; transform: translateY(16px); transition: opacity 500ms var(--ease-out-soft), transform 500ms var(--ease-out-soft); }
  .js .reveal.is-in { opacity: 1; transform: none; }
}
```
```js
const io = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); }
}, { rootMargin: '0px 0px -10% 0px' });
document.querySelectorAll('.reveal').forEach((el, i) => { el.style.transitionDelay = `${(i % 6) * 60}ms`; io.observe(el); });
```
- Reveal once; never re-hide on scroll up.
- Reveal groups, not every element: a section's heading and its items, with 40–80 ms stagger, max ~6 items per group.
- Progressive enhancement with CSS only: `animation-timeline: view()` inside `@supports`.
- Not every section gets a reveal. Pick the ones where entering matters.

## Page transitions
- Multi-page sites (Astro): `@view-transition { navigation: auto; }` plus `view-transition-name` on shared elements (product image, title). Keep them 200–400 ms. Unsupported browsers simply navigate.
- Name shared elements uniquely per page (`view-transition-name: product-<id>`); too many named elements slow transitions down.
- Next.js: Motion's `AnimatePresence` on route content or the React View Transition API if the project enables it; never delay navigation for an exit animation longer than 200 ms.

## Layout transitions (React)
```tsx
import { motion, AnimatePresence } from 'motion/react';
<motion.ul layout transition={{ type: 'spring', bounce: 0, duration: 0.35 }}>
  <AnimatePresence initial={false}>
    {items.map((it) => (
      <motion.li key={it.id} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} />
    ))}
  </AnimatePresence>
</motion.ul>
```
- Use `layout` for reorder, filter and expand; `MotionConfig reducedMotion="user"` at the root.
- Without React: FLIP by hand or GSAP Flip plugin.

## Sequenced intros (GSAP)
Hero intro on load: one timeline, ≤ 1.2 s total, text first readable within 300 ms.
```js
gsap.timeline({ defaults: { ease: 'power3.out', duration: 0.6 } })
  .from('.hero-title', { y: 24, autoAlpha: 0 })
  .from('.hero-media', { scale: 1.04, autoAlpha: 0 }, '<0.1')
  .from('.hero-cta', { y: 12, autoAlpha: 0 }, '<0.2');
```
Wrap in `gsap.matchMedia()` for reduced motion (see `motion/core`).
