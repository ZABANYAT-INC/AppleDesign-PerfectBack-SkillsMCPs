# motion/micro — L1 micro-interactions

Feedback for every control, in CSS. Tokens: `--ease-out-soft`, durations 120–200 ms.

## Buttons and links
```css
.btn {
  transition: transform 160ms var(--ease-out-soft), background-color 160ms, box-shadow 160ms;
}
.btn:hover { background-color: color-mix(in oklch, var(--accent), black 8%); }
.btn:active { transform: scale(0.97); transition-duration: 60ms; }
.btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.link { text-decoration-line: underline; text-decoration-color: transparent; text-underline-offset: 0.2em;
  transition: text-decoration-color 160ms; }
.link:hover { text-decoration-color: currentColor; }
@media (hover: none) { .btn:hover { background-color: var(--accent); } }
```
- Hover effects only on devices that hover (`@media (hover: hover)`), press feedback everywhere.
- The press state is faster than the release.

## Menus, popovers, dialogs
Use native `popover` and `<dialog>`; animate entry with `@starting-style` and exit with `transition-behavior: allow-discrete`:
```css
[popover] { opacity: 1; transform: translateY(0);
  transition: opacity 180ms, transform 180ms var(--ease-out-soft), overlay 180ms allow-discrete, display 180ms allow-discrete; }
@starting-style { [popover]:popover-open { opacity: 0; transform: translateY(-4px); } }
[popover]:not(:popover-open) { opacity: 0; transform: translateY(-4px); }
```
- Origin-aware: menus grow from their trigger (`transform-origin`).
- Tooltips appear after 300–500 ms of hover, instantly on keyboard focus, and disappear immediately.

## Toggles, tabs, accordions
- Switch thumb moves with `transform`; the track color changes.
- Tabs: the active indicator slides (transform on one element), panels cross-fade ≤ 150 ms.
- Accordions: `<details>` with `interpolate-size: allow-keywords` where supported (`@supports`), otherwise instant.

## Loading feedback
- A button shows its spinner only after 150–300 ms and keeps its label and width (no layout jump); once shown, the spinner stays at least 300–500 ms.
- Skeletons keep the final layout and use a subtle opacity pulse, not a moving shimmer on large areas.

## Reduced motion
```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; scroll-behavior: auto !important; }
}
```
Keep color and opacity feedback by re-enabling them for specific components if needed.
