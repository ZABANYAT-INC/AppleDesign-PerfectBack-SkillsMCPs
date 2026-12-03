# motion/scroll-story — L3 scroll storytelling

Apple-style product sections: a pinned stage, the story advancing with scroll. Use for one or two key moments per page, with strong media. Tools: GSAP ScrollTrigger, `<video>` or a canvas frame sequence. Avoid scroll-jacking: native scrolling always works.

## Pinned, scrubbed timeline
```js
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
gsap.registerPlugin(ScrollTrigger);

const mm = gsap.matchMedia();
mm.add('(prefers-reduced-motion: no-preference) and (min-width: 768px)', () => {
  const tl = gsap.timeline({
    scrollTrigger: { trigger: '.story', start: 'top top', end: '+=200%', pin: true, scrub: 0.5, anticipatePin: 1, invalidateOnRefresh: true },
  });
  tl.from('.story-copy-1', { autoAlpha: 0, y: 24 })
    .to('.story-media', { scale: 0.8, borderRadius: 24 }, '<')
    .from('.story-copy-2', { autoAlpha: 0, y: 24 });
});
```
- `end: '+=200%'` = two viewports of scroll; keep each story ≤ 3–4 viewports.
- `scrub: 0.3–1` smooths; `true` ties exactly to scroll.
- After fonts and images load, or after layout changes: `ScrollTrigger.refresh()`.
- Mobile: shorter or unpinned version; reduced motion: static stacked layout with posters.
- Pinning in a flex or grid parent: pin a wrapper, set `pinSpacing` consciously.

## Viewport fit & zero sticky overlap
- **Never** make a heading or tab bar `position: sticky` inside the same column directly above scrolling story cards: scrolling cards will leak through any gap beneath the navbar and clip awkwardly under the sticky header.
- **Full-viewport 3D stage:** mount a scroll-driven 3D `<canvas>` full-bleed (`lg:absolute lg:inset-0 lg:h-full lg:w-full`) across the entire pinned wrapper (`calc(100svh - var(--nav-h))`) and offset framing via `camera.setViewOffset(...)` instead of boxing the canvas into a narrower column, so the 3D object never slices against an invisible mid-air border.
- **Zero mobile TBT bloat:** dynamically `import('gsap')` and `ScrollTrigger` **only** when `(min-width: 1024px) and (prefers-reduced-motion: no-preference)` matches, and avoid eager `IntersectionObserver` `rootMargin` immediately below a `100svh` hero so mobile never pays JS/WebGL parse cost at startup.
- Toggle `aria-hidden="true"` and `inert` on inactive pinned chapters so `click-audit` and screen readers only see active slide copy; keep all slides unhidden in SSR HTML so `< 1024 px`, `no-js`, and `prefers-reduced-motion: reduce` render cleanly in document flow.
- Verify mid-scroll states (`25% / 50% / 75%`) and compact laptop height (`1280×680`) in `click-audit.mjs` so pinned and sticky regions never collide.

## Scrub hygiene, hash reload & Safari 3D
- **Zero CSS transitions on ScrollTrigger targets:** never put Tailwind `transition-transform` on a progress bar or element updated by `ScrollTrigger` — wheel ticks restart the CSS transition continuously and make fills shudder in Safari. Attach a `{ paused: true }` GSAP tween via `animation` on `ScrollTrigger.create({ scrub, ...(tween ? { animation: tween } : {}) })` with `will-change-transform` and `force3D: true` (`tween?.kill()` on `matchMedia` revert).
- **Contrasting multi-pin pacing:** differentiate adjacent pinned acts (e.g. centered chromatic variant runway vs asymmetric split anatomy), assign decreasing `refreshPriority` (`2`, `1`) top-to-bottom, and call `ScrollTrigger.sort(); ScrollTrigger.refresh();`.
- **Prevent reload stranding on `#hash` links:** clicking `/#story` or `/#editions` jumps *before* GSAP inserts `.pin-spacer` heights, stranding reloads mid-way inside an earlier pin (and compact Safari bars hide `#hash`). Add a tiny synchronous `<head>` script that on `reload` (`navigation.type === 'reload'`) clears stale `#hash` via `history.replaceState`, sets `history.scrollRestoration = 'manual'`, and calls `window.scrollTo(0, 0)`; pair with `ScrollTrigger.clearScrollMemory('manual')` on non-hash loads, and re-align direct (non-reload) `/#section` jumps inside `requestAnimationFrame` after all pins finish refreshing.
- **Safari CSS 3D behind WebGL:** when nesting CSS `perspective` + `transform-style: preserve-3d` layers (e.g. concave curved backdrop text) behind a canvas, keep `overflow: hidden` and `opacity` strictly on the outermost wrapper above `perspective` so WebKit never flattens the 3D space.

## Video scrub
Simple and small, good for 3–8 s clips.
```bash
ffmpeg -i in.mov -an -vf "scale=1920:-2,fps=30" -c:v libx264 -preset slow -crf 24 -g 1 -pix_fmt yuv420p -movflags +faststart scrub.mp4
ffmpeg -i in.mov -an -vf "scale=960:-2,fps=24" -c:v libx264 -crf 26 -g 1 -pix_fmt yuv420p -movflags +faststart scrub-mobile.mp4
```
`-g 1` (every frame a keyframe) makes seeking smooth; expect larger files — keep ≤ 4–6 MB desktop.
```js
const video = document.querySelector('video.scrub');
video.pause();
ScrollTrigger.create({ trigger: '.scrub-section', start: 'top top', end: '+=150%', pin: true, scrub: true,
  onUpdate: (self) => { if (video.duration) video.currentTime = self.progress * video.duration; } });
```
Use `muted playsinline preload="auto"` and a poster; iOS seeks only after the video has loaded some data.

## Canvas frame sequence
Smoothest option (what Apple uses for many sequences); costs bandwidth.
- 60–150 frames, AVIF or WebP, 1280–1920 px wide desktop, half on mobile; total ≤ 3–6 MB.
- Preload the first frame eagerly (it is the poster), the rest when the section is ~1 viewport away.
```js
const frames = Array.from({ length: N }, (_, i) => `/seq/frame-${String(i + 1).padStart(4, '0')}.webp`);
const images = frames.map((src) => Object.assign(new Image(), { src, decoding: 'async' }));
const ctx = canvas.getContext('2d');
const state = { frame: 0 };
const draw = () => { const img = images[Math.round(state.frame)]; if (img.complete) ctx.drawImage(img, 0, 0, canvas.width, canvas.height); };
images[0].onload = draw;
gsap.to(state, { frame: N - 1, snap: 'frame', ease: 'none', onUpdate: draw,
  scrollTrigger: { trigger: '.seq', start: 'top top', end: '+=250%', pin: true, scrub: 0.5 } });
```
Size the canvas to its CSS box × `devicePixelRatio` (cap at 2).

## Smooth scrolling (optional)
Lenis only if the brief asks for "weighty" scroll; wire it to ScrollTrigger:
```js
const lenis = new Lenis();
lenis.on('scroll', ScrollTrigger.update);
gsap.ticker.add((t) => lenis.raf(t * 1000));
gsap.ticker.lagSmoothing(0);
```
Disable it under reduced motion and never on pages with long forms.

## Checks
60 fps while scrubbing (Performance panel), no layout shifts after pinning (CLS), INP unaffected, total media for the story within budget, reduced-motion and mobile versions reviewed in screenshots.
