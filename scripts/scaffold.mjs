#!/usr/bin/env node
// scaffold — новый проект по рецепту профиля (architecture/astro или architecture/next) с рельсами и тестами.
//   node scaffold.mjs astro|next [папка] [--title "…"] [--description "…"] [--lang ru] [--site https://…]
// Работает и в папке, где уже лежат PROJECT.md, DESIGN.md, .claude/ и .mcp.json: генератор запускается во временной
// подпапке, файлы переносятся без перезаписи ваших. В конце — check-all.

import fs from 'node:fs';
import path from 'node:path';
import { checkAll, formatReport } from './check-all.mjs';
import { KIT_ROOT, binPath, commandExists, excerpt, isMain, logDir, parseArgs, readJson, run, toolchainProblems } from './lib/common.mjs';

const USAGE = `scaffold — новый проект с рельсами (Biome, TypeScript, dependency-cruiser, knip, Vitest, Playwright + axe).

  node scaffold.mjs astro|next [папка] [параметры]

  astro  профиль «Витрина»: Astro 7, Tailwind 4, sitemap
  next   профиль «Приложение»: Next.js 16, React 19, Tailwind 4, shadcn/ui (src/shared/ui)
  --title "…"          заголовок главной и <title> (по умолчанию — имя папки)
  --description "…"    meta description
  --lang ru            язык <html lang> (по умолчанию en)
  --site https://…     боевой адрес (Astro: canonical, sitemap, robots.txt)
  --no-browsers        не ставить Chromium для Playwright
  --no-git             не создавать git-репозиторий и первый коммит
  --dry-run            показать шаги, ничего не делать
Код выхода: 0 — готово и зелёное, 1 — ошибка, 2 — проект создан, но проверки не все запустились из-за окружения (версия Node).`;

// Генераторы закреплены: их поведение и флаги проверены. Зависимости проекта pnpm берёт свежие совместимые.
export const GENERATORS = { astro: 'create-astro@5.3.1', next: 'create-next-app@16.4.3', shadcn: 'shadcn@4.23.0' };
const TEMPLATES = path.join(KIT_ROOT, 'scripts', 'templates');
const RAILS_DEV = ['@biomejs/biome', 'vitest', '@playwright/test', '@axe-core/playwright', 'knip', 'dependency-cruiser'];
const NEXT_STARTER_ASSETS = ['file.svg', 'globe.svg', 'next.svg', 'vercel.svg', 'window.svg'];
const GITIGNORE = ['.logs/', 'test-results/', 'playwright-report/', '.env*', '!.env.example', '.claude/settings.local.json'];
const TMP = '.agent-kit-scaffold';

const PROFILES = {
  astro: {
    port: 4321,
    // e2e на своём порту: dev-сервер агента (Astro под агентом держит его в фоне на 4321) не мешает свежей сборке.
    e2ePort: 4329,
    // --ignore-lock: Astro 7 под агентом иначе уводит preview в фон, и Playwright видит «exited early».
    serve: 'pnpm build && pnpm preview --port ${port} --ignore-lock',
    scripts: {
      dev: 'astro dev',
      build: 'astro build',
      preview: 'astro preview',
      astro: 'astro',
      typecheck: 'astro check',
      lint: 'biome check .',
      format: 'biome check --write .',
      check: 'pnpm typecheck && pnpm lint',
      test: 'vitest run --passWithNoTests',
      'test:e2e': 'playwright test',
      boundaries: 'depcruise src',
      knip: 'knip',
    },
  },
  next: {
    port: 3000,
    e2ePort: 3029,
    serve: 'pnpm build && pnpm start --port ${port}',
    scripts: {
      dev: 'next dev',
      build: 'next build',
      start: 'next start',
      typecheck: 'next typegen && tsc --noEmit',
      lint: 'biome check .',
      format: 'biome check --write .',
      check: 'pnpm typecheck && pnpm lint',
      test: 'vitest run --passWithNoTests',
      'test:e2e': 'playwright test',
      boundaries: 'depcruise src',
      knip: 'knip',
    },
  },
};

