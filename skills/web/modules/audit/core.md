# audit/core — speed and accessibility audit → AUDIT.md

Run the audit in the `perf-a11y-auditor` subagent (or any subagent): reports are large, the main thread gets only `AUDIT.md` (≤ 1k tokens). Measure a production build, never `dev`. `<kit>` below is the agent-kit root (full paths are in the route hint).

## Prepare
- Build and serve: Astro `pnpm build && pnpm preview` (:4321); Next `pnpm build && pnpm start` (:3000).
- Pages: home plus one page per template (product, article, pricing, dashboard), at most 5. Pages behind login: sign in with a test account in the same browser session.
- Record the environment: machine, `node -p process.arch`, Chrome version. x64 Node under Rosetta on Apple Silicon skews timings; compare runs only within one environment.
- Raw reports go to `.logs/audit/` (gitignored).

## Measure
1. **Lighthouse, mobile** (emulated mid phone, slow 4G, 4× CPU), 3 runs per page, median:
   `node <kit>/scripts/lighthouse.mjs --pages /,/pricing` builds, serves production and checks the profile budgets from `PROJECT.md` (scores, LCP, CLS, TBT, JS KB), then lists what to fix first. A deployed site: pass URLs instead. HTML and JSON reports: `.logs/lighthouse/`.
2. **Chrome DevTools MCP**, when connected: `emulate` (viewport `390x844x3,mobile,touch`, networkConditions `Slow 4G`, cpuThrottlingRate 4) → `performance_start_trace` (reload, autoStop) → `performance_analyze_insight` on the flagged insights (LCPBreakdown, RenderBlocking, DocumentLatency…). `lighthouse_audit` (device mobile) covers accessibility, SEO and best practices but not performance.
3. **INP**: during a trace, use the 3 heaviest controls (menu, tabs, filters, add to cart, 3D controls). Every interaction ≤ 200 ms; name the long task and its script.
4. **Accessibility and clicks**: `node <kit>/scripts/click-audit.mjs --serve preview --pages /,/pricing` clicks every control on 375/768/1440 px and runs axe (WCAG 2.2 AA): target size, accessible names, visible focus, dead clicks, broken links, horizontal scroll, content hidden without JS or with reduced motion. Pages behind login: `--storage-state <file>` (Playwright storage state of a test account). Open states (menu, dialog, form errors) need a manual pass with axe or the `a11y-debugging` skill. Then a keyboard pass: skip link, visible focus, logical order, no traps, Escape closes overlays. Contrast in both themes.
5. **JS and assets**: script bytes transferred on first load (Lighthouse network requests or DevTools Network, gzip/br). Astro: chunks in `dist/_astro/`; Next: `pnpm next analyze --output` (`next build` no longer prints First Load JS). List the 5 largest images, fonts, models and third-party scripts.
6. **Motion**: emulate `prefersReducedMotion: 'reduce'` — animation is off or simplified and all content is visible. 3D pages: frame rate while scrolling and the poster fallback.

## Thresholds
| Metric (mobile) | Pass |
| --- | --- |
| Lighthouse Performance | ≥ 90 |
| Accessibility, SEO, Best Practices | ≥ 95 |
| LCP | ≤ 2.5 s (showcase target 2.0 s) |
| CLS | ≤ 0.1 (showcase target 0.05) |
| INP (trace) / TBT (lab) | ≤ 200 ms / ≤ 200 ms |
| JS on first load | profile budget: `architecture/astro`, `architecture/next` |
| axe | 0 serious or critical |
A miss on any row is a blocker before release.

## Find the cause, not the symptom
- LCP: TTFB (server, cache) → resource load delay (late discovery, lazy hero, no preload) → load time (weight, format) → render delay (blocking CSS/JS, fonts, client rendering).
- CLS: media without dimensions, late fonts without metric overrides, injected banners, animations of layout properties.
- INP: long tasks in handlers, hydration of large islands, heavy third parties, layout thrashing.
- Accessibility: missing names on icon buttons, contrast, heading order, form labels and error links, focus lost after navigation.

## AUDIT.md
Fill the template `templates/AUDIT.md` (next to the web skill's `SKILL.md`) into the project root: date and commit, environment, verdict, a pages × metrics table, blockers ordered by impact with evidence (metric, element or file, KB or ms) and a concrete fix, then should-fix items. No raw logs. The main agent fixes from the top and re-runs only the affected measurements.
