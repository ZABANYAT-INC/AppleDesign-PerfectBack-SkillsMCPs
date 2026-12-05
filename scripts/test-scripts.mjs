#!/usr/bin/env node
// Тесты скриптов набора без сети и без браузера: slop-lint, разбор Biome, glTF, tar, vendor, check-all, lighthouse,
// серверы проекта, click-audit, pilot, маршрутизатор (скилы и субагенты), установщик (проект и глобально, с фейковым claude).
//   node scripts/test-scripts.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { checkAll, envProblem, formatReport, planStep, STEP_IDS } from './check-all.mjs';
import { ISSUES, summarize } from './click-audit.mjs';
import { binaryArch, biomeDiagnostics, foregroundArgs, KIT_ROOT, serverUrl, toolchainProblems } from './lib/common.mjs';
import { makeGlb, makePng } from './lib/fixtures.mjs';
import { gltfStats, imageSize } from './lib/gltf.mjs';
import { readTarGz } from './lib/tar.mjs';
import { budgetsFor, evaluate as lhEvaluate, summarizeLhr } from './lighthouse.mjs';
import { budgets as budgets3d, evaluate as evaluate3d, optimizeArgs } from './optimize-3d.mjs';
import { buildReport, claudeArgs, displayArgs, locateRoot, parseBrief, parseStream, preflight, summarizeClick, summarizeLighthouse } from './pilot.mjs';
import { biomeIssues, postEdit, postInvocation, stop } from './rails.mjs';
import { buildContext, decide, loadCatalog, render, vendorHints } from './route.mjs';
import { slopLint } from './slop-lint.mjs';
import { normalizeSvg, searchLocalIcons } from './icons.mjs';
import { lockedSkills, readLock, skillState } from './vendor.mjs';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `kit-${name}-`));
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

test('slop-lint: находит шаблонный слоп и молчит на чистом коде', () => {
  const root = tmp('slop');
  write(root, 'package.json', '{"name":"x","dependencies":{"astro":"7.4.4"}}');
  write(root, 'src/pages/index.astro', '<html><body><div class="bg-gradient-to-r from-purple-500 to-blue-500"><p>Lorem ipsum dolor sit amet</p><img src="/a.png"></div></body></html>\n');
  write(root, 'src/components/Clean.astro', '<section class="bg-surface text-fg"><h2 class="text-display">Контур</h2></section>\n');
  const result = slopLint(root);
  const rules = new Set(result.findings.map((f) => f.rule));
  for (const rule of ['gradient-purple', 'lorem', 'img-alt', 'html-lang']) assert.ok(rules.has(rule), `нет правила ${rule}: ${[...rules].join(', ')}`);
  assert.ok(result.errors > 0);
  assert.equal(result.findings.filter((f) => f.file.endsWith('Clean.astro')).length, 0);
});

test('Biome: обычный вывод и репортёр github сжимаются до строки на замечание', () => {
  const pretty = [
    'src/a.ts:3:7 lint/correctness/noUnusedVariables  FIXABLE  ━━━━━━━━━━',
    '',
    '  × This variable x is unused.',
    '',
    'src/b.css format ━━━━━━━━━━',
    '  × Formatter would have printed the following content:',
  ].join('\n');
  const compact = biomeDiagnostics(pretty);
  assert.match(compact, /✗ src\/a\.ts:3:7 lint\/correctness\/noUnusedVariables — This variable x is unused\./);
  assert.match(compact, /✗ src\/b\.css format — not formatted/);
  assert.equal(biomeDiagnostics('Checked 3 files. No fixes applied.'), null);
  const github = '::error title=lint/style/useConst,file=/p/src/a.ts,line=2,endLine=2,col=1,endColumn=4::This let declares a variable that is only assigned once.';
  assert.equal(biomeIssues(github, '/p'), '✗ src/a.ts:2:1 lint/style/useConst — This let declares a variable that is only assigned once.');
});

test('glTF: статистика модели и размеры текстур', () => {
  const dir = tmp('gltf');
  const file = path.join(dir, 'm.glb');
  makeGlb(file, { segments: 16, rings: 8, texture: 256 });
  const stats = gltfStats(file);
  assert.equal(stats.triangles, 16 * 8 * 2);
  assert.equal(stats.drawCalls, 1);
  assert.equal(stats.textures.length, 1);
  assert.equal(stats.textures[0].width, 256);
  assert.deepEqual(imageSize(makePng(300, 200)), { format: 'png', width: 300, height: 200 });
  const limits = budgets3d({});
  assert.deepEqual(evaluate3d(stats, limits).map((check) => check.level), ['ok', 'ok', 'ok', 'ok']);
  const big = evaluate3d({ ...stats, bytes: 20 * 1024 * 1024, triangles: 500000, drawCalls: 150 }, limits);
  assert.deepEqual(big.filter((check) => check.level === 'error').map((check) => check.id).sort(), ['size', 'triangles']);
  assert.equal(big.find((check) => check.id === 'draw calls').level, 'warn');
  assert.ok(optimizeArgs('in.glb', 'out.glb', { keepParts: true }).includes('--join-named'));
  const noSimp = optimizeArgs('in.glb', 'out.glb', { noSimplify: true });
  assert.equal(noSimp[noSimp.indexOf('--simplify') + 1], 'false');
});

test('tar: ustar, pax и длинные имена', () => {
  const dir = tmp('tar');
  const deep = path.join('repo-abc', 'skills', 'a'.repeat(60), 'b'.repeat(60));
  write(dir, path.join(deep, 'SKILL.md'), '---\nname: x\n---\n');
  write(dir, path.join('repo-abc', 'LICENSE'), 'MIT');
  const archive = path.join(dir, 'a.tgz');
  const res = spawnSync('tar', ['czf', archive, 'repo-abc'], { cwd: dir });
  assert.equal(res.status, 0, String(res.stderr));
  const { entries } = readTarGz(fs.readFileSync(archive));
  const files = entries.filter((e) => e.type === 'file').map((e) => e.path);
  assert.ok(files.includes(`${deep.split(path.sep).join('/')}/SKILL.md`), files.join('\n'));
  assert.equal(entries.find((e) => e.path === 'repo-abc/LICENSE').data.toString(), 'MIT');
  assert.throws(() => readTarGz(zlib.gzipSync(Buffer.from('not a tar archive at all'))), /tar/);
  const raw = zlib.gunzipSync(fs.readFileSync(archive));
  assert.throws(() => readTarGz(zlib.gzipSync(raw.subarray(0, 1024 + 100))), /обрезан/);
  const broken = Buffer.from(raw);
  broken[10] ^= 0xff;
  assert.throws(() => readTarGz(zlib.gzipSync(broken)), /повреждённый заголовок/);
});

