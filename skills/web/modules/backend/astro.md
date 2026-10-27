# backend/astro — server features in Astro 7

Forms, accounts, carts, small CRUD and webhooks inside the showcase profile. If most screens sit behind a login, switch the project to the `app` profile and record it in Decisions.

## Setup
```bash
pnpm astro add node                # own server or Docker (mode: 'standalone'); or: pnpm astro add cloudflare
pnpm add drizzle-orm pg better-auth @better-auth/drizzle-adapter
pnpm add -D drizzle-kit @types/pg
pnpm dlx auth@latest secret        # value for BETTER_AUTH_SECRET
docker run -d --name pg -e POSTGRES_PASSWORD=dev -p 5432:5432 postgres:18   # local DB
```
Stable Drizzle only (`drizzle-orm` 0.45, `drizzle-kit` 0.31); v1 is still RC. Hosted Postgres: Neon or Supabase; on Workers use the Neon serverless driver or Hyperdrive.

## Structure
```text
src/server/db/index.ts         drizzle(DATABASE_URL) — imported by server code only
src/server/db/schema.ts        app tables; auth-schema.ts is generated
src/server/auth.ts             betterAuth({ database: drizzleAdapter(db, { provider: 'pg' }), emailAndPassword, socialProviders })
src/lib/auth-client.ts         createAuthClient() from 'better-auth/client' ('better-auth/react' inside React islands)
src/middleware.ts              session → Astro.locals.user / session (types in env.d.ts → App.Locals)
src/actions/index.ts           export const server = { … }
src/pages/api/auth/[...all].ts export const ALL: APIRoute = (ctx) => auth.handler(ctx.request)
src/pages/api/webhooks/*.ts    raw-body endpoints
drizzle.config.ts              dialect 'postgresql', schema './src/server/db/*.ts', out './drizzle'
```

## Rules
- Env through `astro:env`: `DATABASE_URL`, `BETTER_AUTH_SECRET` as `envField.string({ context: 'server', access: 'secret' })`, plus `BETTER_AUTH_URL`; import from `astro:env/server`. Cloudflare: `wrangler secret put`, local `.dev.vars`, bindings via `import { env } from 'cloudflare:workers'` (`Astro.locals.runtime` is gone).
- Pages that read the session or the DB set `export const prerender = false`; everything else stays prerendered. Middleware returns early when `context.isPrerendered`.
- Mutations are Actions: `defineAction({ accept: 'form', input: z.object(…), handler })` with `z` from `astro/zod` (Zod 4). Actions are public endpoints: check `ctx.locals.user` and ownership in every handler, throw `ActionError({ code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' })`.
- Forms work without JS: `<form method="POST" action={actions.x}>`, then `Astro.getActionResult(actions.x)`; field errors via `isInputError(error)` → `error.fields`; on success `Astro.redirect()`. Enhance in a `<script>`: `const { data, error } = await actions.x(formData)`.
- Endpoints (`export const POST: APIRoute`) only for auth, webhooks and third-party callbacks. Webhooks: read `await request.text()`, verify the signature before parsing, store the event id for idempotency, answer 2xx fast.
- Guest state (cart, wizard step): Astro Sessions — `Astro.session?.get('cart')`, `ctx.session?.set(…)`. Node and Cloudflare adapters configure the driver (Cloudflare: KV binding `SESSION`).
- Better Auth rate limiting is on in production, in memory by default: use `rateLimit.storage: 'database'` on serverless or multiple instances, and forward the client IP to the auth route (`x-forwarded-for` from `ctx.clientAddress`, as in the Better Auth Astro guide). Set `trustedOrigins` when the site and the API differ. Public actions (newsletter, contact) get a honeypot field and a per-IP limit.
- Queries live in `entities/*/queries.ts` (server only); components never hold SQL. Multi-step writes in `db.transaction()`. Return only the fields the page needs.
- Schema changes: after adding auth plugins `pnpm dlx auth@latest generate --output src/server/db/auth-schema.ts`; then `drizzle-kit generate` → read the SQL → `drizzle-kit migrate`. `drizzle-kit push` only on a throwaway local DB. Migrations are committed.
- Email (verification, reset, forms): one provider behind `shared/api/email.ts` (Resend or SMTP); sending domain with SPF, DKIM and DMARC.

## Snippet
```ts
// src/actions/index.ts
import { defineAction, ActionError } from 'astro:actions';
import { z } from 'astro/zod';
import { updateProfile } from '@/entities/user';

export const server = {
  saveProfile: defineAction({
    accept: 'form',
    input: z.object({ name: z.string().trim().min(2).max(80), company: z.string().trim().max(120).optional() }),
    handler: async (input, ctx) => {
      if (!ctx.locals.user) throw new ActionError({ code: 'UNAUTHORIZED' });
      return updateProfile(ctx.locals.user.id, input);
    },
  }),
};
```

## Done
types-tests and e2e green: sign up → sign in → protected page → sign out; a signed-out request to every action and page is rejected; forms work with JS disabled; migrations committed.
