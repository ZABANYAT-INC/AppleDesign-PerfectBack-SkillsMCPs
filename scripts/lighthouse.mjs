#!/usr/bin/env node
// lighthouse — Lighthouse по бюджетам кита: mobile, медиана из 3 прогонов, оценки категорий, Web Vitals, вес JS
// и что чинить первым. Без адреса сам собирает проект и поднимает production-сервер (build + preview/start).
//
//   node lighthouse.mjs [url…] [--project <папка>] [--pages /,/pricing] [--runs 3] [--desktop] [--json]
// Lighthouse — закреплённая версия через npx; Chrome — CHROME_PATH, системный Chrome (macOS) или Chromium из Playwright.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectPM, excerpt, findPackageRoot, importFrom, isMain, logDir, parseArgs, pmRun, projectProfile, readPackage, rel, run, slug, startServer } from './lib/common.mjs';

export const LIGHTHOUSE = 'lighthouse@13.6.0';
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const USAGE = `lighthouse — оценки, Web Vitals и вес JS против бюджетов профиля.

  node lighthouse.mjs [url…] [параметры]

  --project <папка>   проект (по умолчанию текущая папка): профиль и бюджеты из PROJECT.md
  --pages /,/pricing  страницы относительно адреса (по умолчанию /)
  --runs 3            прогонов на страницу, берётся медиана по Performance
  --desktop           десктопный пресет вместо мобильного
  --serve dev         поднять dev-сервер вместо production (цифры не показательны)
  --budget-js 100     свой бюджет JS, КБ (сжатый трафик на страницу)
  --json              отчёт в JSON (всегда пишется в .logs/lighthouse/report.json)
Код выхода: 0 — в бюджетах, 1 — бюджет нарушен, 2 — не удалось запустить.`;

// Бюджеты: architecture/astro и architecture/next, ship/checklist.
export function budgetsFor(root, { desktop = false, budgetJs } = {}) {
  const profile = root ? projectProfile(root) : null;
  const front = root && fs.existsSync(path.join(root, 'PROJECT.md')) ? fs.readFileSync(path.join(root, 'PROJECT.md'), 'utf8') : '';
  const has3d = /^3d:\s*(yes|true|on)\b/im.test(front);
  const showcase = profile !== 'next';
  return {
    profile: showcase ? 'showcase' : 'app',
    scores: { performance: 0.9, accessibility: 0.95, 'best-practices': 0.95, seo: 0.95 },
    lcp: showcase && !desktop ? 2000 : 2500,
    cls: showcase ? 0.05 : 0.1,
    tbt: 200,
    jsKb: budgetJs ?? (showcase ? (has3d ? 350 : 100) : 170),
    note: showcase ? (has3d ? 'showcase with 3D: JS budget includes the on-demand 3D chunk' : 'showcase') : 'app (marketing pages aim for 120 KB)',
  };
}

function underRosetta() {
  if (process.platform !== 'darwin' || process.arch !== 'x64') return false;
  return run('sysctl', ['-n', 'sysctl.proc_translated'], { timeout: 3000 }).stdout.trim() === '1';
}

async function chromePath(root) {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  if (process.platform === 'darwin' && fs.existsSync(MAC_CHROME)) return MAC_CHROME;
  const found = root ? await importFrom(root, ['@playwright/test', 'playwright', 'playwright-core']) : null;
  const chromium = found?.mod?.chromium ?? found?.mod?.default?.chromium;
  try {
    const exe = chromium?.executablePath();
    if (exe && fs.existsSync(exe)) return exe;
  } catch {
    // нет Chromium у Playwright
  }
  return null;
}

// Один прогон: JSON и HTML в .logs/lighthouse/<страница>-<форм-фактор>-<n>.report.*
function runOnce(url, base, { desktop, chrome }) {
  const flags = ['--headless=new', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])].join(' ');
  const args = ['--yes', LIGHTHOUSE, url, '--output=json', '--output=html', `--output-path=${base}`, `--only-categories=${CATEGORIES.join(',')}`, '--quiet', `--chrome-flags=${flags}`, '--max-wait-for-load=45000'];
  if (desktop) args.push('--preset=desktop');
  const result = run('npx', args, { timeout: 240000, env: chrome ? { CHROME_PATH: chrome } : {} });
  const file = `${base}.report.json`;
  if (result.code !== 0 || !fs.existsSync(file)) return { error: excerpt(`${result.stdout}\n${result.stderr}`, 15) || `exit ${result.code}` };
  const lhr = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (lhr.runtimeError?.code) return { error: `${lhr.runtimeError.code}: ${lhr.runtimeError.message}` };
  return { lhr, file, html: `${base}.report.html` };
}

