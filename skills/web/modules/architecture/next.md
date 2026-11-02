# architecture/next — "app" profile: Next.js 16 + React 19

SaaS, dashboards, accounts, complex forms, realtime. Marketing pages of the same product live in the same app.

## Scaffold
```bash
node <kit>/scripts/scaffold.mjs next <folder> --title "…" --description "…" --lang ru
```
`<kit>` is the agent-kit root (full paths are in the route hint and the session's `Kit scripts:` line). The script runs pinned `create-next-app` (TypeScript, Tailwind 4, App Router, `src/`, `@/*`, Biome, pnpm) in a temp folder and moves files in without overwriting `PROJECT.md`, `DESIGN.md`, `.claude/` or `.mcp.json`. It runs `shadcn init` and moves shadcn into `src/shared/ui`, `src/shared/lib` (components.json aliases point there, so `shadcn add` lands in the right layer), adds the shadcn MCP to `.mcp.json`, dependency-cruiser, knip, Vitest, Playwright + axe with a smoke test, README, a git commit, then runs check-all.
- Add components with `pnpm dlx shadcn@latest add button input form dialog …`; they arrive in `src/shared/ui`.
- Zod is not preinstalled: `pnpm add zod` together with the first boundary (form, action, env, webhook).
- `next lint` no longer exists in Next.js 16; Biome is the linter. Turbopack is the default for `dev` and `build`. Requirements: Node ≥ 20.9, TypeScript ≥ 5.1.
- Next.js docs for the installed version ship in `node_modules/next/dist/docs/`; the generated `AGENTS.md` points there. Read them before using an API you are unsure about — they beat memory. Other libraries: context7 MCP.

## Structure
```text
src/
  app/(marketing)/    public pages, mostly static
  app/(app)/          screens behind login
  app/api/            route handlers: webhooks, auth, public API
  widgets/ features/ entities/ shared/     see architecture/core
  server/             db, auth, services — every file starts with import 'server-only'
proxy.ts              optimistic redirects (replaces middleware.ts in Next.js 16)
```

## Rules
- Server Components by default. `"use client"` only on leaves with interaction; props must be serializable. Client code never imports `server/`.
- Request APIs are async: `await cookies()`, `await headers()`, `await params`, `await searchParams`.
- Data: read in Server Components close to where it's used. Mutations: Server Actions that validate input with Zod and check auth inside the action. Route Handlers for webhooks and public endpoints.
- Caching (Cache Components): `cacheComponents: true` in `next.config.ts`, `"use cache"` with `cacheLife` and `cacheTag`. After a mutation call `updateTag(tag)` for read-your-writes, `revalidateTag(tag, 'max')` for stale-while-revalidate, `refresh()` to refresh the client router.
- `proxy.ts` only does cheap optimistic checks (cookie present → continue). Real authorization happens in pages, actions and handlers.
- Loading and errors: `loading.tsx` and Suspense around slow data, skeletons matching the final layout, `error.tsx` per segment, `not-found.tsx`, `global-error.tsx`.
- Forms: React 19 `useActionState` and `useFormStatus`; they must work without JS; `useOptimistic` with rollback for instant feedback.
- State: URL search params for filters, tabs and pagination; server state through RSC; local state in components; a global client store only when proven necessary.
- React Compiler on (`reactCompiler: true`); don't add `useMemo`/`useCallback` by default.
- Images: `next/image` with `sizes`; the LCP image gets `loading="eager"` and `fetchPriority="high"` (`priority` is deprecated in 16).
- Fonts: `next/font` with CSS variables that feed Tailwind `@theme`.
- Motion: Motion (`motion/react`) for component and layout animation; GSAP through `@gsap/react` `useGSAP` for timelines and ScrollTrigger.
- 3D: R3F + drei in a client component loaded with `next/dynamic` and a poster placeholder (see 3d/runtime).

## Budgets
First-load JS per route ≤ 170 KB gzip for app screens, ≤ 120 KB for marketing pages; LCP ≤ 2.5 s; INP ≤ 200 ms; CLS ≤ 0.1.

## Commands
`pnpm dev` · `pnpm build && pnpm start` · all rails: `node <kit>/scripts/check-all.mjs` (`--full` adds knip and e2e) · single steps: `pnpm tsc --noEmit` · `pnpm biome check --write` · `pnpm vitest run` · `pnpm playwright test`
- React and Next.js performance rules (waterfalls, bundle size, re-renders): invoke the `vercel-react-best-practices` skill when optimizing.
