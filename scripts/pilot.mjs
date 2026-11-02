#!/usr/bin/env node
// pilot — сравнение на одинаковых брифах: Claude Code с китом против «голого» Claude Code со скилом frontend-design.
// Прогон = пустая папка + `claude -p` до конца + одинаковая оценка скриптами кита + report.md со сводкой.
//
//   node scripts/pilot.mjs --dry-run                         план и команды, ничего не запускает
//   node scripts/pilot.mjs --yes [--briefs studio] [--runs 2] [--model sonnet] [--max-budget-usd 8]
//   node scripts/pilot.mjs --evaluate <папка прогона>        переоценить готовый прогон
//   node scripts/pilot.mjs --report <папка пилота>           пересобрать report.md
//
// Изоляция: оба варианта запускаются с --setting-sources project,local (настройки, скилы, агенты, хуки и CLAUDE.md
// из ~/.claude не грузятся) и --strict-mcp-config (MCP только из --mcp-config). env из ~/.claude/settings.json
// (адрес API, токен) передаётся процессу — без него не будет доступа к модели. Автопамять выключена.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ISSUES } from './click-audit.mjs';
import { KIT_ROOT, binaryArch, detectPM, isMain, parseArgs, pmRun, readJson, run, toolchainProblems, whichCommand } from './lib/common.mjs';
import { fetchSource } from './vendor.mjs';

const PILOT_DIR = path.join(KIT_ROOT, 'pilot');
const BRIEFS_DIR = path.join(PILOT_DIR, 'briefs');
const CACHE_DIR = path.join(PILOT_DIR, '.cache');
const SCRIPTS = path.join(KIT_ROOT, 'scripts');
export const VARIANTS = ['kit', 'baseline'];

// Базовый вариант: официальный скил Anthropic frontend-design (тот же текст, что в плагине claude-plugins-official).
const BASELINE_SKILL = {
  repo: 'anthropics/skills',
  commit: 'ca45fc496a3436251f191354091d557da31c15b5',
  license: 'Apache-2.0',
  licenseFile: 'skills/frontend-design/LICENSE.txt',
  skills: [{ name: 'frontend-design', path: 'skills/frontend-design' }],
};

// Файлы для брифов (assets: во frontmatter) — свободные лицензии, закреплённые коммиты и sha256.
const ASSETS = {
  'boombox.glb': {
    url: 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/8f492390ddc7a2ae221a1369ef560589cf8c70fb/Models/BoomBox/glTF-Binary/BoomBox.glb',
    sha256: 'f8b918445ebdd006768232205a62f5182d2208ca57f84c6ccc084943c0bc8f15',
    license: 'CC0-1.0, Microsoft (Khronos glTF-Sample-Assets)',
  },
};

const AUTONOMY = `
---
Это автономный прогон: уточнять не у кого, подтверждения ждать не нужно. Где в брифе нет ответа — выбери разумное значение сам, запиши допущения и продолжай.
Работай в текущей папке — не создавай вложенную папку проекта. Файлы из брифа уже лежат здесь.
Доведи работу до готового результата: production-сборка проходит, сайт запускается и работает, ты сам проверил его в браузере.
В конце коротко: что сделано, как проверено, что осталось.`;

const USAGE = `pilot — кит против базового Claude Code (+ frontend-design) на брифах pilot/briefs/*.md.

  node scripts/pilot.mjs [параметры]

  --briefs a,b            какие брифы (по умолчанию все: ${listBriefs().map((b) => b.id).join(', ') || '—'})
  --variants kit,baseline какие варианты (по умолчанию оба)
  --runs N                прогонов на пару бриф × вариант (по умолчанию 1)
  --out <папка>           куда складывать (по умолчанию ~/agent-kit-pilot)
  --model <имя>           модель для обоих вариантов (по умолчанию model из ~/.claude/settings.json или модель по умолчанию)
  --max-budget-usd N      потолок расходов на прогон (по умолчанию 8)
  --max-turns N           потолок ходов на прогон (по умолчанию 400)
  --timeout-min N         потолок времени на прогон (по умолчанию 120)
  --permission-mode m     режим разрешений (по умолчанию bypassPermissions: прогон без людей, только в своей папке)
  --lh-runs N             запусков Lighthouse на страницу (по умолчанию 3, медиана)
  --claude-bin <путь>     claude CLI (по умолчанию claude из PATH)
  --no-eval               не оценивать после прогона
  --dry-run               показать план и команды
  --yes                   запустить (без него — только план: прогоны тратят деньги)
  --evaluate <папка>      оценить готовый прогон (папка с project/ и meta.json)
  --report <папка>        пересобрать report.md пилота`;

