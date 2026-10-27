# architecture/core — structure, boundaries, rails

Use for the skeleton, new features and refactors. Stack recipes: `architecture/astro` (showcase), `architecture/next` (app).

## Principles
- **KISS.** The simplest code that passes the checks. Extract an abstraction on the third repetition, not before.
- **YAGNI.** No options, layers or config "for later". knip stays clean: no unused files, dependencies or exports.
- **SOLID, pragmatic.** One responsibility per module and component. Interfaces only at external boundaries (payments, email, storage, analytics). No DI containers.
- **Server first.** Render on the server; ship JS only where interaction needs it.
- **Types are the contract.** TypeScript strict; Zod at every boundary: forms, actions, env, external APIs, webhooks.

## Folders — lightweight Feature-Sliced Design
```text
src/
  pages/ | app/   routes: thin, compose widgets, no business logic
  widgets/        page blocks: hero, pricing, header, footer
  features/       user actions: auth, checkout, search, subscribe
  entities/       business objects: user, product, order — types, schemas, queries
  shared/         ui (design system), lib, config, api client — no business logic
```
- Imports go down only: routes → widgets → features → entities → shared. Never up, never sideways between slices of one layer.
- A slice exposes `index.ts`; import the slice, not its internals.
- Colocate component, styles, test and fixtures in one folder. No `utils/` dump: name files by purpose (`shared/lib/format-price.ts`).
- Server-only code lives in `server/` or `*.server.ts`; in Next.js it starts with `import 'server-only'`.

## Naming
- Files kebab-case, components PascalCase, one exported component per file.
- Booleans `is/has/can…`; event props `onX`, local handlers `handleX`.
- Names describe the domain (`PricingTier`), not the shape (`DataItem`).

## Rails — set up in the skeleton stage
| Check | Tool | When |
| --- | --- | --- |
| Format and lint | Biome: `biome check --write` | after each edit (hook) |
| Types | `tsc --noEmit`; Astro: `astro check` | end of task, CI |
| Layers and cycles | dependency-cruiser: layers down only, no cycles, no deep imports | CI |
| Dead code | knip | CI, before release |
| Unit | Vitest | end of task, CI |
| E2E | Playwright | before merge and release |
A red rail blocks "done". Never silence a rule to get green; fix the cause or record the exception in Decisions.

Minimal dependency-cruiser rule for layers (extend per layer):
```js
{ name: 'no-upward-imports', severity: 'error',
  from: { path: '^src/shared' }, to: { path: '^src/(entities|features|widgets|pages|app)' } }
```

## Config baseline
- `tsconfig`: `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, alias `@/*` → `src/*`.
- Scripts: `dev`, `build`, `preview`, `check` (types + lint), `test`, `test:e2e`, `knip`.
- Env is validated once at startup (Astro `astro:env`; Next: Zod schema in `shared/config/env.ts`). Nothing else reads `process.env`.
- Node LTS ≥ 22.12, one package manager (pnpm), committed lockfile, `.nvmrc` or `engines`.

## Dependencies
Before adding one: can the platform or the framework do it (CSS, Web APIs, built-ins)? Check size, maintenance and license (MIT, Apache-2.0, BSD). Record every new runtime dependency in `PROJECT.md → Decisions`.

## Errors and logs
- Expected failures are values at boundaries (`{ ok: false, error }`); throw only for bugs.
- One error boundary per route segment: friendly message and retry for the user, details to logs.
- Structured server logs with a request id; no secrets or personal data.

## Done
check-all green, boundaries clean, no TODO without an issue, `PROJECT.md` updated.