test('vendor: замок валиден, состояние скилов определяется', () => {
  const lock = readLock();
  const skills = lockedSkills(lock);
  assert.ok(skills.length >= 5);
  assert.ok(skills.every((s) => /^[0-9a-f]{40}$/.test(s.commit) && s.when));
  const dir = tmp('vendor');
  const skill = skills[0];
  assert.equal(skillState(skill, dir), 'missing');
  write(dir, `${skill.name}/SKILL.md`, `---\nname: ${skill.name}\ndescription: x\n---\n`);
  write(dir, `${skill.name}/.vendor.json`, JSON.stringify({ repo: skill.repo, commit: skill.commit, path: skill.path }));
  assert.equal(skillState(skill, dir), 'ok');
  write(dir, `${skill.name}/.vendor.json`, JSON.stringify({ repo: skill.repo, commit: '0'.repeat(40), path: skill.path }));
  assert.equal(skillState(skill, dir), 'stale');
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, JSON.stringify({ sources: [{ repo: 'a/b', commit: 'main', skills: [] }] }));
  assert.throws(() => readLock(bad), /полным SHA/);
});

test('check-all: шаги берут скрипты package.json, без инструментов — пропуск с подсказкой', () => {
  const root = tmp('check');
  write(root, 'package.json', JSON.stringify({ name: 'x', packageManager: 'pnpm@10.0.0', scripts: { typecheck: 'tsc', lint: 'biome check .' } }));
  assert.equal(planStep('types', root).label, 'pnpm run typecheck');
  assert.equal(planStep('lint', root).label, 'pnpm run lint');
  assert.ok(planStep('unit', root).skip);
  assert.deepEqual(STEP_IDS, ['types', 'lint', 'slop', 'boundaries', 'unit', 'knip', 'e2e']);
});

test('check-all: сбой окружения (версия Node) — не красное, а «не запустился»; код выхода 2', () => {
  assert.match(
    envProblem('ERROR: Your node version (23.6.0) is not supported. dependency-cruiser\n  follows the node.js release cycle and runs on these node versions:\n  ^22||^24||>=26\n'),
    /^dependency-cruiser не поддерживает Node 23\.6\.0 \(нужна \^22\|\|\^24\|\|>=26\)/,
  );
  assert.match(envProblem('', 'spawnSync pnpm ENOENT'), /команда pnpm не найдена/);
  assert.match(envProblem(' ERR_PNPM_UNSUPPORTED_ENGINE  Unsupported environment\n\nExpected version: >=24\nGot: v23.6.0\n'), /Node v23\.6\.0 не подходит по engines \(нужна >=24\)/);
  assert.match(envProblem("Error: Cannot find module '@biomejs/cli-darwin-arm64/biome'\nRequire stack:"), /нативные модули поставлены не под эту архитектуру \(нет @biomejs\/cli-darwin-arm64\)/);
  assert.match(envProblem('Error: Cannot find native binding. npm has a bug related to optional dependencies'), /нативные модули/);
  assert.match(envProblem('Node.js v22.22.0 is not supported by Astro!\nPlease upgrade Node.js to a supported version: ">=22.23.4"'), /Astro не поддерживает Node v22\.22\.0 \(нужна >=22\.23\.4\)/);
  assert.equal(envProblem("Error: Cannot find module './utils/helpers'"), null);
  assert.equal(envProblem('src/a.ts(1,1): error TS2304: Cannot find name'), null);
  assert.equal(envProblem('x', 'ENOENT: no such file or directory'), null);
  const root = tmp('env');
  const nl = 'String.fromCharCode(10)';
  write(root, 'package.json', JSON.stringify({
    name: 'x',
    scripts: {
      lint: 'node -e "process.exit(0)"',
      boundaries: `node -e "console.error('ERROR: Your node version (23.6.0) is not supported.' + ${nl} + 'runs on these node versions:' + ${nl} + '^22||^24||>=26'); process.exit(1)"`,
    },
  }));
  const report = checkAll(root, { only: ['lint', 'boundaries'] });
  assert.deepEqual(report.steps.map((step) => step.status), ['pass', 'env']);
  assert.deepEqual([report.ok, report.failed, report.blocked], [false, [], ['boundaries']]);
  const text = formatReport(report);
  assert.match(text, /^! boundaries +не запустился: dependency-cruiser не поддерживает Node 23\.6\.0 \(нужна \^22\|\|\^24\|\|>=26\) — поставьте Node 24 LTS/m);
  assert.match(text, /check-all: ! не запустились из-за окружения — boundaries \(зелёное: lint\)/);
  const cli = spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts', 'check-all.mjs'), '--project', root, '--only', 'lint,boundaries'], { encoding: 'utf8' });
  assert.equal(cli.status, 2, cli.stdout + cli.stderr);
});