const clean = (text) => String(text ?? '').replace(/["{}<>`\\]/g, '').replace(/\s+/g, ' ').trim();

function humanize(dir) {
  const base = path.basename(dir).replace(/[-_]+/g, ' ').trim();
  return base ? base[0].toUpperCase() + base.slice(1) : 'Site';
}

const packageName = (dir) =>
  path
    .basename(dir)
    .toLowerCase()
    .replace(/[^a-z0-9-~._]+/g, '-')
    .replace(/^[-._]+|-+$/g, '') || 'site';

// Шаблоны: подставляем {{name}}; файлы, которые были в папке до нас, не трогаем.
function copyTemplates(profile, target, vars, preexisting, report) {
  for (const group of ['common', profile]) {
    const base = path.join(TEMPLATES, group);
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        const relPath = path.relative(base, full);
        const dest = path.join(target, relPath);
        const top = relPath.split(path.sep)[0];
        if (preexisting.has(top) && !fs.statSync(path.join(target, top)).isDirectory()) {
          report.kept.push(relPath);
          continue;
        }
        if (preexisting.has(top) && fs.existsSync(dest)) {
          report.kept.push(relPath);
          continue;
        }
        const text = fs.readFileSync(full, 'utf8').replace(/\{\{(\w+)\}\}/g, (match, key) => (key in vars ? String(vars[key]) : match));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, text);
      }
    };
    walk(base);
  }
}

function mergeGitignore(target) {
  const file = path.join(target, '.gitignore');
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = new Set(current.split(/\r?\n/).map((line) => line.trim()));
  const missing = GITIGNORE.filter((line) => !lines.has(line));
  if (missing.length) fs.writeFileSync(file, `${current.replace(/\s*$/, '\n')}\n# agent-kit\n${missing.join('\n')}\n`);
}

function editPackage(target, profile) {
  const file = path.join(target, 'package.json');
  const pkg = readJson(file, {});
  pkg.name = packageName(target);
  pkg.private = true;
  pkg.scripts = { ...PROFILES[profile].scripts };
  fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
}

function editNext(target, vars) {
  const layout = path.join(target, 'src', 'app', 'layout.tsx');
  if (fs.existsSync(layout)) {
    let text = fs.readFileSync(layout, 'utf8');
    text = text
      .replace(/title:\s*["'][^"']*["']/, `title: ${JSON.stringify(vars.title)}`)
      .replace(/description:\s*["'][^"']*["']/, `description: ${JSON.stringify(vars.description)}`)
      .replace(/lang="[^"]*"/, `lang="${vars.lang}"`);
    fs.writeFileSync(layout, text);
  }
  const tsconfig = path.join(target, 'tsconfig.json');
  const config = readJson(tsconfig);
  if (config?.compilerOptions) {
    config.compilerOptions.noUncheckedIndexedAccess = true;
    config.exclude = [...new Set([...(config.exclude ?? []), '.logs'])];
    fs.writeFileSync(tsconfig, `${JSON.stringify(config, null, 2)}\n`);
  }
  for (const asset of NEXT_STARTER_ASSETS) fs.rmSync(path.join(target, 'public', asset), { force: true });
  moveShadcn(target);
  const css = path.join(target, 'src', 'app', 'globals.css');
  if (fs.existsSync(css)) fs.writeFileSync(css, fs.readFileSync(css, 'utf8').replace(/\n\s*font-family:\s*Arial, Helvetica, sans-serif;/, ''));
}

// shadcn кладёт компоненты в src/components/ui и src/lib; по architecture/core дизайн-система живёт в src/shared/ui.
// Переносим файлы, правим импорты и алиасы components.json — следующие `shadcn add` пишут уже в shared/.
const SHADCN_MOVES = [
  ['components/ui', 'shared/ui'],
  ['lib', 'shared/lib'],
  ['hooks', 'shared/hooks'],
];