// ---------- Брифы ----------

export function parseBrief(text, id) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const fields = {};
  for (const line of (match?.[1] ?? '').split(/\r?\n/)) {
    const kv = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  const list = (value) => (value ? value.split(',').map((s) => s.trim()).filter(Boolean) : []);
  return {
    id,
    title: fields.title ?? id,
    profile: fields.profile ?? null,
    assets: list(fields.assets),
    pages: list(fields.pages).length ? list(fields.pages) : ['/'],
    text: (match?.[2] ?? text).trim(),
  };
}

export function listBriefs(dir = BRIEFS_DIR) {
  try {
    return fs
      .readdirSync(dir)
      .filter((file) => file.endsWith('.md'))
      .sort()
      .map((file) => parseBrief(fs.readFileSync(path.join(dir, file), 'utf8'), file.slice(0, -3)));
  } catch {
    return [];
  }
}

export const promptFor = (brief) => `${brief.text}\n${AUTONOMY}\n`;

// До трат: Node ниже минимума Astro/Next или pnpm другой архитектуры — прогоны упадут на первой сборке,
// а сравнение кита с baseline потеряет смысл. claude x64 под Rosetta — только предупреждение.
export function preflight(briefs, { claudeBin = 'claude', ...env } = {}) {
  const profiles = [...new Set(briefs.map((brief) => ({ showcase: 'astro', app: 'next' })[brief.profile] ?? brief.profile).filter(Boolean))];
  const problems = toolchainProblems({ ...env, profiles: profiles.length ? profiles : undefined });
  const claudePath = path.isAbsolute(claudeBin) ? claudeBin : whichCommand(claudeBin);
  const claudeArch = env.claudeArch !== undefined ? env.claudeArch : claudePath ? binaryArch(claudePath) : null;
  const arch = env.arch ?? process.arch;
  if (claudeArch && claudeArch !== arch && (env.platform ?? process.platform) === 'darwin') {
    problems.push({ blocking: false, text: `claude собран под ${claudeArch} (Rosetta), а node — под ${arch}: работает медленнее; нативная сборка — curl -fsSL https://claude.ai/install.sh | bash` });
  }
  return problems;
}

// ---------- Подготовка ----------