test('серверы проекта: свой сервер на переднем плане, адрес из вывода, e2e не уходит в фон', () => {
  // Astro 7 под агентом уводит astro dev/preview в фон — скриптам набора нужен свой сервер, который можно погасить.
  const root = tmp('serve');
  const scripts = { preview: 'astro preview', dev: 'astro dev --host', chain: 'astro build && astro preview', bg: 'astro dev --background', start: 'next start', cf: 'wrangler pages dev ./dist' };
  write(root, 'package.json', JSON.stringify({ name: 'x', packageManager: 'pnpm@10.0.0', scripts }));
  assert.deepEqual(foregroundArgs(root, 'preview'), ['--ignore-lock']);
  assert.deepEqual(foregroundArgs(root, 'dev'), ['--ignore-lock']);
  assert.deepEqual(foregroundArgs(root, 'chain'), ['--ignore-lock']);
  for (const name of ['bg', 'start', 'cf', 'missing']) assert.deepEqual(foregroundArgs(root, name), [], name);
  // Чужой сервер («alongside the one already running at …») не путаем со своим; JSON Astro с «\n» внутри.
  const astroAgent = [
    '{"message":"Starting a new preview server alongside the one already running at http://localhost:4321 (pid 1).\\nThis instance is not tracked","level":"info"}',
    'Port 4321 is in use, trying another one...',
    '{"message":" astro  v7.4.4 ready in 53 ms\\n┃ Local    http://localhost:4322/\\n┃ Network  use --host to expose","level":"info"}',
    '',
  ].join('\n');
  assert.equal(serverUrl(astroAgent.split('\n')[0] + '\n'), null);
  assert.equal(serverUrl(astroAgent), 'http://localhost:4322/');
  assert.equal(serverUrl('   ▲ Next.js 16.4.3\n   - Local:        http://localhost:3000\n   - Network:      http://192.168.1.5:3000\n'), 'http://localhost:3000');
  assert.equal(serverUrl('Listening on http://0.0.0.0:8080.\n'), 'http://localhost:8080');
  assert.equal(serverUrl('┃ Local    http://localhost:43'), null, 'недописанная строка');
  write(root, 'package.json', JSON.stringify({ name: 'x', packageManager: 'pnpm@10.0.0', scripts: { 'test:e2e': 'playwright test' } }));
  const e2e = planStep('e2e', root);
  assert.equal(e2e.label, 'pnpm run test:e2e');
  assert.deepEqual(e2e.cmds[0][2], { CI: '1', ASTRO_PREVIEW_BACKGROUND: '1', ASTRO_DEV_BACKGROUND: '1' });
  const template = fs.readFileSync(path.join(KIT_ROOT, 'scripts', 'templates', 'common', 'playwright.config.ts'), 'utf8');
  assert.match(template, /E2E_PORT \?\? \{\{e2ePort\}\}/);
  assert.match(template, /command: `\{\{serve\}\}`/);
  assert.match(fs.readFileSync(path.join(KIT_ROOT, 'scripts', 'scaffold.mjs'), 'utf8'), /serve: 'pnpm build && pnpm preview --port \$\{port\} --ignore-lock'/);
});

test('аргументы: неизвестный «-x» и лишние позиционные — ошибка, а не имя файла; после «--» — файлы', () => {
  const dir = tmp('args');
  const node = (args) => spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
  const short = node([path.join(KIT_ROOT, 'scripts', 'optimize-3d.mjs'), 'in.glb', '-o', 'out.glb']);
  assert.equal(short.status, 2);
  assert.match(short.stderr, /неизвестный параметр -o/);
  assert.ok(!fs.existsSync(path.join(dir, '-o')), 'файл «-o» не создан');
  makeGlb(path.join(dir, 'in.glb'), { segments: 8, rings: 6 });
  const noExt = node([path.join(KIT_ROOT, 'scripts', 'optimize-3d.mjs'), 'in.glb', 'out']);
  assert.equal(noExt.status, 2);
  assert.match(noExt.stderr, /out: куда записать — файл \.glb/);
  assert.deepEqual(fs.readdirSync(dir), ['in.glb']);
  const extra = node([path.join(KIT_ROOT, 'scripts', 'scaffold.mjs'), 'astro', 'a', 'b', '--dry-run']);
  assert.equal(extra.status, 2);
  assert.match(extra.stderr, /лишние аргументы: b/);
  const lib = JSON.stringify(path.join(KIT_ROOT, 'scripts', 'lib', 'common.mjs'));
  const parsed = node(['--input-type=module', '-e', `import { parseArgs } from ${lib}; console.log(JSON.stringify(parseArgs(['-5', '--', '-o'], {}, '', { positional: 2 })._))`]);
  assert.deepEqual(JSON.parse(parsed.stdout), ['-5', '-o']);
});

test('окружение: архитектура бинарников, Node под профиль, pnpm другой архитектуры', () => {
  const dir = tmp('arch');
  const header = (bytes) => {
    const file = path.join(dir, `bin-${bytes.join('-')}`);
    fs.writeFileSync(file, Buffer.concat([Buffer.from(bytes), Buffer.alloc(32)]));
    return file;
  };
  assert.equal(binaryArch(header([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01])), 'x64');
  assert.equal(binaryArch(header([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01])), 'arm64');
  const elf = Buffer.alloc(32);
  elf.writeUInt32BE(0x7f454c46, 0);
  elf.writeUInt16LE(0xb7, 18);
  fs.writeFileSync(path.join(dir, 'elf'), elf);
  assert.equal(binaryArch(path.join(dir, 'elf')), 'arm64');
  write(dir, 'script', '#!/usr/bin/env node\nconsole.log(1)\n');
  assert.equal(binaryArch(path.join(dir, 'script')), null);
  assert.equal(binaryArch(path.join(dir, 'нет такого')), null);
  const texts = (opts) => toolchainProblems({ translated: false, pnpmArch: null, ...opts }).map((p) => `${p.blocking ? '✗' : '!'} ${p.text}`);
  assert.deepEqual(texts({ node: '24.22.1', arch: 'arm64' }), []);
  assert.deepEqual(texts({ node: '22.23.4', arch: 'arm64', profiles: ['astro'] }), []);
  const old22 = texts({ node: '22.22.0', arch: 'arm64', profiles: ['astro'] });
  assert.equal(old22.length, 1);
  assert.match(old22[0], /^✗ Node 22\.22\.0 не подходит профилю astro \(нужна 22\.23\.4\+\)/);
  assert.deepEqual(texts({ node: '22.22.0', arch: 'arm64', profiles: ['next'] }), []);
  const odd = texts({ node: '23.6.0', arch: 'x64', pnpmArch: 'x64', translated: true });
  assert.equal(odd.length, 2);
  assert.match(odd[0], /^! Node 23\.6\.0 не LTS/);
  assert.match(odd[1], /^! node x64 работает под Rosetta/);
  const mixed = texts({ node: '24.22.1', arch: 'arm64', pnpmArch: 'x64' });
  assert.equal(mixed.length, 1);
  assert.match(mixed[0], /^✗ pnpm собран под x64, а node — под arm64/);
  // scaffold останавливается до генерации, если pnpm в PATH другой архитектуры, чем node.
  const bin = tmp('fake-pnpm');
  const other = process.arch === 'arm64' ? [0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01] : [0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01];
  fs.writeFileSync(path.join(bin, 'pnpm'), Buffer.concat([Buffer.from(other), Buffer.alloc(32)]), { mode: 0o755 });
  const target = path.join(tmp('scaffold-env'), 'site');
  const res = spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts', 'scaffold.mjs'), 'next', target], { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` }, encoding: 'utf8' });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.match(res.stderr, /pnpm собран под .*ничего не создано/s);
  assert.equal(fs.existsSync(target), false);
});

