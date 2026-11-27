# architecture/astro — "showcase" profile: Astro 7

Landings, product pages, brand sites, portfolios, blogs, catalogs. Every component renders to HTML and CSS; JS ships only in islands and page scripts.

## Scaffold
```bash
node <kit>/scripts/scaffold.mjs astro <folder> --title "…" --description "…" --lang ru --site https://…
```
`<kit>` is the agent-kit root (full paths are in the route hint and the session's `Kit scripts:` line). The script runs pinned `create-astro` in a temp folder and moves files in without overwriting `PROJECT.md`, `DESIGN.md`, `.claude/` or `.mcp.json`. It adds Tailwind 4 (`src/styles/global.css`), sitemap and robots, `astro/tsconfigs/strictest` with TypeScript 6, Biome, dependency-cruiser, knip, Vitest, Playwright + axe with a smoke test, README, a git commit, then runs check-all. Add later, only when the brief needs it:
```bash
pnpm add @lucide/astro             # crisp consistent UI icons (recolored via currentColor)
pnpm add gsap                      # motion L2+
pnpm add three                     # 3D (L4) only
pnpm astro add react               # only for islands that need client state or shadcn/ui
pnpm astro add node                # server features on your own server (Docker); or: pnpm astro add cloudflare
```
- Templates enable `build: { inlineStylesheets: 'always' }` in `astro.config.mjs` to eliminate render-blocking CSS roundtrips on 4G (`FCP` / `LCP`).
- `AGENTS.md` from create-astro stays: start the dev server with `pnpm astro dev --background`; manage it with `astro dev status|logs|stop`. Under an agent Astro 7 backgrounds `astro dev` and `astro preview` by itself: the command prints the URL and exits, the server keeps running until `pnpm astro dev stop` / `pnpm astro preview stop`. Kit scripts and `playwright.config.ts` start their own foreground server (`--ignore-lock`, e2e on port 4329), so a running dev server never gets in their way.
- Biome covers `src/` and configs (`public/` is excluded). In `.astro` files it sees only the frontmatter script, so unused-variable rules are off there — template usages are invisible to it.
- Library docs newer than your training data: context7 MCP (`resolve-library-id` → `get-library-docs`), or docs.astro.build.

## Structure
```text
src/
  pages/              routes (.astro, .md, .mdx); endpoints in pages/api/
  layouts/            BaseLayout.astro: <head>, meta, fonts, global CSS
  widgets/ features/ entities/ shared/     see architecture/core
  content.config.ts   content collections with Zod schemas (blog, products)
  actions/index.ts    Astro Actions (server)
  middleware.ts       session and auth → Astro.locals
  styles/global.css   @import "tailwindcss"; @theme tokens (design/tokens)
  assets/             images processed by astro:assets
public/               files served as-is: favicons, posters, .glb models
```

## Rules
- Components are `.astro` by default. Interactivity ladder: CSS (`:hover`, `<details>`, `popover`, `:has()`) → a `<script>` in the component (bundled, runs once per page) → a framework island.
- Island directives: `client:visible` below the fold, `client:idle` for non-critical UI above it, `client:media` for viewport-specific UI, `client:load` only when needed immediately. Never hydrate a whole page.
- GSAP and three.js run in plain `<script>` modules. Load heavy code with dynamic `import()` when its section approaches the viewport (IntersectionObserver with a `rootMargin`).
- Images: `<Image />` or `<Picture />` from `astro:assets` with width and height; source files in `src/assets/`. The LCP image gets `loading="eager"` and `fetchpriority="high"`; everything else stays lazy. AVIF or WebP.
- Fonts: self-hosted variable fonts (Astro fonts config or `@fontsource-variable/*`), `font-display: swap`, preload only the hero font, at most two families.
- Valid HTML only: Astro 7's Rust compiler fails on unclosed tags and no longer repairs invalid nesting.
- Rendering: pages are prerendered by default. Dynamic routes opt out with `export const prerender = false` and need an adapter. Prefer route caching (`cache` and `routeRules` in the config) over full SSR for semi-dynamic pages.
- Page transitions: native cross-document View Transitions first (`@view-transition { navigation: auto; }`). Use `<ClientRouter />` from `astro:transitions` only for SPA-like persistence (audio, video, state) and re-init scripts on `astro:page-load`.
- Content in collections with schemas; text-heavy pages in MD or MDX.
- SEO in BaseLayout: title, description, canonical, Open Graph and Twitter tags; sitemap; `robots.txt`; JSON-LD where it applies (Product, Organization, Article).

## Budgets
- JS per page ≤ 100 KB gzip without 3D (Apple's product pages ship 127–228 KB with heavy motion). The 3D chunk loads on demand.
- LCP ≤ 2.0 s on a mid phone over 4G, CLS ≤ 0.05, INP ≤ 200 ms.

## Commands
`pnpm astro dev --background` · `pnpm build && pnpm preview` · all rails: `node <kit>/scripts/check-all.mjs` (`--full` adds knip and e2e) · single steps: `pnpm astro check` · `pnpm biome check --write` · `pnpm vitest run` · `pnpm playwright test`
