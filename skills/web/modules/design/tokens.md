# design/tokens — the design system in code

Tokens live in one place: `@theme` in the global stylesheet (Tailwind 4), mirrored in `DESIGN.md → Tokens`. Components use tokens only — no raw hex, px font sizes or ad-hoc shadows in markup.

## Layout of the stylesheet
```css
@import "tailwindcss";

/* semantic values, swapped by theme */
:root {
  --bg: oklch(98.5% 0.004 95);  --fg: oklch(22% 0.02 260);
  --surface: oklch(96% 0.006 95); --muted: oklch(48% 0.015 260);
  --accent: oklch(62% 0.19 35);  --accent-fg: oklch(99% 0 0);
  --border: oklch(90% 0.008 95);
}
.dark {
  --bg: oklch(17% 0.01 260); --fg: oklch(95% 0.005 95);
  /* … same roles … */
}

@custom-variant dark (&:where(.dark, .dark *));

@theme inline {
  --color-bg: var(--bg);         --color-fg: var(--fg);
  --color-surface: var(--surface); --color-muted: var(--muted);
  --color-accent: var(--accent); --color-accent-fg: var(--accent-fg);
  --color-border: var(--border);
}

@theme {
  --font-display: "Display Family", ui-serif, serif;
  --font-body: "Body Family", ui-sans-serif, system-ui, sans-serif;
  --text-display: clamp(2.75rem, 1.6rem + 5vw, 6rem);
  --text-h2: clamp(2rem, 1.4rem + 2.4vw, 3.25rem);
  --text-body: clamp(1rem, 0.96rem + 0.2vw, 1.125rem);
  --radius-card: 1.25rem;
  --shadow-card: 0 1px 2px oklch(0% 0 0 / 0.06), 0 8px 24px oklch(0% 0 0 / 0.06);
  --ease-out-soft: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-in-out-soft: cubic-bezier(0.65, 0, 0.35, 1);
}
```
Utilities follow automatically: `bg-bg`, `text-fg`, `text-muted`, `bg-accent`, `font-display`, `text-display`, `rounded-card`, `shadow-card`, `ease-out-soft`.

## Color
- 4–6 roles; colors defined in OKLCH so lightness steps are even. One accent, used for the main action and few highlights; avoid introducing orphan hues on individual widgets.
- Scope `color-scheme: dark` and `color-scheme: light` explicitly on sections matching their surface polarity — never leave a broad `light dark` hint that makes Safari paint dark-mode neon-blue OS controls inside a light section.
- Style `<input type="range">`, checkboxes, and switches explicitly with `appearance: none` + brand track/thumb tokens instead of relying on unstyled OS widgets.
- Contrast (WCAG 2.2 AA): body text ≥ 4.5:1, large text (≥ 24 px, or ≥ 18.7 px bold) ≥ 3:1, UI borders and icons ≥ 3:1. Check every text/background pair you actually use, in both themes.
- No grey text on colored backgrounds: use a tint of the background hue for muted text instead.
- Avoid pure black on pure white for large areas; tint both slightly.

## Icons & technical illustrations
- Use one consistent crisp vector icon pack (`@lucide/astro` in Astro, `lucide-react` in Next.js) OR extract/normalize SVGs via `node <kit>/scripts/icons.mjs search|get <names>` with uniform `stroke-width` (`1.5–1.75`) and `currentColor` so every icon recolors seamlessly from CSS tokens.
- Keep decorative inline SVGs `<svg aria-hidden="true">` with semantic token colors (no hardcoded `#hex`). For product schematics and waveforms, animate `transform` / `opacity` on subtle hairline SVGs paired with real hardware imagery.

## Type
- At most two families plus an optional mono. Variable fonts, self-hosted, `font-display: swap`; size-adjusted fallbacks to avoid layout shift.
- Fluid sizes with `clamp()`; a scale with clear steps (ratio 1.2–1.333 for UI, larger for editorial).
- Line height 1.05–1.2 for display, 1.5–1.7 for body; measure 60–75 characters (`max-w-[68ch]`).
- Negative tracking for big display sizes (−0.02 to −0.04 em), none for body.
- `text-wrap: balance` on headings, `text-wrap: pretty` on paragraphs.

## Space and grid
- Base unit from Tailwind (`--spacing: 0.25rem`); use multiples, not arbitrary values.
- Section rhythm from three sizes (e.g. 64 / 96 / 144 px desktop, scaled down on mobile).
- Container 1200–1440 px with fluid side padding (`clamp(1rem, 4vw, 3rem)`); 12 columns desktop, 4–6 mobile.

## Shape, depth, motion tokens
- Radii: one or two values for the whole site; nested radius = outer radius − padding.
- Shadows: soft, layered, few. Borders often work better than shadows on light themes.
- Motion tokens: durations 120–200 ms (UI), 300–600 ms (reveals), 800+ ms (hero storytelling only); 2–3 named easings. Details in `motion/core`.

## Done
Tokens exist in `@theme` and in `DESIGN.md`; no raw values in components (`grep -rnE "#[0-9a-fA-F]{3,8}|[0-9]+px" src/` shows only token files and justified exceptions); contrast checked in both themes.