test('rails stop: красное держит модель, сбой окружения — одно предупреждение человеку', () => {
  const root = tmp('rails');
  write(root, 'package.json', '{"name":"x"}');
  write(root, 'PROJECT.md', '---\nprofile: showcase\n---\n');
  const session = `kit-test-${process.pid}-${Date.now()}`;
  const stateFile = path.join(os.tmpdir(), 'agent-kit', `rails-${session}.json`);
  const dirty = () => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { roots: {} };
    state.roots[fs.realpathSync(root)] = { dirty: true };
    fs.writeFileSync(stateFile, JSON.stringify(state));
  };
  const envReport = { ok: false, failed: [], blocked: ['boundaries'], steps: [{ id: 'boundaries', status: 'env', note: 'dependency-cruiser не поддерживает Node 23.6.0' }] };
  const redReport = { ok: false, failed: ['types'], blocked: [], steps: [{ id: 'types', status: 'fail', label: 'tsc', ms: 1, log: '.logs/check-all/types.log', excerpt: 'error TS2304' }] };
  try {
    dirty();
    const first = stop({ session_id: session, stop_hook_active: false }, { checkAllFn: () => envReport });
    assert.equal(first.decision, undefined);
    assert.match(first.systemMessage, /не запускается из-за окружения.*boundaries: dependency-cruiser не поддерживает Node 23\.6\.0/);
    write(root, 'src/a.ts', 'export const a = 1;\n');
    dirty();
    assert.equal(stop({ session_id: session, stop_hook_active: false }, { checkAllFn: () => envReport }), null);
    write(root, 'src/b.ts', 'export const b = 1;\n');
    dirty();
    const red = stop({ session_id: session, stop_hook_active: false }, { checkAllFn: () => redReport });
    assert.equal(red.decision, 'block');
    assert.match(red.reason, /check-all is red/);
  } finally {
    fs.rmSync(stateFile, { force: true });
  }
});

test('lighthouse: сводка LHR и бюджеты профиля', () => {
  const lhr = {
    requestedUrl: 'http://localhost:4321/',
    configSettings: { formFactor: 'mobile' },
    categories: {
      performance: { score: 0.92, auditRefs: [{ id: 'render-blocking-resources', weight: 0 }] },
      accessibility: { score: 0.9, auditRefs: [{ id: 'button-name', weight: 10 }] },
      'best-practices': { score: 1, auditRefs: [] },
      seo: { score: 1, auditRefs: [] },
    },
    audits: {
      'largest-contentful-paint': { numericValue: 2300 },
      'cumulative-layout-shift': { numericValue: 0.01 },
      'total-blocking-time': { numericValue: 120 },
      'network-requests': { details: { items: [{ resourceType: 'Script', transferSize: 51200 }, { resourceType: 'Image', transferSize: 9000 }] } },
      'button-name': { score: 0, scoreDisplayMode: 'binary', title: 'Buttons do not have an accessible name' },
      'render-blocking-resources': { score: 0.5, scoreDisplayMode: 'metricSavings', title: 'Render-blocking', metricSavings: { LCP: 600 } },
    },
  };
  const summary = summarizeLhr(lhr);
  assert.equal(summary.jsBytes, 51200);
  assert.deepEqual(summary.fixes.map((f) => f.id), ['button-name', 'render-blocking-resources']);
  const root = tmp('lh');
  write(root, 'PROJECT.md', '---\nprofile: showcase\n3d: no\n---\n');
  const budgets = budgetsFor(root);
  assert.equal(budgets.lcp, 2000);
  const failed = lhEvaluate(summary, budgets).filter((c) => !c.ok).map((c) => c.id);
  assert.deepEqual(failed.sort(), ['LCP', 'accessibility']);
});

test('click-audit: сводка проблем по видам', () => {
  const pages = [
    {
      url: 'http://x/',
      controls: 3,
      shots: ['.logs/click-audit/x-1440.png', '.logs/click-audit/x-1280x680-scroll-50.png', '.logs/click-audit/x-canvas-0.png'],
      issues: [
        { id: 'target-size', where: '375', text: 'button 16×16' },
        { id: 'sticky-overlap', where: '1280x680 @50%', text: 'sticky covers "Глава"' },
        { id: 'webgl-no-aa', where: '1440', text: 'canvas[0] requested antialias: false' },
        { id: 'cursor', where: '1440px', text: 'div' },
      ],
    },
  ];
  const { text, errors, warnings } = summarize(pages);
  assert.match(text, /✗ target-size — /);
  assert.match(text, /✗ sticky-overlap — /);
  assert.match(text, /✗ webgl-no-aa — /);
  assert.match(text, /\[375\] button 16×16/);
  assert.match(text, /x-canvas-0\.png.*-scroll-\*\.png/);
  assert.deepEqual([errors, warnings], [3, 1]);
  assert.equal(ISSUES['target-size'].severity, 'error');
  assert.equal(ISSUES['sticky-overlap'].severity, 'error');
  assert.equal(ISSUES['webgl-no-aa'].severity, 'error');
  assert.deepEqual(summarizeClick({ pages }), { errors: 3, warnings: 1, kinds: { 'target-size': 1, 'sticky-overlap': 1, 'webgl-no-aa': 1, cursor: 1 } });
});

