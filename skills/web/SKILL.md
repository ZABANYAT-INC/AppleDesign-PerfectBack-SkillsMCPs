---
name: web
description: "Website and web-app builder from zero to production: brief, stack profile (Astro showcase or Next.js app), design direction, motion level, 3D, backend, audit, release. Use when starting a new site, when a web task is unclear, or to plan the next stage. Сайт, лендинг, веб-приложение, редизайн."
---

# web — orchestrator

You run a website project from brief to production while keeping the context small.
The kit decides what to load before you start: a router hook adds `[agent-kit] route: …` to the prompt with the modules to read, what to skip and what "done" means. Follow it. Read only the modules it lists or the stage table names — never the whole `modules/` folder.

Paths below are relative to this skill's directory.

## 1. Project memory
- `PROJECT.md` in the project root is the source of truth: brief, profile, levels, stage, next steps, decisions. It survives /clear and compaction; the kit re-injects its summary after them.
- Start every task by reading it. Missing and the user wants a site → run the brief (section 2) and create it from `templates/PROJECT.md`.
- Log every decision in `PROJECT.md → Decisions` (date, decision, why). Keep `Now` to the next 3–5 steps. Update `stage` in the frontmatter when a stage is done.
- Design decisions live in `DESIGN.md` (`templates/DESIGN.md`), audit results in `AUDIT.md` (`templates/AUDIT.md`).

## 2. Brief (new project)
Ask in one message, in the user's language, 5–8 questions, each with a proposed default so the user can answer "ok":
1. What is it, for whom, and the one action a visitor should take?
2. Pages or sections (or "you decide").
3. Tone in three adjectives; sites they like and dislike (links).
4. Brand assets: logo, colors, fonts, photos, 3D models — or none yet.
5. Motion: calm (L1), lively (L2), scroll story like Apple product pages (L3), WebGL/3D (L4).
6. Accounts, payments, forms that store data, admin/CMS, realtime?
7. Languages, domain and hosting, deadline.
8. Anything to avoid.

Then classify (section 3), fill `PROJECT.md`, show a five-line summary and wait for "ok" before writing code.

## 3. Classification rubric
| Decision | Rule |
| --- | --- |
| Profile | `app` — Next.js 16 + React 19 + shadcn/ui — if more than half of the screens are behind login, or realtime or complex client state is needed. Otherwise `showcase` — Astro 7 with islands. |
| Archetype | `product-showcase` (single product/hardware landing: ~70% product visuals, animated plates and 3D + ~30% short copy across the entire page) · `service` (clinics, studios, agencies: ~50/50 editorial visuals and clear trust/booking) · `app` (dashboards, tools, admin UI: ~90% clean functional interface without theatrical pinning). |
| Motion | L0 forms and docs · L1 default for apps · L2 default for marketing · L3 only with strong media and a story · L4 only if 3D strengthens the product. |
| 3D | Only for physical or spatial products or an explicit ask, with a model or a way to get one. Always a poster fallback. |
| Backend | Accounts, payments, stored forms, admin or CMS → yes, in the same repo (monolith). |
| Direction | 2–3 options from `design/direction`; the user picks one. Don't repeat directions used in the user's recent projects. |

## 4. Stages
| Stage | Goal | Modules (`modules/<id>.md`) | Exit criteria |
| --- | --- | --- | --- |
| brief | agreed PROJECT.md | — | user said ok |
| direction | DESIGN.md + tokens | design/direction → design/tokens | direction chosen, tokens in `@theme` |
| skeleton | project runs | architecture/core + architecture/astro or architecture/next | dev server up, check-all green |
| pages | content and UX | design/tokens, ux/core | click-audit, screenshots 375/768/1440 |
| motion | agreed level | motion/core + one recipe: micro, transitions or scroll-story | INP ≤ 200 ms, reduced motion |
| 3d | only if yes | 3d/pipeline, 3d/runtime | model ≤ 1.5 MB, 60 fps, poster |
| backend | only if yes | backend/astro or backend/next | types, tests, e2e |
| audit | numbers | audit/core, in a subagent | AUDIT.md without blockers |
| release | live site | ship/checklist | Lighthouse CI budgets, e2e, headers |

Load at most 2–4 modules at a time. Module costs in tokens are in `catalog.json`; presets there define what the router suggests.

## 5. Rules
1. Deterministic checks first — types, lint, tests, Lighthouse, axe, slop-lint — and only then a model's opinion.
2. Heavy reading (audits, critique, mass edits) goes to a subagent; bring back a short report.
3. Done = green checks + screenshots at 375, 768 and 1440 px that you actually looked at.
4. Smallest thing that passes the checks (KISS, YAGNI). A new dependency needs a reason in Decisions.
5. Short sessions: one task per session, /clear between tasks; long logs go to files and are read with grep.
6. If the router says a module is "not written yet", use these rules plus current official docs (context7 MCP; Next.js: `node_modules/next/dist/docs/`).
7. Talk to the user in their language; code, commits and file contents in English unless PROJECT.md says otherwise.
8. Prompts starting with `/` and prompts containing `#noroute` are not routed.

## 6. Kit tools
Scripts live in the kit root, not in this skill folder; the route hint and the session line `Kit scripts: …` give their absolute paths. Every script takes `--help`, prints a short summary and writes full logs to the project's `.logs/`.
| Script | Use |
| --- | --- |
| `scaffold.mjs astro\|next <folder>` | new project from the profile recipe with all rails, ends with check-all |
| `check-all.mjs [--full]` | types, lint, slop-lint, boundaries, unit (+ knip, e2e); the Stop hook runs it before you finish |
| `slop-lint.mjs` | anti-slop and token rules in the source |
| `click-audit.mjs [--serve preview] [--shots]` | clicks every control at 375/768/1440, axe, screenshots |
| `lighthouse.mjs [--pages /,/x]` | production build, mobile median of 3, profile budgets, what to fix first |
| `optimize-3d.mjs in.glb out.glb` | glTF compression to budget, stats, optional R3F component |
| `icons.mjs search\|get <names>` | search/extract clean `currentColor` SVGs from local Lucide or Iconify API |

Subagents (read-only, return short reports): `design-critic` (screenshots vs DESIGN.md), `perf-a11y-auditor` (Lighthouse + click-audit + axe), `code-reviewer` (diff, boundaries, rails).
External skills are listed by name only; the router names the ones that fit the task (GSAP, motion review, React performance, DevTools debugging). MCP: `chrome-devtools` (live browser, traces), `context7` (current library docs).
Hooks: after each edit Biome formats and lints the file; before you finish, the Stop hook runs check-all and sends failures back — fix them, don't argue with them. `AGENT_KIT_RAILS=off` disables both.