function moveShadcn(target) {
  const configFile = path.join(target, 'components.json');
  const config = readJson(configFile);
  if (!config?.aliases) return;
  const src = path.join(target, 'src');
  for (const [from, to] of SHADCN_MOVES) {
    const fromDir = path.join(src, from);
    if (!fs.existsSync(fromDir)) continue;
    const toDir = path.join(src, to);
    fs.mkdirSync(toDir, { recursive: true });
    for (const entry of fs.readdirSync(fromDir)) {
      if (!fs.existsSync(path.join(toDir, entry))) fs.renameSync(path.join(fromDir, entry), path.join(toDir, entry));
    }
    if (!fs.readdirSync(fromDir).length) fs.rmSync(fromDir, { recursive: true });
  }
  const components = path.join(src, 'components');
  if (fs.existsSync(components) && !fs.readdirSync(components).length) fs.rmSync(components, { recursive: true });
  const rewrite = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) rewrite(full);
      else if (/\.(tsx?|jsx?|mdx?)$/.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf8');
        const next = text.replace(/(['"])@\/(components\/ui|lib|hooks)(\/|\1)/g, (match, quote, dirName, tail) => `${quote}@/${SHADCN_MOVES.find(([from]) => from === dirName)[1]}${tail}`);
        if (next !== text) fs.writeFileSync(full, next);
      }
    }
  };
  if (fs.existsSync(src)) rewrite(src);
  config.aliases = { ...config.aliases, components: '@/shared/ui', ui: '@/shared/ui', utils: '@/shared/lib/utils', lib: '@/shared/lib', hooks: '@/shared/hooks' };
  fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
}

function ensureProjectMd(target, profile, vars, report) {
  const file = path.join(target, 'PROJECT.md');
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    if (/^stage:\s*(brief|direction)\b/m.test(text)) fs.writeFileSync(file, text.replace(/^stage:\s*(brief|direction)\b/m, 'stage: skeleton'));
    return;
  }
  const template = fs.readFileSync(path.join(KIT_ROOT, 'skills', 'web', 'templates', 'PROJECT.md'), 'utf8');
  const text = template
    .replace(/^profile:\s*\w+/m, `profile: ${profile === 'next' ? 'app' : 'showcase'}`)
    .replace(/^stage:\s*\w+/m, 'stage: skeleton')
    .replace(/^# Project name\s*$/m, `# ${vars.title}`);
  fs.writeFileSync(file, text);
  report.created.push('PROJECT.md');
}

// Переносит сгенерированное из временной папки, не перезаписывая существующее (кроме .gitignore — тот сливаем).
function moveGenerated(from, target, report) {
  for (const entry of fs.readdirSync(from)) {
    const src = path.join(from, entry);
    const dest = path.join(target, entry);
    if (entry === '.gitignore' && fs.existsSync(dest)) {
      const theirs = fs.readFileSync(src, 'utf8');
      const ours = fs.readFileSync(dest, 'utf8');
      const have = new Set(ours.split(/\r?\n/).map((line) => line.trim()));
      const add = theirs.split(/\r?\n/).filter((line) => line.trim() && !have.has(line.trim()));
      if (add.length) fs.writeFileSync(dest, `${ours.replace(/\s*$/, '\n')}${add.join('\n')}\n`);
      continue;
    }
    if (fs.existsSync(dest)) {
      report.kept.push(entry);
      continue;
    }
    fs.renameSync(src, dest);
  }
}

