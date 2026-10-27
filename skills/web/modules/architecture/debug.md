# architecture/debug — fixing bugs

## Loop
1. **Reproduce.** Exact steps, URL, viewport, browser, account, data. Read the full error and stack trace. No repro → add logging, don't guess.
2. **Capture.** Write a failing test first: Vitest for logic, Playwright for UI flows. The test must fail for the reported reason.
3. **Locate.** Read the code path end to end. Check what changed: `git log -p -n 5 -- <file>`, `git diff`. For regressions use `git bisect run <test command>`.
4. **Fix the cause** with the smallest change. No silencing (`try {} catch {}`, `@ts-ignore`, `!important`, `eslint-disable`) unless the reason is written next to it.
5. **Verify.** The new test passes, check-all is green, the original steps work in the browser.
6. **Record.** If the cause was architectural, add a line to `PROJECT.md → Decisions`.

## Tools
- Browser: Chrome DevTools MCP (console, network, performance) or Playwright with `trace: 'on-first-retry'` and `npx playwright show-trace`.
- Server: structured logs with a request id; `node --inspect` for stepping.
- Keep logs out of the context: redirect to a file and `grep` the relevant lines.

## Frequent web causes
- **Hydration mismatch** (Next.js): dates, random values, locale formatting or `window` access during render; browser extensions changing the DOM. Render on the client after mount or pass the value from the server.
- **Island does nothing** (Astro): missing `client:*` directive, or a script that runs before its element exists.
- **Layout shift**: images and embeds without width and height, late fonts without `size-adjust`, banners inserted above content.
- **Wrong scroll animation positions**: layout changed after ScrollTrigger measured — call `ScrollTrigger.refresh()` after fonts and images load.
- **WebGL context lost or memory growth**: geometries, materials and textures not disposed when a scene unmounts.
- **Works locally, fails in production**: env var missing or not exposed to the right runtime, case-sensitive paths, a dependency only in devDependencies.
