# architecture/astro — "showcase" profile: Astro 7

Landings, product pages, brand sites, portfolios, blogs, catalogs. Every component renders to HTML and CSS; JS ships only in islands and page scripts.

## Scaffold
```bash
pnpm create astro@latest <name> -- --template minimal --install --git
pnpm astro add tailwind            # Tailwind 4 via the Vite plugin, src/styles/global.css with @import "tailwindcss"
pnpm astro add sitemap
pnpm add -D @biomejs/biome @astrojs/check typescript vitest @playwright/test knip dependency-cruiser
pnpm add gsap                      # motion L2+
pnpm add three                     # 3D (L4) only
pnpm astro add react               # only for islands that need client state or shadcn/ui
pnpm astro add node                # server features on your own server (Docker); or: pnpm astro add cloudflare
```
`tsconfig.json` extends `astro/tsconfigs/strictest`.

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
`pnpm dev` · `pnpm build && pnpm preview` · `pnpm astro check` · `pnpm biome check --write` · `pnpm vitest run` · `pnpm playwright test`