export function summarizeLhr(lhr) {
  const audit = (id) => lhr.audits[id] ?? {};
  const scores = Object.fromEntries(CATEGORIES.map((id) => [id, lhr.categories[id]?.score ?? null]));
  const requests = audit('network-requests').details?.items ?? [];
  const jsBytes = requests.filter((item) => item.resourceType === 'Script').reduce((sum, item) => sum + (item.transferSize ?? 0), 0);
  const totalBytes = audit('total-byte-weight').numericValue ?? requests.reduce((sum, item) => sum + (item.transferSize ?? 0), 0);
  const fixes = [];
  for (const id of CATEGORIES) {
    const category = lhr.categories[id];
    for (const ref of category?.auditRefs ?? []) {
      const a = lhr.audits[ref.id];
      if (!a || a.score === null || a.score >= 0.9 || !['binary', 'numeric', 'metricSavings'].includes(a.scoreDisplayMode) || ref.group === 'metrics') continue;
      const savings = a.metricSavings ?? {};
      const impact = (savings.LCP ?? 0) + (savings.FCP ?? 0) / 2 + (savings.TBT ?? 0) * 2 + (savings.CLS ?? 0) * 5000;
      // Подсказки производительности без заметного выигрыша не показываем.
      if (id === 'performance' && ref.weight === 0 && impact < 300) continue;
      fixes.push({ category: id, id: ref.id, title: a.title, value: a.displayValue ?? '', weight: ref.weight, impact });
    }
  }
  fixes.sort((x, y) => y.weight - x.weight || y.impact - x.impact);
  return {
    url: lhr.finalDisplayedUrl ?? lhr.requestedUrl,
    formFactor: lhr.configSettings?.formFactor,
    scores,
    lcp: audit('largest-contentful-paint').numericValue ?? null,
    cls: audit('cumulative-layout-shift').numericValue ?? null,
    tbt: audit('total-blocking-time').numericValue ?? null,
    fcp: audit('first-contentful-paint').numericValue ?? null,
    si: audit('speed-index').numericValue ?? null,
    jsBytes,
    totalBytes,
    requests: requests.length,
    fixes,
    warnings: lhr.runWarnings ?? [],
  };
}

export function evaluate(summary, budgets) {
  const checks = [];
  for (const id of CATEGORIES) {
    const score = summary.scores[id];
    checks.push({ id, ok: score !== null && score >= budgets.scores[id], text: `${id} ${score === null ? '—' : Math.round(score * 100)}` });
  }
  checks.push({ id: 'LCP', ok: summary.lcp !== null && summary.lcp <= budgets.lcp, text: `LCP ${(summary.lcp / 1000).toFixed(1)} s ≤ ${(budgets.lcp / 1000).toFixed(1)} s` });
  checks.push({ id: 'CLS', ok: summary.cls !== null && summary.cls <= budgets.cls, text: `CLS ${summary.cls?.toFixed(3)} ≤ ${budgets.cls}` });
  checks.push({ id: 'TBT', ok: summary.tbt !== null && summary.tbt <= budgets.tbt, text: `TBT ${Math.round(summary.tbt)} ms ≤ ${budgets.tbt} ms` });
  checks.push({ id: 'JS', ok: summary.jsBytes <= budgets.jsKb * 1024, text: `JS ${Math.round(summary.jsBytes / 1024)} KB ≤ ${budgets.jsKb} KB` });
  return checks;
}

