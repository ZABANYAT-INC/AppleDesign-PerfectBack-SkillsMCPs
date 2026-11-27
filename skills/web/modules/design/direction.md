# design/direction — from brief to an agreed direction

Goal: a direction that could only belong to this product, agreed before any page code. Output: `DESIGN.md` (template in `templates/DESIGN.md`) and the `direction` field in `PROJECT.md`.

## 1. Read the brief as material
From `PROJECT.md → Brief` write down: what the product physically or emotionally is, who uses it and where (phone on the go, desk, store), the one action, three tone adjectives, constraints of the brand. Pull concrete nouns — materials, places, rituals, era — they become the visual vocabulary. Generic adjectives ("modern, clean") are not a direction.

## 2. Look at the niche
Open 3–5 live sites from the niche and 1–2 from outside it with a browser (Playwright or Chrome DevTools MCP). Dismiss any cookie/region modal first, screenshot the hero AND at least 1–2 mid-page product/story sections at 1440 and 375, and inspect real computed values via `evaluate_script` (`h1` and `body` font sizes, `h1/body` scale ratio, letter-spacing, section padding, background polarity shifts, and whether product media is full-bleed or boxed). Don't copy layouts; extract measured principles and record links + measured numbers in `DESIGN.md → References`.

## 3. Offer 2–3 directions
Each direction is a card of 6–8 lines:
- **Name** and one-line idea rooted in the brief nouns.
- **Type:** display and body families (free: Google Fonts, Fontshare, Fontsource), contrast between them.
- **Color:** 4–6 colors by role with hex or OKLCH; temperature and contrast level.
- **Layout grammar:** grid, density, alignment, how sections breathe.
- **Imagery:** photo, illustration, 3D, type-only; what's in the frames.
- **Motion character** and level (L0–L4), one signature moment.
- **Risk:** what could go wrong with this choice.

The options must differ on at least three axes: color temperature, type genre, layout density, imagery, motion. One safe, one bold, one unexpected-but-fitting is a good spread.

## 3a. Visual density by archetype (`PROJECT.md → archetype`)
- **`product-showcase`** (single flagship hardware/product page in the Apple tradition): maintain **~70% visuals / ~30% concise captions across the ENTIRE page**, not only the hero. Lower sections must still center product visuals, studio plates, or live animated schematics paired with short captions — never drop into walls of text or grey SaaS cards below the fold.
- **`service`** (clinics, studios, agencies, local businesses): balanced **~50/50** editorial photography, trust markers, and clear booking UX.
- **`app`** (SaaS dashboards, panels, tools): **~90% clean functional UI**; prioritize clarity, dense navigation, and speed without theatrical scroll-pinning.

Note: the vendor `apple-design` skill covers iOS/macOS touch gestures & spring physics, **not** Apple product marketing web pages. For hardware/product showcases:
- Stage hero objects and 3D scenes **full-bleed directly into the page backdrop** (zero `1px` bordered SaaS cards or rectangle frames around the hardware or its control dock, and never slice a 3D model against an invisible floating box edge).
- Harmonize background polarity, lighting rig, and accent hue with the physical product asset's real materials/details (never impose a clashing color story or raw OS blue controls).
- Alternate visual polarity and density across sections (e.g. dark studio theatre hero/story ↔ crisp light gallery editorial specs/engineering) and design hero/pinned heights with viewport-proportional sizing (`clamp` / `svh`) so short laptop windows (`1280×680`) never clip or crowd.

## 4. Avoid the AI defaults
Reject a direction if it lands in a known cluster: cream background + serif + terracotta; near-black + acid green; "newspaper" hairlines everywhere; identical SaaS cards with grey shadows and purple gradients; hero/3D hardware trapped in bordered cards with a boxed control bar underneath; sticky headings stacked above scrolling cards in the same column; template chrome — uppercase eyebrow labels over every heading, "A · B · C" lists, arrows on every button, mono micro-labels; fade-up on every section. Also: Inter or Arial by default, grey text on colored backgrounds, pure #000 on #fff for large areas, cards nested in cards. Full list and checks: `design/critique`.

## 5. Don't repeat yourself
If the router gave a directions journal path, read its last five entries and make the options differ from them. After the user picks, append one JSON line: `{"date","project","direction","fonts","palette"}`.

## 6. Token plan → approval
For the chosen direction write in `DESIGN.md`: colors by role, type scale, grid and spacing, radii and shadows, motion durations and easings, plus ASCII wireframes of the key screens (hero, one content block, footer; mobile and desktop). Check it against the brief: does the one action stand out? Spend boldness in one place. Show the user a short summary and wait for "ok". Then implement tokens with `design/tokens`.
