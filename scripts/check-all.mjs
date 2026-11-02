#!/usr/bin/env node
// check-all — рельсы проекта одной командой: типы, линт, анти-шаблоны дизайна (slop-lint), границы слоёв, unit-тесты
// (+ knip и e2e с --full).
// Берёт скрипты package.json, если они есть, иначе инструменты из node_modules/.bin. Чего нет — пропускает с подсказкой.
// Вывод короткий: строка на шаг, у упавших — выдержка; полный вывод в .logs/check-all/<шаг>.log.

import fs from 'node:fs';
import path from 'node:path';
import { formatReport as formatSlop, slopLint } from './slop-lint.mjs';
import { binPath, biomeDiagnostics, detectFramework, detectPM, excerpt, findPackageRoot, isMain, logDir, parseArgs, pmRun, readPackage, rel, resolveFrom, run } from './lib/common.mjs';

const USAGE = `check-all — типы, линт, slop-lint, границы, unit-тесты проекта.

  node check-all.mjs [--project <папка>] [--only types,lint] [--skip boundaries] [--full] [--fix] [--json] [--quiet]

  --full      ещё knip (мёртвый код) и e2e (Playwright)
  --fix       сначала biome check --write (безопасные исправления)
  --lines N   строк выдержки на упавший шаг (по умолчанию 25)
  --timeout S лимит на шаг в секундах (по умолчанию 300)
Код выхода: 0 — зелёное, 1 — есть красное, 2 — нет проекта, неверные параметры или шаг не запустился из-за окружения (версия Node).`;

export const STEP_IDS = ['types', 'lint', 'slop', 'boundaries', 'unit', 'knip', 'e2e'];
const FULL_ONLY = new Set(['knip', 'e2e']);
const NPM_PLACEHOLDER = /no test specified/;
const DEPCRUISE_CONFIGS = ['.dependency-cruiser.cjs', '.dependency-cruiser.js', '.dependency-cruiser.mjs', '.dependency-cruiser.json'];
const PLAYWRIGHT_CONFIGS = ['playwright.config.ts', 'playwright.config.mts', 'playwright.config.js', 'playwright.config.mjs'];

const firstScript = (scripts, names) => names.find((name) => typeof scripts[name] === 'string' && scripts[name].trim());