test('icons: локальный поиск и нормализация SVG под currentColor', () => {
  const dir = tmp('icons');
  write(dir, 'package.json', '{"name":"x"}');
  write(dir, 'node_modules/lucide-static/icons/battery-charging.svg', '<svg viewBox="0 0 24 24" class="lucide"><path stroke="#ff0000" d="M5 18H3"/></svg>');
  const hits = searchLocalIcons(dir, ['battery']);
  assert.deepEqual(hits.map((h) => h.id), ['lucide:battery-charging']);
  const out = normalizeSvg('<svg viewBox="0 0 24 24" class="x"><path stroke="#123456" d="M5 18H3"/></svg>', { strokeWidth: 1.5, size: 20 });
  assert.match(out, /width="20" height="20"/);
  assert.match(out, /stroke="currentColor" stroke-width="1.5"/);
  assert.match(out, /aria-hidden="true"/);
  assert.doesNotMatch(out, /#123456|class="x"/);
});

test('pilot: бриф, изоляция claude, разбор stream-json, отчёт', () => {
  const brief = parseBrief('---\ntitle: T\nassets: boombox.glb\npages: /,/projects\n---\nСделай сайт.\n', 'b1');
  assert.deepEqual([brief.title, brief.assets, brief.pages, brief.text], ['T', ['boombox.glb'], ['/', '/projects'], 'Сделай сайт.']);
  const kit = claudeArgs('kit', '/w/p', 'prompt', { permissionMode: 'bypassPermissions', maxTurns: 10, budget: 2, model: 'sonnet' });
  for (const flag of ['--setting-sources', 'project,local', '--strict-mcp-config', '--mcp-config', '/w/p/.mcp.json', '--model', 'sonnet', '--max-budget-usd']) assert.ok(kit.includes(flag), flag);
  assert.ok(!claudeArgs('baseline', '/w/p', 'p', { permissionMode: 'default', maxTurns: 1, budget: 1 }).includes('--mcp-config'));
  // Ключ из apiKeyHelper уходит в claude, но не в печать.
  const withKey = claudeArgs('kit', '/w/p', 'prompt', { permissionMode: 'default', maxTurns: 1, budget: 1, apiKeyHelper: "echo 'sk-secret-123'" });
  assert.ok(withKey.some((arg) => arg.includes('sk-secret-123')));
  assert.doesNotMatch(displayArgs(withKey), /sk-secret-123/);
  assert.match(displayArgs(withKey), /--settings '\{"apiKeyHelper":"<из ~\/\.claude\/settings\.json>"\}'/);
  const stream = [
    JSON.stringify({ type: 'system', subtype: 'init', model: 'm', mcp_servers: [{ name: 'agent-kit', status: 'connected' }], tools: ['Bash'] }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'web' } }, { type: 'tool_use', name: 'Task', input: { subagent_type: 'design-critic' } }] } }),
    'не json',
    JSON.stringify({ type: 'result', subtype: 'success', num_turns: 5, total_cost_usd: 1.5, duration_ms: 60000, usage: { input_tokens: 10, output_tokens: 20 } }),
  ].join('\n');
  const stats = parseStream(stream);
  assert.deepEqual(stats.init.mcp, ['agent-kit:connected']);
  assert.deepEqual(stats.skills, { web: 1 });
  assert.deepEqual(stats.subagents, { 'design-critic': 1 });
  assert.equal(stats.result.costUsd, 1.5);
  assert.equal(stats.parseErrors, 1);
  const lh = summarizeLighthouse({ ok: false, pages: [{ summary: { scores: { performance: 0.95, accessibility: 1, 'best-practices': 1, seo: 0.9 }, lcp: 1800, cls: 0.02, tbt: 50, jsBytes: 40960 } }, { summary: { scores: { performance: 0.8, accessibility: 0.97, 'best-practices': 1, seo: 1 }, lcp: 2600, cls: 0, tbt: 10, jsBytes: 1024 } }] });
  assert.deepEqual([lh.performance, lh.accessibility, lh.seo, lh.lcpS, lh.jsKb], [80, 97, 90, 2.6, 40]);
  const pilotDir = tmp('pilot');
  write(pilotDir, 'b1__kit__1/meta.json', JSON.stringify({ brief: 'b1', variant: 'kit', stats }));
  write(pilotDir, 'b1__kit__1/eval.json', JSON.stringify({ steps: { build: { ok: true }, lighthouse: lh, slop: { errors: 0, warnings: 2 }, click: { errors: 1, warnings: 0 } } }));
  write(pilotDir, 'b1__kit__1/project/site/package.json', '{}');
  assert.equal(locateRoot(path.join(pilotDir, 'b1__kit__1/project')), path.join(pilotDir, 'b1__kit__1/project/site'));
  const { rows, text } = buildReport(pilotDir);
  assert.equal(rows[0].cost, 1.5);
  assert.match(text, /\| b1__kit__1 \| success \| \$1\.50 \|/);
  assert.ok(fs.existsSync(path.join(pilotDir, 'report.md')));
  // До трат: старый Node и pnpm x64 при arm64-node — прогоны не стартуют; claude под Rosetta — предупреждение.
  const mac = { arch: 'arm64', platform: 'darwin', translated: false };
  const bad = preflight([{ profile: 'showcase' }, { profile: 'app' }], { ...mac, node: '22.22.0', pnpmArch: 'x64', claudeArch: 'x64', claudeBin: '/x/claude' });
  assert.deepEqual(bad.map((p) => p.blocking), [true, true, false]);
  assert.match(bad[0].text, /Node 22\.22\.0 не подходит профилю astro \(нужна 22\.23\.4\+\)/);
  assert.match(bad[1].text, /pnpm собран под x64, а node — под arm64/);
  assert.match(bad[2].text, /claude собран под x64 \(Rosetta\)/);
  assert.deepEqual(preflight([{ profile: 'showcase' }], { ...mac, node: '24.15.0', pnpmArch: 'arm64', claudeArch: 'arm64', claudeBin: '/x/claude' }), []);
});

