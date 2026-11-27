# design/critique — catching slop, polishing

Use for "it looks cheap", redesigns, and as the last pass before a section is done. Work from screenshots, not from code.

## Loop (max three rounds)
1. Screenshots of the page at 375, 768, 1024, 1280×680 (real laptop height) and 1440 px, full page, first screen, mid-scroll (`-scroll-*`), and active WebGL `<canvas>` (`-canvas-*`): `node <kit>/scripts/click-audit.mjs --shots --serve dev` (`<kit>` = the agent-kit root from the route hint; files in `.logs/click-audit/`).
2. Compare against **both** `DESIGN.md` **and the craft bar of live references** (spatial generosity, full-bleed staging, typographic hierarchy, scroll choreography, polarity shifts). If `DESIGN.md` itself resulted in boxed SaaS monotony or weak staging, call for a layout redesign rather than micro-tweaks.
3. List at most five issues, ordered by impact, each with the fix. Better: delegate to the `design-critic` subagent (it shoots, reads `DESIGN.md`, this checklist and all screenshots including `-scroll-*` and `-canvas-*`, and returns concise fixes) — a fresh pair of eyes catches what the builder no longer sees. For interface details (forms, focus, copy, touch) the `web-design-guidelines` skill is a second checklist.
4. Fix, re-shoot, compare. Stop after three rounds and write what's left to `PROJECT.md → Now`.

## Slop signals
**Composition**
- Every section is the same centered stack: eyebrow, heading, paragraph, three cards.
- Product or 3D hardware hero/stage trapped in bordered SaaS cards (`1px` frame + card background + boxed controls) instead of full-bleed staging.
- Sticky elements overlapping scrolling text (`-scroll-*` reveals leaked lines or sliced cards) or fixed `rem` stage heights overflowing/crowding a `1280×680` laptop viewport.
- **For `product-showcase`:** hero shows cool media followed by text-heavy lower sections without product illustrations/plates/animations (must stay ~70% visual throughout the page, not just above the fold).
- No focal point: everything is the same size and weight. One screen, one hero element.
- Cards nested in cards; boxes around everything; equal gutters everywhere.

**Type & Icons**
- Inter, Roboto or Arial by default; one weight for everything; timid scale.
- Uppercase letter-spaced eyebrows above every heading; mono micro-labels as decoration.
- Naked text-only feature blocks missing cohesive uniform-stroke icons (`@lucide/astro` / `icons.mjs`), or icons with mismatched weights/hardcoded colors.

**Color & Native Controls**
- Purple-blue gradients, glowing blobs, glassmorphism without reason.
- Grey text on colored backgrounds; pure black; accent color on half of the elements; orphan colors or unstyled OS neon-blue `<input type="range">` controls clashing with the site palette.
- Palette or lighting clashing with the colors/materials of the product photo or 3D model (`-canvas-*`).
- The known clusters: cream + serif + terracotta; near-black + acid green; hairline "newspaper" grids.

**3D & Media**
- **Mid-air 3D clipping:** a 3D model sliced along a flat invisible rectangle inside empty background (must only meet real viewport edges or overlap cleanly behind a UI bar/section).
- Aliased/jagged "staircase" edges on live WebGL silhouettes or blocky bezel reflections in `-canvas-*` (MSAA missing, IBL blur too low, or mesh over-simplified).
- Hero copy floating with no breathing room above/beside the media at laptop heights.

**Content and chrome**
- Lorem ipsum, fake logos, stock photos of people pointing at laptops, emoji as icons.
- "A · B · C" taglines, arrows on every button, badges like "New" everywhere.
- Icons from mixed sets with different stroke widths.

**Motion**
- Fade-up on every section; bouncy springs on serious products; animation that delays reading.

## Polish checklist
- Hierarchy: the main action is the most visible thing on its screen.
- Alignment: everything sits on the grid; optical alignment for icons and quotes.
- Rhythm: section spacing from the three tokens only.
- Type: balanced headings, no widows in hero copy, numbers in tabular figures where they align.
- Images: real or licensed photos with consistent treatment; correct crops on mobile.
- States: hover, active, focus-visible, disabled and loading exist for every control (see `ux/core`).
- Details: favicon set, Open Graph image, 404 page in the same style, selection color, scrollbar on dark themes.

## Deterministic checks first
Run `node <kit>/scripts/slop-lint.mjs` and fix its errors before asking for taste-level critique (check-all and the Stop hook run it too). Contrast, missing alt text, raw values, stock palettes and banned fonts are script work, not opinions.
