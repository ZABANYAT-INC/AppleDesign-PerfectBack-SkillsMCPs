# ship/checklist — release

Go through every section; record skipped items with a reason in `PROJECT.md → Decisions`.

## Hosting by profile
| Project | Default | Also fine |
| --- | --- | --- |
| Astro, fully static | Cloudflare (Workers static assets or Pages): upload `dist/` | Netlify, any CDN |
| Astro with server routes | `@astrojs/cloudflare` (Workers) | `@astrojs/node` standalone in Docker: `node ./dist/server/entry.mjs`, `HOST`/`PORT` |
| Next.js | Docker, `output: 'standalone'` behind a reverse proxy | `@opennextjs/cloudflare` (Workers, Node runtime): `opennextjs-cloudflare build && opennextjs-cloudflare deploy` |
Vercel Hobby is for non-commercial personal use only; client or commercial projects need Pro.

Next.js standalone image:
```dockerfile
FROM node:24-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
```

## Build and data
- Clean install with the lockfile, `pnpm build`, `node <kit>/scripts/check-all.mjs --full` green (types, lint, slop-lint, boundaries, unit, knip, e2e; `<kit>` = the agent-kit root from the route hint).
- Before tagging: `node <kit>/scripts/lighthouse.mjs --pages /,…` and `node <kit>/scripts/click-audit.mjs --serve preview --pages /,…` green on every template page; or delegate both to the `perf-a11y-auditor` subagent, and the diff to `code-reviewer`.
- Secrets live in the host's secret store; `.env*` is gitignored; `.env.example` lists every name. Production gets its own secrets, `BETTER_AUTH_URL` is the production origin.
- Migrations run as a deploy step before traffic (`drizzle-kit migrate`); backups on; the app's DB user has no DDL rights in production unless it runs migrations.

## Security headers
- `Content-Security-Policy` (no `unsafe-inline` for scripts), `Strict-Transport-Security: max-age=63072000; includeSubDomains` (add `preload` only once every subdomain serves HTTPS), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `frame-ancestors 'none'` as a header (a meta CSP can't set it).
- Astro: `security.csp: true` adds hashes for bundled scripts and styles in a `<meta>` tag (check in build/preview; not compatible with `<ClientRouter />` or Shiki). Other headers from the host (`public/_headers` on Cloudflare or Netlify) or the middleware.
- Next.js: a nonce CSP in `proxy.ts` makes pages dynamic. Static pages: CSP without nonces in `headers()` of `next.config.ts`, or experimental SRI.
- Cookies `Secure`, `HttpOnly`, `SameSite=Lax`; forms protected by origin checks (Astro `security.checkOrigin` is on by default) and rate limits.

## SEO and sharing
Unique title and description per page, canonical URL, Open Graph and Twitter tags with a 1200×630 image, `sitemap.xml` and `robots.txt` (preview deployments send `X-Robots-Tag: noindex`), JSON-LD where it applies, `<html lang>`, favicons and web manifest, 301 redirects from old URLs.

## Performance budgets in CI
`lighthouserc.json` (set the script budget from the profile: Astro 100000, Next marketing 120000, app 170000 bytes):
```json
{
  "ci": {
    "collect": { "staticDistDir": "./dist", "numberOfRuns": 3 },
    "assert": {
      "assertions": {
        "categories:performance": ["error", { "minScore": 0.9 }],
        "categories:accessibility": ["error", { "minScore": 0.95 }],
        "categories:seo": ["error", { "minScore": 0.95 }],
        "categories:best-practices": ["warn", { "minScore": 0.95 }],
        "largest-contentful-paint": ["error", { "maxNumericValue": 2500 }],
        "cumulative-layout-shift": ["error", { "maxNumericValue": 0.1 }],
        "total-blocking-time": ["warn", { "maxNumericValue": 200 }],
        "resource-summary:script:size": ["warn", { "maxNumericValue": 100000 }]
      }
    },
    "upload": { "target": "filesystem", "outputDir": ".logs/lhci" }
  }
}
```
Run `pnpm dlx @lhci/cli autorun`. Server builds replace `staticDistDir` with `"startServerCommand": "pnpm start"` and `"url": ["http://localhost:3000/"]`. Caching: hashed assets `public, max-age=31536000, immutable`; HTML revalidates.

## Errors, privacy, operations
- Custom 404 and 500 pages; error tracking (Sentry or the host's logs); an uptime check on the home page and the API.
- Privacy policy; cookie consent only if non-essential cookies are set; prefer cookieless analytics (Plausible, Umami, Cloudflare Web Analytics).
- Forms deliver in production: sending domain with SPF, DKIM and DMARC; honeypot plus rate limit, Turnstile if spam continues.

## Final pass
Real phones (iOS Safari, Android Chrome), slow network, reduced motion, keyboard only. `git tag vX.Y.Z`, set `stage: live` in `PROJECT.md`, list known issues in `## Now`.