const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function ensureAsset(name) {
  const asset = ASSETS[name];
  if (!asset) throw new Error(`неизвестный файл брифа ${name} (есть: ${Object.keys(ASSETS).join(', ')})`);
  const file = path.join(CACHE_DIR, 'assets', name);
  if (fs.existsSync(file) && sha256File(file) === asset.sha256) return file;
  const response = await fetch(asset.url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`${asset.url}: HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  const hash = crypto.createHash('sha256').update(data).digest('hex');
  if (hash !== asset.sha256) throw new Error(`${name}: sha256 ${hash}, ждали ${asset.sha256}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

async function ensureBaselineSkill() {
  const dir = path.join(CACHE_DIR, 'skills');
  const target = path.join(dir, 'frontend-design');
  const meta = readJson(path.join(target, '.vendor.json'));
  if (meta?.commit === BASELINE_SKILL.commit && fs.existsSync(path.join(target, 'SKILL.md'))) return target;
  fs.mkdirSync(dir, { recursive: true });
  await fetchSource(BASELINE_SKILL, { dir });
  return target;
}

// Инструменты оценки, которых может не быть в проекте (особенно в базовом варианте): Playwright и axe для click-audit.
const TOOLS_DIR = path.join(CACHE_DIR, 'tools');
const EVAL_TOOLS = { '@playwright/test': '1.64.1', '@axe-core/playwright': '4.14.0' };

export function ensureEvalTools() {
  const installed = Object.entries(EVAL_TOOLS).every(([name, version]) => readJson(path.join(TOOLS_DIR, 'node_modules', name, 'package.json'))?.version === version);
  if (!installed) {
    fs.mkdirSync(TOOLS_DIR, { recursive: true });
    fs.writeFileSync(path.join(TOOLS_DIR, 'package.json'), `${JSON.stringify({ name: 'agent-kit-pilot-tools', private: true }, null, 2)}\n`);
    const res = run('npm', ['install', '--no-audit', '--no-fund', '--save-exact', ...Object.entries(EVAL_TOOLS).map(([n, v]) => `${n}@${v}`)], { cwd: TOOLS_DIR, timeout: 600000 });
    if (res.code !== 0) throw new Error(`npm install инструментов оценки: ${(res.stderr || res.error || '').slice(-600)}`);
  }
  const browsers = run(process.execPath, [path.join(TOOLS_DIR, 'node_modules', '@playwright', 'test', 'cli.js'), 'install', 'chromium'], { cwd: TOOLS_DIR, timeout: 900000 });
  if (browsers.code !== 0) throw new Error(`playwright install chromium: ${(browsers.stderr || browsers.error || '').slice(-600)}`);
  return TOOLS_DIR;
}

// env из ~/.claude/settings.json: адрес API, токен, модель — то, без чего claude не достучится до модели.
export function userSettings(home = os.homedir()) {
  const settings = readJson(path.join(home, '.claude', 'settings.json'), {}) ?? {};
  const env = Object.fromEntries(Object.entries(settings.env ?? {}).filter(([, value]) => typeof value === 'string'));
  return { env, model: typeof settings.model === 'string' ? settings.model : null, apiKeyHelper: settings.apiKeyHelper ?? null };
}

export function claudeArgs(variant, project, prompt, opts) {
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--setting-sources', 'project,local'];
  args.push('--permission-mode', opts.permissionMode, '--max-turns', String(opts.maxTurns), '--max-budget-usd', String(opts.budget));
  args.push('--strict-mcp-config');
  if (variant === 'kit') args.push('--mcp-config', path.join(project, '.mcp.json'));
  if (opts.model) args.push('--model', opts.model);
  if (opts.apiKeyHelper) args.push('--settings', JSON.stringify({ apiKeyHelper: opts.apiKeyHelper }));
  return args;
}

// Команда для печати: apiKeyHelper — команда с ключом, в вывод и логи она не попадает.
export function displayArgs(args) {
  return args.map((arg, i) => (args[i - 1] === '--settings' ? `'{"apiKeyHelper":"<из ~/.claude/settings.json>"}'` : /\s/.test(arg) ? JSON.stringify(arg) : arg)).join(' ');
}

async function prepare(runDir, brief, variant) {
  const project = path.join(runDir, 'project');
  fs.mkdirSync(project, { recursive: true });
  run('git', ['init', '-b', 'main'], { cwd: project, timeout: 20000 });
  for (const name of brief.assets) {
    fs.mkdirSync(path.join(project, 'assets'), { recursive: true });
    fs.copyFileSync(await ensureAsset(name), path.join(project, 'assets', name));
  }
  if (variant === 'kit') {
    const result = run(process.execPath, [path.join(SCRIPTS, 'install.mjs'), 'claude-code', '--project', project], { timeout: 60000 });
    fs.writeFileSync(path.join(runDir, 'install.log'), `${result.stdout}${result.stderr}`);
    if (result.code !== 0) throw new Error(`install.mjs: код ${result.code}, см. install.log`);
  } else {
    fs.cpSync(await ensureBaselineSkill(), path.join(project, '.claude', 'skills', 'frontend-design'), { recursive: true });
  }
  return project;
}

// ---------- Прогон claude ----------

function runClaude(runDir, project, args, env, opts) {
  return new Promise((resolve) => {
    const started = Date.now();
    const out = fs.createWriteStream(path.join(runDir, 'stream.jsonl'));
    const err = fs.createWriteStream(path.join(runDir, 'stderr.log'));
    const child = spawn(opts.claudeBin, args, { cwd: project, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let tools = 0;
    let buffer = '';
    let timedOut = false;
    child.stdout.on('data', (chunk) => {
      out.write(chunk);
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const uses = (line.match(/"type":"tool_use"/g) ?? []).length;
        if (uses && Math.floor((tools + uses) / 25) > Math.floor(tools / 25)) {
          console.log(`  … ${Math.round((Date.now() - started) / 60000)} мин, вызовов инструментов: ${tools + uses}`);
        }
        tools += uses;
      }
    });
    child.stderr.pipe(err);
    const kill = (signal) => {
      try {
        if (process.platform === 'win32') child.kill(signal);
        else process.kill(-child.pid, signal);
      } catch {
        // уже завершился
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill('SIGTERM');
      setTimeout(() => kill('SIGKILL'), 10000).unref();
    }, opts.timeoutMin * 60000);
    const finish = (code, error) => {
      clearTimeout(timer);
      out.end();
      err.end();
      resolve({ code, error: error?.message ?? null, timedOut, ms: Date.now() - started });
    };
    child.once('error', (error) => finish(null, error));
    child.once('exit', (code) => finish(code, null));
  });
}

// Метрики из stream-json: событие init, вызовы инструментов, скилов и субагентов, итоговое событие result.
export function parseStream(text) {
  const stats = { init: null, result: null, tools: {}, skills: {}, subagents: {}, assistantMessages: 0, parseErrors: 0 };
  const bump = (map, key) => (map[key] = (map[key] ?? 0) + 1);
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      stats.parseErrors += 1;
      continue;
    }
    if (event.type === 'system' && event.subtype === 'init') {
      stats.init = {
        model: event.model ?? null,
        version: event.claude_code_version ?? null,
        permissionMode: event.permissionMode ?? null,
        tools: Array.isArray(event.tools) ? event.tools.length : null,
        mcp: (event.mcp_servers ?? []).map((s) => `${s.name}:${s.status}`),
        skills: Array.isArray(event.skills) ? event.skills.map((s) => (typeof s === 'string' ? s : s.name)) : null,
        agents: Array.isArray(event.agents) ? event.agents.map((a) => (typeof a === 'string' ? a : a.name)) : null,
      };
    } else if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
      stats.assistantMessages += 1;
      for (const block of event.message.content) {
        if (block.type !== 'tool_use') continue;
        bump(stats.tools, block.name);
        if (block.name === 'Skill') bump(stats.skills, block.input?.skill ?? block.input?.command ?? block.input?.name ?? '?');
        if (block.name === 'Task' || block.name === 'Agent') bump(stats.subagents, block.input?.subagent_type ?? 'general-purpose');
      }
    } else if (event.type === 'result') {
      stats.result = {
        subtype: event.subtype ?? null,
        isError: Boolean(event.is_error),
        durationMs: event.duration_ms ?? null,
        apiMs: event.duration_api_ms ?? null,
        turns: event.num_turns ?? null,
        costUsd: event.total_cost_usd ?? null,
        usage: event.usage ?? null,
        text: typeof event.result === 'string' ? event.result.slice(0, 3000) : null,
      };
    }
  }
  return stats;
}