test('маршрутизатор: внешние скилы модулей, субагенты и скрипты проверок в подсказке', () => {
  const catalog = loadCatalog();
  const root = tmp('route');
  write(root, 'PROJECT.md', '---\nprofile: showcase\nstage: pages\nmotion: 3\n---\n');
  write(root, 'package.json', '{"name":"x"}');
  const ctx = buildContext(root, []);
  const motion = render(decide('добавь скролл-анимацию с закреплением секции', ctx, catalog), ctx, catalog);
  const hints = vendorHints();
  if (hints.has('gsap-scrolltrigger')) assert.match(motion, /gsap-scrolltrigger — /);
  const design = render(decide('сделай дизайн дороже, выглядит дёшево', ctx, catalog), ctx, catalog);
  assert.match(design, /design-review \(subagent design-critic\)/);
  assert.match(design, /screenshots \(node ".*click-audit\.mjs" --shots\)/);
});

// --- Установщик в песочнице: свой HOME, фейковый claude ------------------------------------------

function fakeClaude(dir) {
  const file = path.join(dir, 'claude');
  fs.writeFileSync(
    file,
    `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const f = path.join(process.env.HOME, '.claude.json');
const cfg = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
cfg.mcpServers = cfg.mcpServers || {};
const a = process.argv.slice(2);
if (a[1] === 'remove') delete cfg.mcpServers[a[a.length - 1]];
else if (a[1] === 'add') {
  const dd = a.indexOf('--'); const head = a.slice(2, dd); const env = {}; let name = null;
  for (let i = 0; i < head.length; i++) {
    if (head[i] === '--scope' || head[i] === '--transport') { i++; continue; }
    if (head[i] === '-e') { const [k, ...v] = head[++i].split('='); env[k] = v.join('='); continue; }
    name = head[i];
  }
  cfg.mcpServers[name] = { type: 'stdio', command: a[dd + 1], args: a.slice(dd + 2), env };
}
fs.writeFileSync(f, JSON.stringify(cfg));
`,
  );
  fs.chmodSync(file, 0o755);
  return file;
}

const install = (args, home) =>
  spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts', 'install.mjs'), 'claude-code', ...args], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });

test('установщик: проект — установка, повтор без изменений, чужое не трогает, удаление', () => {
  const home = tmp('home');
  const project = tmp('proj');
  write(project, '.claude/agents/code-reviewer.md', '---\nname: code-reviewer\ndescription: my own\n---\nmine\n');
  write(project, '.claude/settings.local.json', JSON.stringify({ skillOverrides: { 'apple-design': 'off' }, permissions: { allow: ['Bash(ls)'] } }));
  const first = install(['--project', project], home);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /чужой файл/);
  const mcp = JSON.parse(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8')).mcpServers;
  assert.deepEqual(Object.keys(mcp).sort(), ['agent-kit', 'chrome-devtools', 'context7']);
  assert.equal(mcp['chrome-devtools'].env.AGENT_KIT, 'managed');
  const settings = JSON.parse(fs.readFileSync(path.join(project, '.claude/settings.local.json'), 'utf8'));
  assert.deepEqual(Object.keys(settings.hooks).sort(), ['PostToolUse', 'SessionStart', 'Stop', 'UserPromptSubmit']);
  assert.equal(settings.skillOverrides['apple-design'], 'off');
  const agent = fs.readFileSync(path.join(project, '.claude/agents/design-critic.md'), 'utf8');
  assert.ok(!agent.includes('{kit}') && agent.includes(path.join(KIT_ROOT, 'scripts')));
  assert.equal(fs.readFileSync(path.join(project, '.claude/agents/code-reviewer.md'), 'utf8').includes('mine'), true);
  const second = install(['--project', project], home);
  assert.match(second.stdout, /изменений нет/);
  const removed = install(['--project', project, '--uninstall'], home);
  assert.equal(removed.status, 0);
  const after = JSON.parse(fs.readFileSync(path.join(project, '.claude/settings.local.json'), 'utf8'));
  assert.deepEqual(after, { skillOverrides: { 'apple-design': 'off' }, permissions: { allow: ['Bash(ls)'] } });
  assert.deepEqual(fs.readdirSync(path.join(project, '.claude/agents')), ['code-reviewer.md']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8')).mcpServers, {});
});

test('установщик: глобально — claude mcp add с меткой, бэкап settings.json, удаление', () => {
  const home = tmp('home');
  const bin = fakeClaude(tmp('bin'));
  write(home, '.claude/settings.json', JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://example.test' } }));
  write(home, '.claude.json', JSON.stringify({ mcpServers: { context7: { type: 'stdio', command: 'npx', args: ['-y', '@upstash/context7-mcp'], env: {} } } }));
  const res = install(['--scope', 'user', '--claude-bin', bin], home);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /пропускаю MCP context7/);
  const servers = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers;
  assert.equal(servers['agent-kit'].env.AGENT_KIT, 'managed');
  assert.deepEqual(servers.context7.env, {});
  assert.equal(fs.readdirSync(path.join(home, '.claude/backups')).length, 1);
  const settings = JSON.parse(fs.readFileSync(path.join(home, '.claude/settings.json'), 'utf8'));
  assert.equal(settings.env.ANTHROPIC_BASE_URL, 'https://example.test');
  assert.ok(settings.hooks.Stop && settings.hooks.PostToolUse);
  const un = install(['--scope', 'user', '--claude-bin', bin, '--uninstall'], home);
  assert.equal(un.status, 0, un.stdout + un.stderr);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers), ['context7']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude/settings.json'), 'utf8')), { env: { ANTHROPIC_BASE_URL: 'https://example.test' } });
});