// План шага: { label, cmds: [[cmd, args, env?]] } или { skip: 'причина' }.
export function planStep(id, root) {
  const pkg = readPackage(root);
  const scripts = pkg.scripts ?? {};
  const pm = detectPM(root);
  const script = (name, env) => ({ label: `${pm} run ${name}`, cmds: [[...pmRun(pm, name), env]] });
  const bin = (name) => binPath(root, name);
  const framework = detectFramework(root);

  if (id === 'types') {
    const name = firstScript(scripts, ['typecheck', 'check:types', 'types', 'type-check']);
    if (name) return script(name);
    if (framework === 'astro') {
      if (bin('astro') && resolveFrom(root, '@astrojs/check')) return { label: 'astro check', cmds: [[bin('astro'), ['check']]] };
      return { skip: 'нет @astrojs/check: pnpm add -D @astrojs/check typescript@^6' };
    }
    if (!fs.existsSync(path.join(root, 'tsconfig.json'))) return { skip: 'нет tsconfig.json' };
    if (!bin('tsc')) return { skip: 'нет typescript в devDependencies' };
    if (framework === 'next' && bin('next')) {
      return { label: 'next typegen && tsc --noEmit', cmds: [[bin('next'), ['typegen']], [bin('tsc'), ['--noEmit', '--pretty', 'false']]] };
    }
    return { label: 'tsc --noEmit', cmds: [[bin('tsc'), ['--noEmit', '--pretty', 'false']]] };
  }
  if (id === 'lint') {
    const name = firstScript(scripts, ['lint']);
    if (name) return script(name);
    if (bin('biome')) return { label: 'biome check .', cmds: [[bin('biome'), ['check', '--max-diagnostics=30', '.']]] };
    if (bin('eslint')) return { label: 'eslint .', cmds: [[bin('eslint'), ['.']]] };
    return { skip: 'нет линтера: pnpm add -D @biomejs/biome' };
  }
  if (id === 'slop') {
    // Ошибки slop-lint (сырые цвета, lorem, заглушки, transition-all…) красят шаг; предупреждения — только счётчик.
    if (!['astro', 'next'].includes(framework) && !fs.existsSync(path.join(root, 'PROJECT.md'))) return { skip: 'не сайт (нет Astro/Next и PROJECT.md)' };
    return {
      label: 'slop-lint',
      fn: () => {
        const result = slopLint(root);
        const errors = { ...result, findings: result.findings.filter((finding) => finding.severity === 'error') };
        return { code: result.errors ? 1 : 0, text: result.errors ? formatSlop(errors, { max: 4 }) : `предупреждений: ${result.warnings}`, warnings: result.warnings };
      },
    };
  }
  if (id === 'boundaries') {
    const name = firstScript(scripts, ['boundaries', 'depcruise', 'lint:deps', 'lint:boundaries']);
    if (name) return script(name);
    const config = DEPCRUISE_CONFIGS.find((file) => fs.existsSync(path.join(root, file)));
    if (!config) return { skip: 'нет .dependency-cruiser.cjs' };
    if (!bin('depcruise')) return { skip: 'нет dependency-cruiser в devDependencies' };
    const target = fs.existsSync(path.join(root, 'src')) ? 'src' : '.';
    return { label: `depcruise ${target}`, cmds: [[bin('depcruise'), [target, '--config', config, '--output-type', 'err']]] };
  }
  if (id === 'unit') {
    const name = firstScript(scripts, ['test:unit', 'unit']);
    if (name) return script(name, { CI: '1' });
    if (bin('vitest')) return { label: 'vitest run', cmds: [[bin('vitest'), ['run', '--passWithNoTests', '--reporter=dot'], { CI: '1' }]] };
    const test = firstScript(scripts, ['test']);
    if (test && !NPM_PLACEHOLDER.test(scripts.test) && !/playwright/.test(scripts.test)) return script(test, { CI: '1' });
    return { skip: 'нет unit-тестов: pnpm add -D vitest' };
  }
  if (id === 'knip') {
    // Без raw transfer oxc-parser не просит гигабайтный буфер (падает при нехватке памяти) — результат тот же.
    const env = { KNIP_DISABLE_RAW_TRANSFER: '1' };
    const name = firstScript(scripts, ['knip']);
    if (name) return script(name, env);
    if (bin('knip')) return { label: 'knip', cmds: [[bin('knip'), ['--no-progress'], env]] };
    return { skip: 'нет knip в devDependencies' };
  }
  if (id === 'e2e') {
    // Astro 7 под ИИ-агентом уводит astro dev/preview из webServer в фон — Playwright видит «exited early».
    // Эти переменные Astro ставит своему фоновому процессу: с ними сервер остаётся на переднем плане.
    const env = { CI: '1', ASTRO_PREVIEW_BACKGROUND: '1', ASTRO_DEV_BACKGROUND: '1' };
    const name = firstScript(scripts, ['test:e2e', 'e2e']);
    if (name) return script(name, env);
    const config = PLAYWRIGHT_CONFIGS.find((file) => fs.existsSync(path.join(root, file)));
    if (config && bin('playwright')) return { label: 'playwright test', cmds: [[bin('playwright'), ['test', '--reporter=line'], env]] };
    return { skip: 'нет playwright.config' };
  }
  throw new Error(`неизвестный шаг ${id}`);
}