export function plan(profile, opts) {
  const pnpm = ['pnpm'];
  const dlx = (pkg, args) => ['pnpm', ['dlx', pkg, ...args]];
  const steps = [];
  if (profile === 'astro') {
    steps.push({ id: 'generate', cmd: ['npx', ['--yes', GENERATORS.astro, 'app', '--template', 'minimal', '--no-install', '--no-git', '--yes', '--skip-houston']] });
    steps.push({ id: 'move' }, { id: 'files' });
    steps.push({ id: 'deps', cmd: [...pnpm, ['add', 'tailwindcss', '@tailwindcss/vite', '@astrojs/sitemap']] });
    steps.push({ id: 'dev-deps', cmd: [...pnpm, ['add', '-D', ...RAILS_DEV, '@astrojs/check', 'typescript@^6']] });
  } else {
    steps.push({
      id: 'generate',
      cmd: ['npx', ['--yes', GENERATORS.next, 'app', '--ts', '--tailwind', '--app', '--src-dir', '--import-alias', '@/*', '--use-pnpm', '--biome', '--react-compiler', '--cache-components', '--skip-install', '--disable-git', '--yes']],
    });
    steps.push({ id: 'move' });
    steps.push({ id: 'install', cmd: [...pnpm, ['install']] });
    steps.push({ id: 'shadcn', cmd: dlx(GENERATORS.shadcn, ['init', '--yes', '--defaults', '--pointer']) });
    steps.push({ id: 'shadcn-mcp', cmd: dlx(GENERATORS.shadcn, ['mcp', 'init', '--client', 'claude']) });
    steps.push({ id: 'files' });
    // Biome уже поставил create-next-app (--biome) вместе со своим biome.json.
    steps.push({ id: 'dev-deps', cmd: [...pnpm, ['add', '-D', ...RAILS_DEV.filter((name) => name !== '@biomejs/biome')]] });
  }
  if (opts.browsers) steps.push({ id: 'browsers', cmd: [...pnpm, ['exec', 'playwright', 'install', 'chromium']] });
  steps.push({ id: 'format' }, { id: 'verify' });
  if (opts.git) steps.push({ id: 'git' });
  return steps;
}