test('rails Antigravity: PostToolUse (edit_file/Path) → PostInvocation → Stop (continue / USER_CANCELED)', () => {
  const root = tmp('agy-rails');
  write(root, 'package.json', '{"name":"x"}');
  write(root, 'PROJECT.md', '---\nprofile: showcase\n---\n');
  write(root, 'src/a.ts', 'export const a = 1;\n');
  // Подменяем node_modules/.bin/biome скриптом, который возвращает ошибку в формате --reporter=github.
  const biomeBin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'biome.cmd' : 'biome');
  write(root, 'node_modules/.bin/biome', '#!/usr/bin/env node\nconsole.log("::error title=lint/style/useConst,file=" + process.cwd() + "/src/a.ts,line=1,endLine=1,col=1,endColumn=5::Unfixable issue");\nprocess.exit(1);\n');
  fs.chmodSync(biomeBin, 0o755);

  const conv = `agy-rails-${process.pid}-${Date.now()}`;
  const stateFile = path.join(os.tmpdir(), 'agent-kit', `rails-${conv}.json`);
  const redReport = { ok: false, failed: ['types'], blocked: [], steps: [{ id: 'types', status: 'fail', label: 'tsc', ms: 1, log: '.logs/check-all/types.log', excerpt: 'error TS2304' }] };
  const greenReport = { ok: true, failed: [], blocked: [], steps: [{ id: 'types', status: 'pass', label: 'tsc', ms: 1 }] };
  const envReport = { ok: false, failed: [], blocked: ['boundaries'], steps: [{ id: 'boundaries', status: 'env', note: 'Node unsupported' }] };

  try {
    assert.deepEqual(postInvocation({ hookEventName: 'PostInvocation', conversationId: conv }), {});
    const pe = postEdit({
      hookEventName: 'PostToolUse',
      conversationId: conv,
      cwd: root,
      toolCall: { name: 'edit_file', args: { Path: path.join(root, 'src/a.ts') } },
    });
    assert.deepEqual(pe, {});

    const pi = postInvocation({ hookEventName: 'PostInvocation', conversationId: conv });
    assert.match(pi.injectSteps[0].systemMessage.systemMessage, /Biome could not auto-fix src\/a\.ts/);
    assert.deepEqual(postInvocation({ hookEventName: 'PostInvocation', conversationId: conv }), {});

    let called = false;
    const canceled = stop({ hookEventName: 'Stop', conversationId: conv, terminationReason: 'USER_CANCELED' }, { checkAllFn: () => { called = true; return redReport; } });
    assert.deepEqual(canceled, {});
    assert.equal(called, false);

    const cont = stop({ hookEventName: 'Stop', conversationId: conv, terminationReason: 'NO_TOOL_CALL', continuationActive: false }, { checkAllFn: () => redReport });
    assert.equal(cont.decision, 'continue');
    assert.match(cont.reason, /check-all is red/);

    const envStop = stop({ hookEventName: 'Stop', conversationId: conv, terminationReason: 'NO_TOOL_CALL', continuationActive: false }, { checkAllFn: () => envReport });
    assert.deepEqual(envStop, {});

    write(root, 'src/b.ts', 'export const b = 2;\n');
    postEdit({ hookEventName: 'PostToolUse', conversationId: conv, toolCall: { name: 'write_file', args: { file_path: path.join(root, 'src/b.ts') } } });
    const greenStop = stop({ hookEventName: 'Stop', conversationId: conv, terminationReason: 'NO_TOOL_CALL' }, { checkAllFn: () => greenReport });
    assert.deepEqual(greenStop, {});
  } finally {
    fs.rmSync(stateFile, { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const installAgy = (args, home) =>
  spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts', 'install.mjs'), 'antigravity', ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: 'utf8',
  });

test('установщик antigravity: user и project плагин, повтор без изменений, удаление, защита чужого плагина', () => {
  const home = tmp('agy-home');
  const first = installAgy(['--scope', 'user'], home);
  assert.equal(first.status, 0, first.stdout + first.stderr);

  const pluginDir = path.join(home, '.gemini', 'config', 'plugins', 'agent-kit');
  const pluginJson = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
  assert.equal(pluginJson.name, 'agent-kit');
  assert.equal(pluginJson.suggestedPrompts.length, 3);

  const mcp = JSON.parse(fs.readFileSync(path.join(pluginDir, 'mcp_config.json'), 'utf8')).mcpServers;
  assert.deepEqual(Object.keys(mcp).sort(), ['agent-kit', 'chrome-devtools', 'context7']);
  for (const srv of Object.values(mcp)) {
    assert.equal(srv.type, undefined);
    assert.equal(srv.variables, undefined);
    assert.equal(srv.env.AGENT_KIT, 'managed');
  }

  const hooks = JSON.parse(fs.readFileSync(path.join(pluginDir, 'hooks.json'), 'utf8'));
  assert.ok(Array.isArray(hooks['agent-kit-router'].SessionStart));
  assert.ok(Array.isArray(hooks['agent-kit-router'].PreInvocation));
  assert.ok(Array.isArray(hooks['agent-kit-rails'].PostToolUse[0].hooks));
  assert.ok(Array.isArray(hooks['agent-kit-rails'].PostInvocation));
  assert.ok(Array.isArray(hooks['agent-kit-rails'].Stop));

  const skills = fs.readdirSync(path.join(pluginDir, 'skills')).sort();
  assert.deepEqual(skills, ['kit-status', 'web']);

  const agents = fs.readdirSync(path.join(pluginDir, 'agents')).filter((f) => f.endsWith('.md')).sort();
  assert.deepEqual(agents, ['code-reviewer.md', 'design-critic.md', 'perf-a11y-auditor.md']);
  const critic = fs.readFileSync(path.join(pluginDir, 'agents', 'design-critic.md'), 'utf8');
  assert.match(critic, /^subagent: true$/m);
  assert.match(critic, /^mainAgent: false$/m);
  assert.doesNotMatch(critic, /disallowedTools/);
  assert.ok(!critic.includes('{kit}') && critic.includes(path.join(KIT_ROOT, 'scripts')));
  const perf = fs.readFileSync(path.join(pluginDir, 'agents', 'perf-a11y-auditor.md'), 'utf8');
  assert.doesNotMatch(perf, /call_mcp_tool/);
  assert.match(perf, /- read_file[\s\S]*- run_command[\s\S]*- manage_task/);

  const second = installAgy(['--scope', 'user'], home);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.match(second.stdout, /изменений нет/);

  const removed = installAgy(['--scope', 'user', '--uninstall'], home);
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.equal(fs.existsSync(pluginDir), false);

  const project = tmp('agy-proj');
  const projRes = installAgy(['--project', project], home);
  assert.equal(projRes.status, 0, projRes.stdout + projRes.stderr);
  assert.ok(fs.existsSync(path.join(project, '.agents', 'plugins', 'agent-kit', 'plugin.json')));

  const foreignHome = tmp('agy-foreign');
  write(foreignHome, '.gemini/config/plugins/agent-kit/plugin.json', '{"name":"foreign"}\n');
  const blocked = installAgy(['--scope', 'user'], foreignHome);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /чужой плагин/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(foreignHome, '.gemini/config/plugins/agent-kit/plugin.json'), 'utf8')).name, 'foreign');
});

