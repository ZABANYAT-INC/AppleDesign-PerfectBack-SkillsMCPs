# ux/core — states, feedback, accessibility

## Norms
- INP ≤ 200 ms at the 75th percentile; respond to every input within 100 ms (visual feedback), even if the work takes longer.
- Response times: 0.1 s feels instant, 1 s keeps the flow, 10 s is the limit of attention — show progress beyond 1 s, allow cancel beyond 10 s.
- Target size ≥ 24 × 24 CSS px (WCAG 2.2 AA), 44 × 44 for primary touch targets.
- Inputs ≥ 16 px font on mobile (prevents iOS zoom); `touch-action: manipulation` on controls.

## Every interactive element has
hover (where hover exists), active/pressed, focus-visible, disabled, loading — and an accessible name. Links are `<a href>`, actions are `<button>`; never a clickable `<div>`.

## Feedback and loading
- Buttons keep their label and width while loading; spinner after 150–300 ms, visible at least 300–500 ms.
- Optimistic updates for cheap, reversible actions, with rollback and a message on failure; undo instead of "Are you sure?" where possible; confirm only destructive, irreversible actions, naming the object ("Delete project Alpha").
- Async messages in an `aria-live="polite"` region; errors next to the field and summarized at the top of long forms.
- Skeletons for content areas > 300 ms, matching the final layout.

## Forms
- Labels always visible (placeholder is not a label); correct `type`, `inputmode`, `autocomplete`.
- Validate on blur and on submit, not on every keystroke; keep the user's input after errors.
- The form works without JS (Astro Actions with `accept: 'form'`, Next.js Server Actions); JS enhances it.
- One primary action per form; Enter submits.

## Navigation and state
- State that matters lives in the URL: filters, tabs, pagination, search, selected item. Back and forward work; links can be opened in a new tab.
- Scroll position restored on back; focus moved to the new content's heading after client-side navigation.
- Empty states explain what's missing and offer the next action; error pages (404, 500) keep navigation.

## Accessibility baseline
- Semantic landmarks (`header`, `nav`, `main`, `footer`), one `h1`, headings in order.
- Keyboard: everything reachable and operable, visible focus, no traps; dialogs trap focus and return it on close (native `<dialog>` does).
- Images: meaningful `alt`, decorative `alt=""`; icons-only buttons get `aria-label`.
- Color is never the only signal; contrast per `design/tokens`.
- Motion respects reduced motion (`motion/core`).

## Click audit (automated)
Run `node <kit>/scripts/click-audit.mjs` (`<kit>` = the agent-kit root from the route hint; `--serve preview` builds and serves the project itself, `--pages /,/pricing` for more routes): it clicks every control on 375/768/1440 px, runs axe, saves screenshots to `.logs/click-audit/` and prints a short list of problems. Without it, with Playwright: collect every `a, button, [role=button], input, select, textarea, summary`; for each check visible size ≥ 24 px, accessible name, visible focus ring after Tab, cursor, and that clicking changes something (navigation, DOM, network) without console errors. Add `@axe-core/playwright` for WCAG checks:
```ts
import AxeBuilder from '@axe-core/playwright';
const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
expect(violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
```
Screenshots at 375, 768 and 1440 px for every new page or block (`click-audit.mjs --shots`).