export function formatPage(page, budgets) {
  const s = page.summary;
  const checks = evaluate(s, budgets);
  const mark = (check) => (check.ok ? '✓' : '✗');
  const lines = [`lighthouse · ${page.url} · ${s.formFactor} · median of ${page.runs} · ${budgets.profile} budgets`];
  lines.push(checks.slice(0, 4).map((check) => `${mark(check)} ${check.text}`).join(' · '));
  lines.push(checks.slice(4).map((check) => `${mark(check)} ${check.text}`).join(' · ') + ` · FCP ${(s.fcp / 1000).toFixed(1)} s · page ${Math.round(s.totalBytes / 1024)} KB · ${s.requests} requests`);
  if (s.fixes.length) {
    lines.push('fix first:');
    for (const fix of s.fixes.slice(0, 6)) lines.push(`  ${fix.weight > 0 ? '✗' : '!'} [${fix.category}] ${fix.id} — ${fix.title}${fix.value ? ` (${fix.value})` : ''}`);
    if (s.fixes.length > 6) lines.push(`  … +${s.fixes.length - 6} (see ${page.html})`);
  }
  for (const warning of s.warnings.slice(0, 2)) lines.push(`! ${String(warning).slice(0, 160)}`);
  lines.push(`report: ${page.html}`);
  return { text: lines.join('\n'), ok: checks.every((check) => check.ok) };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2), { project: 'string', pages: 'list', runs: 'number', desktop: 'bool', serve: 'string', 'budget-js': 'number', json: 'bool' }, USAGE);
  if (opts.help) return console.log(USAGE);
  const root = findPackageRoot(opts.project ?? process.cwd());
  if (opts.serve && !['dev', 'preview'].includes(opts.serve)) {
    console.error('✗ --serve: dev или preview');
    process.exit(2);
  }
  const runs = Math.max(1, Math.min(9, opts.runs ?? 3));
  const budgets = budgetsFor(root, { desktop: opts.desktop, budgetJs: opts['budget-js'] });
  const notes = [];
  if (underRosetta()) notes.push('! Node работает под Rosetta (x86_64 на Apple Silicon): Lighthouse медленнее и строже по TBT. Поставьте arm64-сборку Node (nvm/fnm или nodejs.org) для честных цифр.');
  let server = null;
  try {
    let bases = opts._;
    if (!bases.length) {
      if (!root) throw Object.assign(new Error('нет package.json: передайте адрес или запустите в папке проекта'), { code: 2 });
      const scripts = readPackage(root).scripts ?? {};
      let script = 'dev';
      if (opts.serve !== 'dev') {
        const [cmd, args] = pmRun(detectPM(root), 'build');
        const build = run(cmd, args, { cwd: root, timeout: 600000 });
        if (build.code !== 0) throw Object.assign(new Error(`build упал:\n${excerpt(build.stdout + build.stderr, 15)}`), { code: 1 });
        script = scripts.preview ? 'preview' : 'start';
      } else notes.push('! dev-сервер: цифры производительности не показательны, для бюджета нужен production (без --serve dev).');
      server = await startServer(root, script, { logFile: path.join(logDir(root, 'lighthouse'), `server-${script}.log`) });
      bases = [server.url];
    }
    const chrome = await chromePath(root);
    const outDir = logDir(root ?? process.cwd(), 'lighthouse');
    const urls = bases.flatMap((base) => (opts.pages.length ? opts.pages.map((p) => new URL(p, base).href) : [new URL(base).href]));
    const pages = [];
    for (const url of urls) {
      const results = [];
      for (let i = 1; i <= runs; i += 1) {
        const base = path.join(outDir, `${slug(url)}-${opts.desktop ? 'desktop' : 'mobile'}-${i}`);
        const result = runOnce(url, base, { desktop: opts.desktop, chrome });
        if (result.error) throw Object.assign(new Error(`Lighthouse не отработал на ${url}:\n${result.error}${chrome ? '' : '\nНет Chrome: поставьте Google Chrome или pnpm exec playwright install chromium, либо задайте CHROME_PATH.'}`), { code: 2 });
        results.push({ ...result, summary: summarizeLhr(result.lhr) });
      }
      results.sort((a, b) => (a.summary.scores.performance ?? 0) - (b.summary.scores.performance ?? 0));
      const median = results[Math.floor(results.length / 2)];
      pages.push({ url, runs, summary: median.summary, html: rel(root ?? process.cwd(), median.html), all: results.map((r) => ({ performance: r.summary.scores.performance, lcp: r.summary.lcp, tbt: r.summary.tbt, cls: r.summary.cls })) });
    }
    const formatted = pages.map((page) => ({ page, ...formatPage(page, budgets) }));
    const ok = formatted.every((item) => item.ok);
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ date: new Date().toISOString(), budgets, pages }, null, 2));
    if (opts.json) console.log(JSON.stringify({ ok, budgets, pages, notes }, null, 2));
    else console.log([...notes, ...formatted.map((item) => item.text), ok ? 'lighthouse: ✓ within budgets' : 'lighthouse: ✗ budgets missed'].join('\n'));
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    console.error([...notes, `✗ ${error.message}`].join('\n'));
    process.exitCode = error.code ?? 1;
  } finally {
    await server?.stop();
  }
}

if (isMain(import.meta.url)) main();