// Шаг не запустился из-за окружения (версия Node, нет команды): код проекта ни при чём — модели тут нечего чинить,
// человеку нужно поставить подходящий инструмент. Возвращает короткую причину или null.
export function envProblem(output, error = null) {
  const missing = String(error ?? '').match(/^spawn(?:Sync)? (\S+) ENOENT/);
  if (missing) return `команда ${path.basename(missing[1])} не найдена — поставьте её (pnpm: corepack enable pnpm)`;
  const text = String(output ?? '');
  const depcruise = text.match(/Your node version \(([^)]+)\) is not supported[\s\S]*?versions:\s*([\^~<>=\d][^\s'"]*)/);
  if (depcruise) return `dependency-cruiser не поддерживает Node ${depcruise[1]} (нужна ${depcruise[2]}) — поставьте Node 24 LTS или 22 LTS`;
  const astro = text.match(/Node\.js (v?[\d.]+) is not supported by Astro[\s\S]*?"([^"]+)"/);
  if (astro) return `Astro не поддерживает Node ${astro[1]} (нужна ${astro[2]}) — поставьте Node 24 LTS`;
  const next = text.match(/(?:You are using Node\.js (\S+?)\.? )?For Next\.js, Node\.js version "([^"]+)" is required/);
  if (next) return `Next.js не поддерживает Node ${next[1] ?? process.versions.node} (нужна ${next[2]}) — поставьте Node 24 LTS`;
  // Нативный модуль не той платформы или архитектуры: node_modules ставил pnpm/npm другой архитектуры, чем node, который их грузит.
  const native = text.match(/Cannot find module '((?:@[\w.-]+\/)?[\w.-]*(?:darwin|linux|win32|freebsd|android)-(?:arm64|x64|ia32|arm)\b[\w.-]*)/);
  if (native || /Cannot find native binding|installed esbuild for another platform/.test(text)) {
    return `нативные модули поставлены не под эту архитектуру${native ? ` (нет ${native[1]})` : ''} — pnpm и node разной архитектуры? Поставьте pnpm под тот же node (npm i -g pnpm) и переустановите зависимости: pnpm install`;
  }
  if (/ERR_PNPM_UNSUPPORTED_ENGINE|EBADENGINE|Unsupported engine/.test(text)) {
    const wanted = text.match(/Expected version:\s*(\S+)/)?.[1];
    const got = text.match(/Got:\s*(\S+)/)?.[1] ?? process.version;
    return `Node ${got} не подходит по engines${wanted ? ` (нужна ${wanted})` : ''} — поставьте подходящую версию Node`;
  }
  return null;
}

// Особые случаи вывода: vitest без тестов — это пропуск, а не зелёный шаг; сбой окружения — не красное, а «не запустился».
function interpret(id, result, output) {
  if (id === 'unit' && result.code === 0 && /No test files found/i.test(output)) return { status: 'skip', note: 'тестов пока нет' };
  if (id === 'slop' && result.code === 0) return { status: 'pass', note: /^предупреждений: 0$/.test(output.trim()) ? null : output.trim() };
  if (result.timedOut) return { status: 'fail', note: 'превышен лимит времени' };
  if (result.code !== 0 || result.error) {
    const env = envProblem(output, result.error);
    if (env) return { status: 'env', note: env };
  }
  if (result.error) return { status: 'fail', note: result.error };
  return { status: result.code === 0 ? 'pass' : 'fail', note: null };
}

// timeout — лимит на шаг; budget — общий лимит на весь прогон (для хука Stop), оба в секундах.
export function checkAll(root, { only = [], skip = [], full = false, fix = false, timeout = 300, budget = Infinity, lines = 25 } = {}) {
  const ids = STEP_IDS.filter((id) => (only.length ? only.includes(id) : !FULL_ONLY.has(id) || full)).filter((id) => !skip.includes(id));
  const dir = logDir(root, 'check-all');
  const steps = [];
  const deadline = Date.now() + budget * 1000;
  const limit = () => Math.min(timeout * 1000, deadline - Date.now());
  if (fix && binPath(root, 'biome')) run(binPath(root, 'biome'), ['check', '--write', '.'], { cwd: root, timeout: limit() });
  for (const id of ids) {
    const plan = planStep(id, root);
    if (plan.skip) {
      steps.push({ id, status: 'skip', note: plan.skip });
      continue;
    }
    if (limit() < 5000) {
      steps.push({ id, status: 'skip', note: 'не хватило времени — запустите check-all вручную', incomplete: true });
      continue;
    }
    let output = '';
    let result = { code: 0, ms: 0 };
    let ms = 0;
    if (plan.fn) {
      const started = Date.now();
      try {
        const res = plan.fn();
        result = { code: res.code, ms: Date.now() - started };
        output = res.text;
      } catch (error) {
        result = { code: 1, ms: Date.now() - started, error: error.message };
        output = error.stack ?? error.message;
      }
      ms = result.ms;
    }
    for (const [cmd, args, env] of plan.cmds ?? []) {
      result = run(cmd, args, { cwd: root, env, timeout: Math.max(1000, limit()) });
      ms += result.ms;
      output += `$ ${path.basename(cmd)} ${args.join(' ')}\n${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}\n`;
      if (result.code !== 0 || result.error) break;
    }
    const log = path.join(dir, `${id}.log`);
    fs.writeFileSync(log, output);
    const verdict = interpret(id, result, output);
    steps.push({
      id,
      label: plan.label,
      status: verdict.status,
      note: verdict.note,
      ms,
      log: rel(root, log),
      excerpt: verdict.status === 'fail' ? (biomeDiagnostics(output, lines) ?? excerpt(output.replace(/^\$ .*\n/gm, ''), lines)) : undefined,
    });
  }
  const failed = steps.filter((step) => step.status === 'fail').map((step) => step.id);
  const blocked = steps.filter((step) => step.status === 'env').map((step) => step.id);
  return { ok: !failed.length && !blocked.length, project: root, steps, failed, blocked };
}

export function formatReport(report, { quiet = false } = {}) {
  const lines = [];
  const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
  for (const step of report.steps) {
    if (step.status === 'pass' && !quiet) lines.push(`✓ ${step.id.padEnd(10)} ${step.label} · ${secs(step.ms)}${step.note ? ` · ${step.note}` : ''}`);
    if (step.status === 'skip' && !quiet) lines.push(`– ${step.id.padEnd(10)} пропущен: ${step.note}`);
    if (step.status === 'env') lines.push(`! ${step.id.padEnd(10)} не запустился: ${step.note} · полный вывод: ${step.log}`);
    if (step.status === 'fail') {
      lines.push(`✗ ${step.id.padEnd(10)} ${step.label} · ${secs(step.ms)}${step.note ? ` · ${step.note}` : ''} · полный вывод: ${step.log}`);
      if (step.excerpt) lines.push(step.excerpt.replace(/^/gm, '    '));
    }
  }
  const ids = (status) => report.steps.filter((s) => s.status === status).map((s) => s.id);
  const [failed, blocked, passed] = [ids('fail'), ids('env'), ids('pass')];
  const rest = [blocked.length ? `не запустились: ${blocked.join(', ')}` : '', passed.length ? `зелёное: ${passed.join(', ')}` : ''].filter(Boolean).join('; ');
  if (failed.length) lines.push(`check-all: ✗ красное — ${failed.join(', ')}${rest ? ` (${rest})` : ''}`);
  else if (blocked.length) lines.push(`check-all: ! не запустились из-за окружения — ${blocked.join(', ')}${passed.length ? ` (зелёное: ${passed.join(', ')})` : ''}. Код проекта тут ни при чём: исправьте окружение и повторите.`);
  else lines.push(`check-all: ✓ зелёное — ${passed.join(', ') || 'нечего проверять'}`);
  return lines.join('\n');
}

function main() {
  const opts = parseArgs(process.argv.slice(2), { project: 'string', only: 'list', skip: 'list', full: 'bool', fix: 'bool', json: 'bool', quiet: 'bool', lines: 'number', timeout: 'number' }, USAGE, { positional: 1 });
  if (opts.help) return console.log(USAGE);
  const unknown = [...opts.only, ...opts.skip].filter((id) => !STEP_IDS.includes(id));
  if (unknown.length) {
    console.error(`✗ неизвестные шаги: ${unknown.join(', ')}. Есть: ${STEP_IDS.join(', ')}`);
    process.exit(2);
  }
  const root = findPackageRoot(opts.project ?? opts._[0] ?? process.cwd());
  if (!root) {
    console.error('✗ не найден package.json — запустите в папке проекта или укажите --project');
    process.exit(2);
  }
  const report = checkAll(root, { only: opts.only, skip: opts.skip, full: opts.full, fix: opts.fix, timeout: opts.timeout ?? 300, lines: opts.lines ?? 25 });
  console.log(opts.json ? JSON.stringify(report, null, 2) : formatReport(report, { quiet: opts.quiet }));
  process.exitCode = report.ok ? 0 : report.failed.length ? 1 : 2;
}

if (isMain(import.meta.url)) main();