// ---------- Оценка ----------

// Корень сайта: папка прогона или единственная вложенная папка с package.json (если агент всё же её создал).
export function locateRoot(project) {
  if (fs.existsSync(path.join(project, 'package.json'))) return project;
  const found = [];
  const walk = (dir, depth) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (fs.existsSync(path.join(full, 'package.json'))) found.push(full);
      else if (depth < 2) walk(full, depth + 1);
    }
  };
  walk(project, 1);
  return found.length === 1 ? found[0] : null;
}

const lastJson = (text) => {
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
};

export function summarizeClick(report) {
  const counts = { errors: 0, warnings: 0, kinds: {} };
  for (const page of report?.pages ?? []) {
    for (const issue of page.issues ?? []) {
      const severity = ISSUES[issue.id]?.severity === 'error' ? 'errors' : 'warnings';
      counts[severity] += 1;
      counts.kinds[issue.id] = (counts.kinds[issue.id] ?? 0) + 1;
    }
  }
  return counts;
}

export function summarizeLighthouse(report) {
  const pages = report?.pages ?? [];
  if (!pages.length) return null;
  const min = (pick) => Math.min(...pages.map(pick).map((v) => (v === null || v === undefined ? Number.POSITIVE_INFINITY : v)));
  const max = (pick) => Math.max(...pages.map(pick).map((v) => v ?? 0));
  const score = (id) => {
    const value = min((p) => p.summary?.scores?.[id]);
    return Number.isFinite(value) ? Math.round(value * 100) : null;
  };
  return {
    ok: Boolean(report.ok),
    performance: score('performance'),
    accessibility: score('accessibility'),
    bestPractices: score('best-practices'),
    seo: score('seo'),
    lcpS: Math.round(max((p) => p.summary?.lcp) / 100) / 10,
    cls: Math.round(max((p) => p.summary?.cls) * 1000) / 1000,
    tbtMs: Math.round(max((p) => p.summary?.tbt)),
    jsKb: Math.round(max((p) => p.summary?.jsBytes) / 1024),
  };
}

