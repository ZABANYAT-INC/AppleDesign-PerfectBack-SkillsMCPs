# design/critique — catching slop, polishing

Use for "it looks cheap", redesigns, and as the last pass before a section is done. Work from screenshots, not from code.

## Loop (max three rounds)
1. Screenshots of the page at 375, 768 and 1440 px, full page plus the first screen: `node <kit>/scripts/click-audit.mjs --shots --serve dev` (`<kit>` = the agent-kit root from the route hint; files in `.logs/click-audit/`).
2. Compare with `DESIGN.md`: direction, tokens, signature moment.
3. List at most five issues, ordered by impact, each with the fix. Better: delegate to the `design-critic` subagent (it shoots, reads `DESIGN.md` and this checklist, returns ≤ 10 lines) — a fresh pair of eyes catches what the builder no longer sees. For interface details (forms, focus, copy, touch) the `web-design-guidelines` skill is a second checklist.
4. Fix, re-shoot, compare. Stop after three rounds and write what's left to `PROJECT.md → Now`.

## Slop signals
**Composition**
- Every section is the same centered stack: eyebrow, heading, paragraph, three cards.
- No focal point: everything is the same size and weight. One screen, one hero element.
- Cards nested in cards; boxes around everything; equal gutters everywhere.

**Type**
- Inter, Roboto or Arial by default; one weight for everything; timid scale.
- Uppercase letter-spaced eyebrows above every heading; mono micro-labels as decoration.

**Color**
- Purple-blue gradients, glowing blobs, glassmorphism without reason.
- Grey text on colored backgrounds; pure black; accent color on half of the elements.
- The known clusters: cream + serif + terracotta; near-black + acid green; hairline "newspaper" grids.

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
