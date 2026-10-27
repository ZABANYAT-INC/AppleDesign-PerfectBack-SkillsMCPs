# backend/next — server features in Next.js 16

Accounts, CRUD, payments and webhooks in the app profile. Data access goes through one server-only layer.

## Setup
```bash
pnpm add drizzle-orm pg better-auth @better-auth/drizzle-adapter server-only zod
pnpm add -D drizzle-kit @types/pg
pnpm dlx auth@latest secret        # value for BETTER_AUTH_SECRET
docker run -d --name pg -e POSTGRES_PASSWORD=dev -p 5432:5432 postgres:18   # local DB
```
Stable Drizzle only (`drizzle-orm` 0.45, `drizzle-kit` 0.31); v1 is still RC. Hosted Postgres: Neon or Supabase.

## Structure
```text
src/server/db/{index,schema,auth-schema}.ts    every file starts with import 'server-only'
src/server/auth.ts            betterAuth({ database: drizzleAdapter(db, { provider: 'pg' }), …, plugins: [ …, nextCookies() ] })
src/server/dal.ts             getSession / requireUser — the only door to private data
src/app/api/auth/[...all]/route.ts   export const { GET, POST } = toNextJsHandler(auth)
src/app/api/webhooks/*/route.ts      raw-body handlers
src/features/*/actions.ts     'use server' mutations
src/lib/auth-client.ts        createAuthClient() from 'better-auth/react'
proxy.ts                      getSessionCookie(request) → redirect to /sign-in (optimistic only)
```

## Rules
- DAL: pages, layouts and actions read private data only through `server/dal.ts`. `getSession` is wrapped in React `cache()` (one lookup per request). Return DTOs with the fields the UI needs, never raw rows.
- Server Actions are public POST endpoints. Every action: `requireUser()` → check ownership or role → `Schema.safeParse(Object.fromEntries(formData))` → write. Return `{ errors, values }` for `useActionState`; call `redirect()` after success, outside try/catch.
- After a write: `updateTag(tag)` for read-your-writes, `revalidateTag(tag, 'max')` for background refresh, `refresh()` when only the client router must update. `'use cache'` functions can't read cookies or headers: read them outside and pass ids as arguments; tag per entity (`project:${id}`) and per list (`projects:${userId}`).
- Route Handlers only for auth, webhooks, OAuth callbacks, uploads and a public API. Webhooks: `await request.text()`, verify the signature, store the event id for idempotency, respond fast; defer slow work with `after()` from `next/server`.
- `proxy.ts` runs on Node.js and only checks that the session cookie exists (`getSessionCookie` from `better-auth/cookies`). The matcher skips `_next/static`, `_next/image`, assets and `api/auth`. Real checks stay in the DAL.
- Forms: the page (Server Component) renders a small `'use client'` form: `const [state, formAction, pending] = useActionState(action, initial)`, `<form action={formAction}>` works before hydration; `useOptimistic` for lists.
- Env: `shared/config/env.ts` parses `process.env` with Zod and is imported by server code only; browser values only via `NEXT_PUBLIC_*`.
- Rate limits: Better Auth covers auth endpoints in production (memory store; `rateLimit.storage: 'database'` on serverless or multiple instances). Public actions (contact, invite) get their own per-IP limit in the DB or KV.
- Several instances or rolling deploys: set `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` and `deploymentId`. No `export const runtime = 'edge'`.
- Schema changes: `pnpm dlx auth@latest generate --output src/server/db/auth-schema.ts` after adding auth plugins; `drizzle-kit generate` → read the SQL → `drizzle-kit migrate`; `push` only on a throwaway DB.

## Snippets
```ts
// src/server/dal.ts
import 'server-only';
import { cache } from 'react';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { auth } from './auth';

export const getSession = cache(async () => auth.api.getSession({ headers: await headers() }));
export async function requireUser() {
  const session = await getSession();
  if (!session) redirect('/sign-in');
  return session.user;
}
```
```ts
// src/features/projects/actions.ts
'use server';
import { z } from 'zod';
import { updateTag } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireUser } from '@/server/dal';
import { createProject } from '@/entities/project/server';

const Input = z.object({ title: z.string().trim().min(1).max(120) });
export type State = { errors?: Record<string, string[]>; values?: { title?: string } };

export async function create(_: State, formData: FormData): Promise<State> {
  const user = await requireUser();
  const parsed = Input.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: z.flattenError(parsed.error).fieldErrors, values: { title: String(formData.get('title') ?? '') } };
  const id = await createProject(user.id, parsed.data);
  updateTag(`projects:${user.id}`);
  redirect(`/projects/${id}`);
}
```

## Done
types-tests and e2e green: sign up → sign in → create → edit → sign out; another user's ids return 404; signed-out calls to every action are rejected; forms work before hydration; migrations committed.