export async function scaffold(profile, target, opts) {
  const report = { kept: [], created: [], steps: [] };
  const preexisting = new Set(fs.existsSync(target) ? fs.readdirSync(target) : []);
  const vars = {
    name: packageName(target),
    title: clean(opts.title) || humanize(target),
    description: clean(opts.description) || clean(opts.title) || humanize(target),
    lang: clean(opts.lang) || 'en',
    site: clean(opts.site) || `http://localhost:${PROFILES[profile].port}`,
    port: PROFILES[profile].port,
    e2ePort: PROFILES[profile].e2ePort,
    serve: PROFILES[profile].serve,
  };
  const steps = plan(profile, opts);
  if (opts.dryRun) {
    for (const step of steps) console.log(`→ ${step.id}${step.cmd ? `: ${step.cmd[0]} ${step.cmd[1].join(' ')}` : ''}`);
    return { ok: true, report };
  }
  fs.mkdirSync(target, { recursive: true });
  const logs = logDir(target, 'scaffold');
  const tmp = path.join(target, TMP);
  const say = (line) => console.log(line);
  for (const step of steps) {
    const started = Date.now();
    let ok = true;
    let warn = false;
    let detail = '';
    try {
      if (step.id === 'generate') {
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(tmp, { recursive: true });
        const result = run(step.cmd[0], step.cmd[1], { cwd: tmp, timeout: 600000, env: { CI: '1' } });
        fs.writeFileSync(path.join(logs, 'generate.log'), `${result.stdout}\n${result.stderr}`);
        ok = result.code === 0 && fs.existsSync(path.join(tmp, 'app', 'package.json'));
        detail = ok ? '' : excerpt(`${result.stdout}\n${result.stderr}`, 20);
      } else if (step.id === 'move') {
        moveGenerated(path.join(tmp, 'app'), target, report);
        fs.rmSync(tmp, { recursive: true, force: true });
      } else if (step.id === 'files') {
        copyTemplates(profile, target, vars, preexisting, report);
        editPackage(target, profile);
        if (profile === 'next') editNext(target, vars);
        mergeGitignore(target);
        ensureProjectMd(target, profile, vars, report);
      } else if (step.id === 'format') {
        const biome = binPath(target, 'biome');
        if (biome) run(biome, ['check', '--write', '.'], { cwd: target, timeout: 120000 });
      } else if (step.id === 'git') {
        const inside = run('git', ['rev-parse', '--is-inside-work-tree'], { cwd: target, timeout: 10000 });
        if (inside.code !== 0) run('git', ['init', '-b', 'main'], { cwd: target, timeout: 10000 });
        run('git', ['add', '-A'], { cwd: target, timeout: 60000 });
        const commit = run('git', ['commit', '-m', `chore: scaffold ${profile} project (agent-kit)`], { cwd: target, timeout: 60000 });
        detail = commit.code === 0 ? 'первый коммит сделан' : 'коммит не сделан (настройте git user.name и user.email) — файлы добавлены в индекс';
      } else if (step.id === 'verify') {
        const result = checkAll(target, { timeout: 300 });
        detail = formatReport(result, { quiet: false });
        // Красного нет, но шаг не запустился из-за окружения (версия Node…) — проект в порядке, чинить надо окружение.
        ok = result.ok || !result.failed.length;
        warn = !result.ok && ok;
      } else {
        const result = run(step.cmd[0], step.cmd[1], { cwd: target, timeout: 900000, env: { CI: '1' } });
        fs.writeFileSync(path.join(logs, `${step.id}.log`), `${result.stdout}\n${result.stderr}`);
        ok = result.code === 0;
        detail = ok ? '' : excerpt(`${result.stdout}\n${result.stderr}`, 20);
      }
    } catch (error) {
      ok = false;
      detail = error.message;
    }
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    report.steps.push({ id: step.id, ok, warn, secs });
    say(`${ok ? (warn ? '!' : '✓') : '✗'} ${step.id} · ${secs} s`);
    if (detail) say(detail.replace(/^/gm, '    '));
    if (!ok && !['verify', 'browsers', 'git'].includes(step.id)) {
      fs.rmSync(tmp, { recursive: true, force: true });
      return { ok: false, report };
    }
  }
  return { ok: report.steps.every((step) => step.ok), report };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2), { title: 'string', description: 'string', lang: 'string', site: 'string', 'no-browsers': 'bool', 'no-git': 'bool', 'dry-run': 'bool' }, USAGE, { positional: 2 });
  if (opts.help) return console.log(USAGE);
  const [profile, dir = '.'] = opts._;
  if (!PROFILES[profile]) {
    console.error(`✗ профиль: astro или next\n\n${USAGE}`);
    process.exit(2);
  }
  const target = path.resolve(dir);
  if (fs.existsSync(path.join(target, 'package.json'))) {
    console.error(`✗ в ${target} уже есть package.json — scaffold только для нового проекта`);
    process.exit(2);
  }
  if (!opts['dry-run'] && !commandExists('pnpm')) {
    console.error('✗ нет pnpm. Включите: corepack enable pnpm (или npm i -g pnpm) и повторите.');
    process.exit(2);
  }
  // Окружение до генерации: с неподходящим Node или pnpm другой архитектуры проект не соберётся, а проверки упадут
  // не по вине кода — лучше остановиться сразу и сказать, что поставить.
  const problems = toolchainProblems({ profiles: [profile] });
  for (const problem of problems) console.error(`${problem.blocking ? '✗' : '!'} ${problem.text}`);
  if (problems.some((problem) => problem.blocking) && !opts['dry-run']) {
    console.error('Окружение не подходит — ничего не создано. Исправьте и повторите.');
    process.exit(2);
  }
  console.log(`scaffold ${profile} → ${target}`);
  const { ok, report } = await scaffold(profile, target, {
    title: opts.title,
    description: opts.description,
    lang: opts.lang,
    site: opts.site,
    browsers: !opts['no-browsers'],
    git: !opts['no-git'],
    dryRun: opts['dry-run'],
  });
  if (report.kept.length) console.log(`Оставлены ваши файлы: ${[...new Set(report.kept)].join(', ')}`);
  if (report.created.length) console.log(`Создано: ${report.created.join(', ')}`);
  const envOnly = ok && report.steps.some((step) => step.warn);
  if (!opts['dry-run']) {
    if (!ok) console.log('Есть ошибки — подробности выше и в .logs/scaffold/');
    else if (envOnly) console.log(`Проект создан, но часть проверок не запустилась из-за окружения (см. «не запустился» выше) — исправьте окружение и повторите check-all. Дальше: cd "${target}" && pnpm dev`);
    else console.log(`Готово. Дальше: cd "${target}" && pnpm dev`);
  }
  process.exitCode = !ok ? 1 : envOnly ? 2 : 0;
}

if (isMain(import.meta.url)) main();