export async function evaluate(runDir, brief, { lhRuns = 3, log = console.log } = {}) {
  const project = path.join(runDir, 'project');
  const root = fs.existsSync(project) ? locateRoot(project) : null;
  const result = { date: new Date().toISOString(), root: root ? path.relative(runDir, root) || '.' : null, steps: {} };
  const save = () => fs.writeFileSync(path.join(runDir, 'eval.json'), `${JSON.stringify(result, null, 2)}\n`);
  if (!root) {
    result.error = 'нет package.json в папке прогона';
    save();
    return result;
  }
  const evalDir = path.join(runDir, 'eval');
  fs.mkdirSync(evalDir, { recursive: true });
  const pm = detectPM(root);
  const step = (id, cmd, args, timeoutMin) => {
    log(`  · оценка: ${id}`);
    const res = run(cmd, args, { cwd: root, timeout: timeoutMin * 60000, env: { CI: '1', ...(fs.existsSync(path.join(TOOLS_DIR, 'node_modules')) ? { AGENT_KIT_TOOLS: TOOLS_DIR } : {}) } });
    fs.writeFileSync(path.join(evalDir, `${id}.log`), `$ ${cmd} ${args.join(' ')}\n\n${res.stdout}\n${res.stderr}`);
    return res;
  };
  if (!fs.existsSync(path.join(root, 'node_modules'))) {
    const res = step('install', pm, ['install'], 20);
    result.steps.install = { ok: res.code === 0, secs: Math.round(res.ms / 1000) };
  }
  const [buildCmd, buildArgs] = pmRun(pm, 'build');
  const build = step('build', buildCmd, buildArgs, 20);
  result.steps.build = { ok: build.code === 0, secs: Math.round(build.ms / 1000) };

  const checkAll = step('check-all', process.execPath, [path.join(SCRIPTS, 'check-all.mjs'), '--project', root, '--full', '--json'], 30);
  const checkReport = lastJson(checkAll.stdout);
  result.steps.checkAll = checkReport
    ? { ok: Boolean(checkReport.ok), steps: Object.fromEntries((checkReport.steps ?? []).map((s) => [s.id, s.status])) }
    : { ok: false, error: `код ${checkAll.code}` };

  const slop = step('slop-lint', process.execPath, [path.join(SCRIPTS, 'slop-lint.mjs'), '--project', root, '--json'], 5);
  const slopReport = lastJson(slop.stdout);
  if (slopReport) {
    const rules = {};
    for (const finding of slopReport.findings ?? []) rules[finding.rule] = (rules[finding.rule] ?? 0) + 1;
    result.steps.slop = { errors: slopReport.errors, warnings: slopReport.warnings, rules };
  } else result.steps.slop = { error: `код ${slop.code}` };

  const pages = brief?.pages?.length ? brief.pages : ['/'];
  if (build.code === 0) {
    const click = step('click-audit', process.execPath, [path.join(SCRIPTS, 'click-audit.mjs'), '--project', root, '--serve', 'preview', '--pages', pages.join(','), '--json'], 20);
    const clickReport = lastJson(click.stdout);
    result.steps.click = clickReport ? summarizeClick(clickReport) : { error: `код ${click.code}` };
    const shotsDir = path.join(root, '.logs', 'click-audit');
    if (fs.existsSync(shotsDir)) {
      fs.mkdirSync(path.join(runDir, 'shots'), { recursive: true });
      for (const file of fs.readdirSync(shotsDir).filter((f) => f.endsWith('.png'))) fs.copyFileSync(path.join(shotsDir, file), path.join(runDir, 'shots', file));
    }
    const lh = step('lighthouse', process.execPath, [path.join(SCRIPTS, 'lighthouse.mjs'), '--project', root, '--pages', pages.join(','), '--runs', String(lhRuns), '--json'], 40);
    const lhReport = lastJson(lh.stdout);
    result.steps.lighthouse = lhReport ? summarizeLighthouse(lhReport) : { error: `код ${lh.code}` };
  } else {
    result.steps.click = { error: 'сборка не прошла' };
    result.steps.lighthouse = { error: 'сборка не прошла' };
  }
  save();
  return result;
}

// ---------- Отчёт ----------