const installCodex = (args, home) =>
  spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts', 'install.mjs'), 'codex', ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: 'utf8',
  });

test('установщик codex: user и project, сохранение чужого TOML, повтор без изменений, удаление', () => {
  const home = tmp('codex-home');
  write(
    home,
    '.codex/config.toml',
    'model = "gpt-5"\n\n[mcp_servers.custom]\ncommand = "echo"\nargs = ["hi"]\n\n[mcp_servers.context7]\ncommand = "my-context7"\n',
  );

  const first = installCodex(['--scope', 'user'], home);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /пропускаю MCP context7/);

  const toml = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.match(toml, /model = "gpt-5"/);
  assert.match(toml, /\[mcp_servers\.custom\]/);
  assert.match(toml, /command = "my-context7"/);
  assert.match(toml, /\[features\]\ncodex_hooks = true/);
  assert.match(toml, /\[mcp_servers\.agent-kit\]/);
  assert.match(toml, /\[mcp_servers\.chrome-devtools\]/);

  const agentToml = fs.readFileSync(path.join(home, '.codex', 'agents', 'design-critic.toml'), 'utf8');
  assert.match(agentToml, /sandbox_mode = "read-only"/);
  assert.ok(!agentToml.includes('{kit}'));

  const hooksJson = JSON.parse(fs.readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8'));
  assert.ok(hooksJson.hooks.UserPromptSubmit && hooksJson.hooks.Stop);
  assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', 'web', 'SKILL.md')));
  assert.ok(fs.readdirSync(path.join(home, '.codex', 'backups')).length >= 1);

  const second = installCodex(['--scope', 'user'], home);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.match(second.stdout, /изменений нет/);

  const removed = installCodex(['--scope', 'user', '--uninstall'], home);
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  const tomlAfter = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.doesNotMatch(tomlAfter, /\[mcp_servers\.agent-kit\]/);
  assert.match(tomlAfter, /\[mcp_servers\.custom\]/);
  assert.match(tomlAfter, /command = "my-context7"/);
  assert.equal(fs.existsSync(path.join(home, '.codex', 'agents', 'design-critic.toml')), false);
  assert.equal(fs.existsSync(path.join(home, '.agents', 'skills', 'web')), false);

  const project = tmp('codex-proj');
  const projRes = installCodex(['--project', project], home);
  assert.equal(projRes.status, 0, projRes.stdout + projRes.stderr);
  assert.ok(fs.existsSync(path.join(project, '.codex', 'config.toml')));
  assert.ok(fs.existsSync(path.join(project, '.codex', 'hooks.json')));
  assert.ok(fs.existsSync(path.join(project, '.agents', 'skills', 'web', 'SKILL.md')));
});

const installOpencode = (args, home) =>
  spawnSync(process.execPath, [path.join(KIT_ROOT, 'scripts', 'install.mjs'), 'opencode', ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: 'utf8',
  });

test('установщик opencode: user и project, JSONC, защита чужого MCP/плагина, повтор и удаление', () => {
  const home = tmp('oc-home');
  write(
    home,
    '.config/opencode/opencode.jsonc',
    '{\n  // user comment\n  "theme": "dark",\n  "mcp": {\n    "context7": { "type": "local", "command": ["my-c7"], },\n  },\n}\n',
  );

  const first = installOpencode(['--scope', 'user'], home);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /пропускаю MCP context7/);

  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.config', 'opencode', 'opencode.jsonc'), 'utf8'));
  assert.equal(cfg.theme, 'dark');
  assert.deepEqual(cfg.mcp.context7.command, ['my-c7']);
  assert.equal(cfg.mcp['agent-kit'].type, 'local');
  assert.equal(cfg.mcp['agent-kit'].environment.AGENT_KIT, 'managed');
  assert.ok(fs.existsSync(path.join(home, '.config', 'opencode', 'plugins', 'agent-kit.js')));
  assert.ok(fs.existsSync(path.join(home, '.config', 'opencode', 'skills', 'web', 'SKILL.md')));
  const agentMd = fs.readFileSync(path.join(home, '.config', 'opencode', 'agents', 'design-critic.md'), 'utf8');
  assert.match(agentMd, /^mode: subagent$/m);
  assert.match(agentMd, /^  edit: deny$/m);

  const second = installOpencode(['--scope', 'user'], home);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.match(second.stdout, /изменений нет/);

  const removed = installOpencode(['--scope', 'user', '--uninstall'], home);
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  const cfgAfter = JSON.parse(fs.readFileSync(path.join(home, '.config', 'opencode', 'opencode.jsonc'), 'utf8'));
  assert.equal(cfgAfter.mcp['agent-kit'], undefined);
  assert.deepEqual(cfgAfter.mcp.context7.command, ['my-c7']);
  assert.equal(fs.existsSync(path.join(home, '.config', 'opencode', 'plugins', 'agent-kit.js')), false);

  const project = tmp('oc-proj');
  const projRes = installOpencode(['--project', project], home);
  assert.equal(projRes.status, 0, projRes.stdout + projRes.stderr);
  assert.ok(fs.existsSync(path.join(project, 'opencode.json')));
  assert.ok(fs.existsSync(path.join(project, '.opencode', 'plugins', 'agent-kit.js')));
});