const fmt = {
  usd: (v) => (typeof v === 'number' ? `$${v.toFixed(2)}` : '—'),
  min: (ms) => (typeof ms === 'number' ? `${(ms / 60000).toFixed(1)}` : '—'),
  num: (v) => (v === null || v === undefined || Number.isNaN(v) ? '—' : String(v)),
  ok: (v) => (v === undefined ? '—' : v ? '✓' : '✗'),
};

export function collectRuns(pilotDir) {
  return fs
    .readdirSync(pilotDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(pilotDir, entry.name, 'meta.json')))
    .map((entry) => {
      const dir = path.join(pilotDir, entry.name);
      return { dir, name: entry.name, meta: readJson(path.join(dir, 'meta.json'), {}), evaluation: readJson(path.join(dir, 'eval.json'), null) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function rowFor(runInfo) {
  const { meta, evaluation: ev } = runInfo;
  const s = meta.stats ?? {};
  const r = s.result ?? {};
  const usage = r.usage ?? {};
  const checks = Object.values(ev?.steps?.checkAll?.steps ?? {});
  const lh = ev?.steps?.lighthouse ?? {};
  const click = ev?.steps?.click ?? {};
  const slop = ev?.steps?.slop ?? {};
  return {
    run: runInfo.name,
    brief: meta.brief,
    variant: meta.variant,
    status: meta.process?.timedOut ? 'timeout' : (r.subtype ?? (meta.process ? `exit ${meta.process.code}` : '—')),
    cost: r.costUsd ?? null,
    minutes: r.durationMs ?? meta.process?.ms ?? null,
    turns: r.turns ?? null,
    tokensIn: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) || null,
    tokensOut: usage.output_tokens ?? null,
    build: ev?.steps?.build?.ok,
    checks: checks.length ? `${checks.filter((x) => x === 'pass').length}/${checks.filter((x) => x === 'fail').length}/${checks.filter((x) => x !== 'pass' && x !== 'fail').length}` : '—',
    slop: slop.errors === undefined ? '—' : `${slop.errors}/${slop.warnings}`,
    click: click.errors === undefined ? '—' : `${click.errors}/${click.warnings}`,
    lh: lh.performance === undefined ? '—' : `${fmt.num(lh.performance)}/${fmt.num(lh.accessibility)}/${fmt.num(lh.bestPractices)}/${fmt.num(lh.seo)}`,
    lcp: lh.lcpS ?? null,
    cls: lh.cls ?? null,
    js: lh.jsKb ?? null,
    skills: Object.keys(s.skills ?? {}).join(', ') || '—',
    subagents: Object.keys(s.subagents ?? {}).join(', ') || '—',
  };
}

export function buildReport(pilotDir) {
  const runs = collectRuns(pilotDir);
  const rows = runs.map(rowFor);
  const lines = [
    `# Пилот agent-kit — ${path.basename(pilotDir)}`,
    '',
    'Варианты: **kit** — Claude Code с китом (проектная установка); **baseline** — Claude Code со скилом frontend-design. Оба: `--setting-sources project,local`, `--strict-mcp-config`, одинаковые брифы и потолки.',
    'Колонки: проверки check-all — пройдено/упало/пропущено; slop и click — ошибки/предупреждения; Lighthouse — производительность/доступность/практики/SEO (худшая страница, мобильный); LCP, CLS, JS — худшая страница.',
    '',
    '| Прогон | Статус | Цена | Мин | Ходы | Токены вх/вых | Сборка | check-all | slop | click | Lighthouse | LCP, с | CLS | JS, КБ | Скилы | Субагенты |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) =>
      `| ${r.run} | ${r.status} | ${fmt.usd(r.cost)} | ${fmt.min(r.minutes)} | ${fmt.num(r.turns)} | ${fmt.num(r.tokensIn)}/${fmt.num(r.tokensOut)} | ${fmt.ok(r.build)} | ${r.checks} | ${r.slop} | ${r.click} | ${r.lh} | ${fmt.num(r.lcp)} | ${fmt.num(r.cls)} | ${fmt.num(r.js)} | ${r.skills} | ${r.subagents} |`,
    ),
    '',
    '## Средние по вариантам',
    '',
    '| Вариант | Прогонов | Сборка прошла | Цена | Мин | Lighthouse perf | a11y | slop ошибок | click ошибок |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  const mean = (values) => {
    const list = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
    return list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
  };
  for (const variant of VARIANTS) {
    const subset = runs.filter((r) => r.meta.variant === variant);
    if (!subset.length) continue;
    const ev = subset.map((r) => r.evaluation?.steps ?? {});
    const built = ev.filter((e) => e.build?.ok).length;
    const m = (values, digits = 0) => {
      const value = mean(values);
      return value === null ? '—' : value.toFixed(digits);
    };
    lines.push(
      `| ${variant} | ${subset.length} | ${built}/${subset.length} | ${m(subset.map((r) => r.meta.stats?.result?.costUsd), 2)} | ${m(subset.map((r) => (r.meta.stats?.result?.durationMs ?? r.meta.process?.ms ?? NaN) / 60000), 1)} | ${m(ev.map((e) => e.lighthouse?.performance))} | ${m(ev.map((e) => e.lighthouse?.accessibility))} | ${m(ev.map((e) => e.slop?.errors), 1)} | ${m(ev.map((e) => e.click?.errors), 1)} |`,
    );
  }
  lines.push('', '## Скриншоты', '');
  for (const r of runs) {
    const shots = fs.existsSync(path.join(r.dir, 'shots')) ? fs.readdirSync(path.join(r.dir, 'shots')).filter((f) => !f.includes('-fold')).sort() : [];
    lines.push(`- ${r.name}: ${shots.length ? shots.map((f) => `[${f}](${r.name}/shots/${f})`).join(', ') : '—'}`);
  }
  lines.push('', 'Сравнивать дизайн глазами: открыть скриншоты 375 и 1440 попарно (kit / baseline одного брифа). Логи прогона: stream.jsonl, оценки: eval/*.log.');
  const text = `${lines.join('\n')}\n`;
  fs.writeFileSync(path.join(pilotDir, 'report.md'), text);
  fs.writeFileSync(path.join(pilotDir, 'report.json'), `${JSON.stringify(rows, null, 2)}\n`);
  return { rows, text };
}

// ---------- Запуск ----------

async function main() {
  const opts = parseArgs(
    process.argv.slice(2),
    {
      briefs: 'list', variants: 'list', runs: 'number', out: 'string', model: 'string', 'max-budget-usd': 'number', 'max-turns': 'number',
      'timeout-min': 'number', 'permission-mode': 'string', 'lh-runs': 'number', 'claude-bin': 'string', 'no-eval': 'bool', 'dry-run': 'bool',
      yes: 'bool', evaluate: 'string', report: 'string',
    },
    USAGE,
  );
  if (opts.help) return console.log(USAGE);
  const all = listBriefs();
  if (opts.report) {
    const { text } = buildReport(path.resolve(opts.report));
    return console.log(text);
  }
  if (opts.evaluate) {
    const runDir = path.resolve(opts.evaluate);
    const meta = readJson(path.join(runDir, 'meta.json'), {});
    const brief = all.find((b) => b.id === meta.brief) ?? { pages: ['/'] };
    ensureEvalTools();
    const result = await evaluate(runDir, brief, { lhRuns: opts['lh-runs'] ?? 3 });
    console.log(JSON.stringify(result, null, 2));
    if (fs.existsSync(path.join(runDir, '..', 'report.md')) || meta.brief) buildReport(path.dirname(runDir));
    return;
  }
  const briefs = opts.briefs.length ? opts.briefs.map((id) => all.find((b) => b.id === id) ?? fail(`нет брифа ${id} (есть: ${all.map((b) => b.id).join(', ')})`)) : all;
  const variants = opts.variants.length ? opts.variants : VARIANTS;
  for (const v of variants) if (!VARIANTS.includes(v)) fail(`вариант ${v}: kit или baseline`);
  const user = userSettings();
  const settings = {
    budget: opts['max-budget-usd'] ?? 8,
    maxTurns: opts['max-turns'] ?? 400,
    timeoutMin: opts['timeout-min'] ?? 120,
    permissionMode: opts['permission-mode'] ?? 'bypassPermissions',
    model: opts.model ?? user.model,
    apiKeyHelper: user.apiKeyHelper,
    claudeBin: opts['claude-bin'] ?? 'claude',
  };
  const runsPer = Math.max(1, opts.runs ?? 1);
  const plan = [];
  for (const brief of briefs) for (let n = 1; n <= runsPer; n += 1) for (const variant of variants) plan.push({ brief, variant, n });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const pilotDir = path.resolve(opts.out ?? path.join(os.homedir(), 'agent-kit-pilot'), stamp);
  const version = run(settings.claudeBin, ['--version'], { timeout: 30000 });
  console.log(`Пилот: ${plan.length} прогонов (${briefs.map((b) => b.id).join(', ')} × ${variants.join(', ')} × ${runsPer}) → ${pilotDir}`);
  console.log(`claude: ${version.code === 0 ? version.stdout.trim() : `не запускается (${settings.claudeBin})`} · модель: ${settings.model ?? 'по умолчанию'} · потолок на прогон: $${settings.budget}, ${settings.maxTurns} ходов, ${settings.timeoutMin} мин · всего не больше $${(settings.budget * plan.length).toFixed(0)}`);
  console.log(`env из ~/.claude/settings.json: ${Object.keys(user.env).join(', ') || 'нет'}${settings.apiKeyHelper ? ' · apiKeyHelper' : ''}`);
  const problems = preflight(briefs, { claudeBin: settings.claudeBin });
  for (const problem of problems) console.log(`${problem.blocking ? '✗' : '!'} окружение: ${problem.text}`);
  const blocked = problems.some((problem) => problem.blocking);
  if (blocked) console.log(`Node этого запуска: ${process.execPath} (${process.version}, ${process.arch}). С nvm: nvm use 24 в этом терминале и снова pilot.mjs.`);
  if (opts['dry-run'] || !opts.yes) {
    const sample = plan[0];
    if (sample) {
      const args = claudeArgs(sample.variant, '<run>/project', '<бриф + правила автономного прогона>', settings);
      console.log(`\nКоманда (пример): ${settings.claudeBin} ${displayArgs(args)}`);
    }
    for (const item of plan) console.log(`  ${item.brief.id}__${item.variant}__${item.n}`);
    if (!opts['dry-run']) console.log('\nПрогоны тратят деньги. Запуск: добавьте --yes.');
    return;
  }
  if (version.code !== 0) fail(`claude не запускается: ${version.stderr || version.error || version.code}`);
  if (blocked) fail('окружение не подходит (см. ✗ выше) — прогоны не запущены, деньги не потрачены');
  if (!opts['no-eval']) {
    console.log('Инструменты оценки (Playwright, axe) → pilot/.cache/tools …');
    try {
      ensureEvalTools();
    } catch (error) {
      fail(error.message);
    }
  }
  fs.mkdirSync(pilotDir, { recursive: true });
  for (const [index, item] of plan.entries()) {
    const name = `${item.brief.id}__${item.variant}__${item.n}`;
    const runDir = path.join(pilotDir, name);
    fs.mkdirSync(runDir, { recursive: true });
    console.log(`\n[${index + 1}/${plan.length}] ${name}`);
    const meta = { brief: item.brief.id, variant: item.variant, n: item.n, claude: version.stdout.trim(), settings: { ...settings, apiKeyHelper: Boolean(settings.apiKeyHelper) }, started: new Date().toISOString() };
    try {
      const project = await prepare(runDir, item.brief, item.variant);
      const prompt = promptFor(item.brief);
      fs.writeFileSync(path.join(runDir, 'prompt.md'), prompt);
      const env = { ...process.env, ...user.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
      meta.process = await runClaude(runDir, project, claudeArgs(item.variant, project, prompt, settings), env, settings);
      meta.stats = parseStream(fs.readFileSync(path.join(runDir, 'stream.jsonl'), 'utf8'));
      const r = meta.stats.result;
      console.log(`  ${r ? `${r.subtype} · ${fmt.usd(r.costUsd)} · ${fmt.min(r.durationMs)} мин · ходов ${r.turns}` : `нет итогового события (код ${meta.process.code}${meta.process.timedOut ? ', таймаут' : ''}) — см. stderr.log`}`);
    } catch (error) {
      meta.error = error.message;
      console.error(`  ✗ ${error.message}`);
    }
    meta.finished = new Date().toISOString();
    fs.writeFileSync(path.join(runDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
    if (!opts['no-eval'] && !meta.error) await evaluate(runDir, item.brief, { lhRuns: opts['lh-runs'] ?? 3 });
    buildReport(pilotDir);
  }
  console.log(`\nОтчёт: ${path.join(pilotDir, 'report.md')}`);
}

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(2);
}

if (isMain(import.meta.url)) main();
