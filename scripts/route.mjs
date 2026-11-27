#!/usr/bin/env node
// Маршрутизатор agent-kit — хуки Claude Code UserPromptSubmit и SessionStart.
// До того как модель начнёт работу, выбирает пресет задачи из skills/web/catalog.json и добавляет 2–5 строк
// контекста: какие модули прочитать, какие внешние скилы позвать, что не трогать и какие проверки означают «готово».
// После /clear и сжатия контекста возвращает план из PROJECT.md.
//
//   хук:    node scripts/route.mjs            (JSON хука приходит в stdin)
//   отладка: node scripts/route.mjs --explain "добавь секцию с ценами" [--project <папка>] [--files a.glb,b.ts]
//
// Запрос никогда не блокируется: при любой ошибке скрипт молча завершается с кодом 0 и пишет ошибку в журнал.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_DIR = path.join(KIT_ROOT, 'skills', 'web');
const CATALOG_FILE = path.join(WEB_DIR, 'catalog.json');
const LOG_FILE = path.join(KIT_ROOT, '.logs', 'route.jsonl');
const VENDOR_LOCK = path.join(KIT_ROOT, 'vendor', 'vendor.lock.json');
const VENDOR_DIR = path.join(KIT_ROOT, 'vendor', 'skills');
const AGENTS_DIR = path.join(KIT_ROOT, 'agents');
const TOOL_SCRIPTS = ['check-all', 'slop-lint', 'click-audit', 'lighthouse', 'optimize-3d', 'scaffold'];
const STATE_DIR = path.join(os.tmpdir(), 'agent-kit');
const LOG_LIMIT = 1024 * 1024;

const PROFILES = { showcase: 'astro', astro: 'astro', 'витрина': 'astro', app: 'next', next: 'next', nextjs: 'next', 'приложение': 'next' };
const PROFILE_LABEL = { astro: 'showcase (Astro)', next: 'app (Next.js)' };
const WEB_MARKERS = ['package.json', 'astro.config.mjs', 'astro.config.ts', 'next.config.ts', 'next.config.mjs', 'next.config.js'];

// ---------- Текст и триггеры ----------

export function tokenize(text) {
  return String(text ?? '').toLowerCase().replaceAll('ё', 'е').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

// Слово триггера — основа: совпадает с началом слова запроса. Слова короче 4 букв совпадают только целиком.
// «слово*» — префикс для короткой основы, «=слово» — только целиком.
export function compileTrigger(trigger) {
  const parts = [];
  for (const raw of String(trigger).trim().split(/\s+/)) {
    const exact = raw.startsWith('=');
    const prefix = raw.endsWith('*');
    const words = tokenize(raw);
    words.forEach((word, i) => {
      const last = i === words.length - 1;
      parts.push({ word, exact: exact || (!(prefix && last) && word.length < 4) });
    });
  }
  return parts;
}

const wordMatches = (token, part) => (part.exact ? token === part.word : token.startsWith(part.word));

// Слова триггера идут по порядку; между ними допускается до gap других слов.
export function matchTrigger(tokens, parts, gap = 2) {
  if (!parts.length) return false;
  for (let i = 0; i < tokens.length; i += 1) {
    if (!wordMatches(tokens[i], parts[0])) continue;
    let pos = i;
    let ok = true;
    for (let k = 1; k < parts.length && ok; k += 1) {
      ok = false;
      for (let j = pos + 1; j < tokens.length && j <= pos + 1 + gap; j += 1) {
        if (wordMatches(tokens[j], parts[k])) {
          pos = j;
          ok = true;
          break;
        }
      }
    }
    if (ok) return true;
  }
  return false;
}

const triggerList = (triggers) => [...new Set(Array.isArray(triggers) ? triggers : Object.values(triggers ?? {}).flat())];

function scoreTriggers(tokens, triggers, gap) {
  let score = 0;
  const matched = [];
  for (const trigger of triggerList(triggers)) {
    const parts = compileTrigger(trigger);
    if (matchTrigger(tokens, parts, gap)) {
      score += parts.length;
      matched.push(trigger);
    }
  }
  return { score, matched };
}

// ---------- Файлы ----------

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      re += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

export function fileMatches(file, globs = []) {
  const posix = String(file).replaceAll('\\', '/');
  const base = posix.split('/').pop();
  return globs.some((glob) => globToRegExp(glob).test(glob.includes('/') ? posix : base));
}

function changedFiles(root) {
  const result = spawnSync('git', ['-c', 'core.quotepath=off', 'status', '--porcelain'], { cwd: root, encoding: 'utf8', timeout: 1500 });
  if (result.status !== 0 || !result.stdout) return [];
  return result.stdout
    .split('\n')
    .filter(Boolean)
    .slice(0, 500)
    .map((line) => line.slice(3).split(' -> ').pop().replace(/^"|"$/g, ''));
}

// ---------- PROJECT.md ----------

// Корень проекта: ближайшая папка с PROJECT.md, иначе корень git-репозитория, иначе стартовая папка.
// Выше домашней папки и выше корня репозитория не поднимаемся.
export function findProject(start) {
  const home = os.homedir();
  const begin = path.resolve(start || process.cwd());
  const hasWebMarker = (dir) => WEB_MARKERS.some((name) => fs.existsSync(path.join(dir, name)));
  let dir = begin;
  let webRoot = null;
  for (let depth = 0; depth < 8 && dir !== home; depth += 1) {
    const file = path.join(dir, 'PROJECT.md');
    if (fs.existsSync(file)) return { root: dir, file, web: true };
    if (!webRoot && hasWebMarker(dir)) webRoot = dir;
    if (fs.existsSync(path.join(dir, '.git'))) return { root: webRoot ?? dir, file: null, web: Boolean(webRoot) };
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { root: begin, file: null, web: begin !== home && hasWebMarker(begin) };
}

export function parseProject(text) {
  const meta = {};
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (front) {
    for (const line of front[1].split(/\r?\n/)) {
      const kv = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(line.replace(/\s+#.*$/, ''));
      if (kv) meta[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, '');
    }
  }
  const yes = (value) => /^(yes|true|да|y|1)$/i.test(value ?? '');
  const level = /([0-4])/.exec(meta.motion ?? '');
  const now = [];
  let inNow = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^##\s/.test(line)) {
      inNow = /^##\s+(now|сейчас|next|дальше)\b/i.test(line);
      continue;
    }
    if (inNow && line.trim()) now.push(line);
  }
  return {
    exists: true,
    profile: PROFILES[(meta.profile ?? '').toLowerCase()] ?? null,
    stage: meta.stage || null,
    motion: level ? Number(level[1]) : null,
    threeD: yes(meta['3d']),
    backend: yes(meta.backend),
    direction: meta.direction || null,
    now: now.join('\n'),
  };
}

// ---------- Решение ----------

function pickRecipe(tokens, pick, motion, gap) {
  let best = null;
  for (const [id, triggers] of Object.entries(pick ?? {})) {
    const { score } = scoreTriggers(tokens, triggers, gap);
    if (score > 0 && (!best || score > best.score)) best = { id, score };
  }
  if (best) return best.id;
  return { 2: 'motion/transitions', 3: 'motion/scroll-story', 4: 'motion/scroll-story' }[motion] ?? 'motion/micro';
}

function resolveModules(entries, ctx, recipe, notes) {
  const out = [];
  for (const entry of entries ?? []) {
    const [raw, condition] = entry.split('?');
    if (condition) {
      const need = Number(/\d/.exec(condition)?.[0] ?? 0);
      if ((ctx.project.motion ?? 1) < need) continue;
    }
    if (raw.includes('{profile}') && !ctx.project.profile) {
      if (ctx.project.exists) notes.add('Profile is not set in PROJECT.md: choose showcase (Astro) or app (Next.js) before stack-specific work.');
      continue;
    }
    out.push(raw.replace('{profile}', ctx.project.profile ?? '').replace('{motion}', recipe ?? 'motion/micro'));
  }
  return out;
}

export function decide(prompt, ctx, catalog) {
  const scoring = { minScore: 1, confidentScore: 2, gap: 2, fileBoost: 0.5, maxModules: 4, existingProjectPenalty: {}, ...catalog.scoring };
  const tokens = tokenize(prompt);
  const results = catalog.presets.map((preset, order) => {
    let { score, matched } = scoreTriggers(tokens, preset.triggers, scoring.gap);
    if (score > 0 && preset.files && ctx.files.some((file) => fileMatches(file, preset.files))) {
      score += scoring.fileBoost;
      matched = [...matched, '(changed files)'];
    }
    if (score > 0 && ctx.project.exists) score -= scoring.existingProjectPenalty[preset.id] ?? 0;
    return { preset, order, score, matched };
  });
  const eligible = results.filter((r) => r.score >= scoring.minScore && (ctx.web || r.preset.id === 'new-site'));
  eligible.sort((a, b) => b.score - a.score || (b.preset.priority ?? 0) - (a.preset.priority ?? 0) || a.order - b.order);
  const scores = Object.fromEntries(results.filter((r) => r.score > 0).map((r) => [r.preset.id, r.score]));
  if (!eligible.length) return { presets: [], confidence: 'none', scores, modules: [], checks: [], notes: [], skip: '' };

  const primary = eligible[0];
  const combine = primary.preset.combine ?? [];
  const notes = new Set();
  // «Главный» пресет (новый сайт без PROJECT.md) поглощает остальные: они становятся подсказками для брифа.
  const dominant = primary.preset.dominant && !ctx.project.exists;
  const secondary = dominant ? null : eligible.slice(1).find((r) => combine.includes(r.preset.id) && r.score >= primary.score / 2);
  const rival = dominant ? null : eligible.slice(1).find((r) => r !== secondary && r.score >= primary.score);
  const confidence = primary.score >= scoring.confidentScore && !rival ? 'high' : 'low';
  const chosen = secondary ? [primary, secondary] : [primary];
  const aspects = dominant ? results.filter((r) => r !== primary && r.score >= scoring.minScore).map((r) => r.preset.id) : [];
  if (aspects.length) notes.add(`Also mentioned: ${aspects.join(', ')} — capture it in the brief and PROJECT.md levels.`);

  const modules = [];
  const checks = [];
  const presets = [];
  for (const r of chosen) {
    const recipe = r.preset.pick ? pickRecipe(tokens, r.preset.pick, ctx.project.motion, scoring.gap) : null;
    presets.push({ id: r.preset.id, score: r.score, matched: r.matched, recipe });
    for (const id of resolveModules(r.preset.load, ctx, recipe, notes)) if (!modules.includes(id)) modules.push(id);
    for (const check of r.preset.checks ?? []) if (!checks.includes(check)) checks.push(check);
    const note = !ctx.project.exists && r.preset.noteNoProject ? r.preset.noteNoProject : r.preset.note;
    if (note) notes.add(note);
  }
  return {
    presets,
    confidence,
    scores,
    modules: modules.slice(0, scoring.maxModules),
    checks,
    notes: [...notes],
    skip: primary.preset.skip ?? '',
  };
}

// ---------- Текст для модели ----------

const moduleFile = (id) => path.join(WEB_DIR, 'modules', `${id}.md`);

function checkText(id, catalog) {
  const check = catalog.checks?.[id];
  if (!check) return id;
  if (check.agent) return `${id} (subagent ${check.agent})`;
  const script = check.script ? path.join(KIT_ROOT, 'scripts', check.script) : null;
  return script && fs.existsSync(script) ? `${id} (node "${script}"${check.args ? ` ${check.args}` : ''})` : check.text ?? id;
}

// Внешние скилы (vendor): имя → «когда звать». Только скачанные — остальные не установлены.
export function vendorHints() {
  try {
    const lock = JSON.parse(fs.readFileSync(VENDOR_LOCK, 'utf8'));
    return new Map(
      (lock.sources ?? [])
        .flatMap((source) => (source.skills ?? []).map((skill) => [skill.name, skill.when ?? '']))
        .filter(([name]) => fs.existsSync(path.join(VENDOR_DIR, name, 'SKILL.md'))),
    );
  } catch {
    return new Map();
  }
}

export function render(decision, ctx, catalog, loaded = [], { agy = false } = {}) {
  if (!decision.presets.length) return '';
  const names = decision.presets.map((p) => (p.recipe ? `${p.id} [${p.recipe}]` : p.id)).join(' + ');
  const where = ctx.project.exists
    ? `${PROFILE_LABEL[ctx.project.profile] ?? 'profile not set'} · stage ${ctx.project.stage ?? '?'}`
    : 'no PROJECT.md';
  const confidence = decision.confidence === 'high' ? 'confident' : 'unsure — if this does not fit, use the web skill to classify';
  const lines = [`[agent-kit] route: ${names} (${confidence}) · ${where}`];
  const existing = decision.modules.filter((id) => fs.existsSync(moduleFile(id)));
  const fresh = existing.filter((id) => !loaded.includes(id));
  const missing = decision.modules.filter((id) => !existing.includes(id));
  if (fresh.length) lines.push(`Read before working: ${fresh.map(moduleFile).join(', ')}`);
  if (existing.length && !fresh.length) lines.push(`Modules already loaded this session: ${existing.join(', ')}.`);
  if (missing.length) lines.push(`Not written yet: ${missing.join(', ')} — follow PROJECT.md and the web skill rules.`);
  lines.push(...decision.notes);
  // Подсказки модулей (например, путь к журналу направлений) — только вместе с первой загрузкой модуля.
  for (const id of fresh) {
    const note = catalog.modules?.[id]?.note;
    if (note) lines.push(note.replaceAll('{kit}', KIT_ROOT));
  }
  const hints = vendorHints();
  const skills = [...new Set(fresh.flatMap((id) => catalog.modules?.[id]?.skills ?? []))].filter((name) => hints.has(name));
  if (skills.length) {
    lines.push(
      agy
        ? `Skills for this (read SKILL.md when needed): ${skills.map((name) => `${name} (${path.join(VENDOR_DIR, name, 'SKILL.md')}) — ${hints.get(name)}`).join('; ')}.`
        : `Skills for this (invoke by name when needed): ${skills.map((name) => `${name} — ${hints.get(name)}`).join('; ')}.`,
    );
  }
  const done = decision.checks.map((id) => checkText(id, catalog)).join('; ');
  lines.push(`${decision.skip ? `Skip: ${decision.skip}. ` : ''}Done = ${done}.`);
  return lines.join('\n');
}

export function sessionSummary(project, file) {
  const p = project;
  const head = [
    PROFILE_LABEL[p.profile] ?? 'profile not set',
    `stage ${p.stage ?? '?'}`,
    `motion L${p.motion ?? '?'}`,
    `3d ${p.threeD ? 'yes' : 'no'}`,
    `backend ${p.backend ? 'yes' : 'no'}`,
    p.direction ? `direction ${p.direction}` : null,
  ].filter(Boolean);
  const lines = [`[agent-kit] ${file}: ${head.join(' · ')}`];
  if (p.now) lines.push(`Now:\n${p.now.length > 700 ? `${p.now.slice(0, 700)}…` : p.now}`);
  lines.push('Route hints arrive with each prompt; read modules only when a hint lists them.');
  const scripts = TOOL_SCRIPTS.filter((name) => fs.existsSync(path.join(KIT_ROOT, 'scripts', `${name}.mjs`)));
  let agents = [];
  try {
    agents = fs.readdirSync(AGENTS_DIR).filter((file) => file.endsWith('.md')).map((file) => file.slice(0, -3)).sort();
  } catch {
    agents = [];
  }
  if (scripts.length) lines.push(`Kit scripts: node "${path.join(KIT_ROOT, 'scripts')}${path.sep}<name>.mjs" (--help) — ${scripts.join(', ')}.`);
  if (agents.length) lines.push(`Kit subagents (read-only reviewers): ${agents.join(', ')}.`);
  return lines.join('\n');
}

// ---------- Состояние сессии и журнал ----------

const stateFile = (sessionId) => path.join(STATE_DIR, `${String(sessionId || 'none').replace(/[^\w-]/g, '_')}.json`);

function readState(sessionId) {
  try {
    return JSON.parse(fs.readFileSync(stateFile(sessionId), 'utf8'));
  } catch {
    return { loaded: [] };
  }
}

function writeState(sessionId, state) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(stateFile(sessionId), JSON.stringify(state));
  } catch {
    // состояние — только оптимизация
  }
}

function cleanState() {
  try {
    const week = Date.now() - 7 * 24 * 3600 * 1000;
    for (const name of fs.readdirSync(STATE_DIR)) {
      const file = path.join(STATE_DIR, name);
      if (fs.statSync(file).mtimeMs < week) fs.rmSync(file, { force: true });
    }
  } catch {
    // папки ещё нет
  }
}

function log(entry) {
  if (process.env.AGENT_KIT_LOG === 'off') return;
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > LOG_LIMIT) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    fs.appendFileSync(LOG_FILE, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
  } catch {
    // журнал не должен мешать работе
  }
}

// ---------- Запуск ----------

export function loadCatalog() {
  return JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
}

export function buildContext(start, files) {
  const found = findProject(start);
  const project = found.file ? parseProject(fs.readFileSync(found.file, 'utf8')) : { exists: false };
  return { root: found.root, file: found.file, project, web: found.web, files: files ?? (found.web ? changedFiles(found.root) : []) };
}

function emit(event, text, isAgy = false) {
  if (isAgy) process.stdout.write(JSON.stringify(text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {}));
  else if (text) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
}

function onPrompt(input, started, isAgy = false) {
  const sessionId = input.session_id || input.conversationId;
  const cwd = input.cwd || input.workspacePaths?.[0] || (isAgy ? os.homedir() : process.env.CLAUDE_PROJECT_DIR);
  const prompt = String(isAgy ? (input.lastUserInput ?? input.prompt ?? '') : (input.prompt ?? ''));
  const trimmed = prompt.trim();
  const state = readState(sessionId);
  const promptHash = isAgy ? crypto.createHash('sha1').update(prompt).digest('hex') : null;
  const inv = isAgy && typeof input.invocationNum === 'number' ? input.invocationNum : null;
  if (isAgy && state.lastPromptHash === promptHash && inv !== null && typeof state.lastInvocationNum === 'number' && inv > state.lastInvocationNum) {
    writeState(sessionId, { ...state, lastInvocationNum: inv, updated: Date.now() });
    emit('PreInvocation', '', true);
    return;
  }
  if (!trimmed || trimmed.startsWith('/') || /#noroute\b/i.test(prompt)) {
    if (isAgy) {
      writeState(sessionId, { ...state, lastPromptHash: promptHash, ...(inv !== null ? { lastInvocationNum: inv } : {}), updated: Date.now() });
      emit('PreInvocation', '', true);
    }
    return;
  }
  const catalog = loadCatalog();
  const ctx = buildContext(cwd);
  const decision = decide(prompt, ctx, catalog);
  const text = render(decision, ctx, catalog, state.loaded, { agy: isAgy });
  const nextLoaded = decision.presets.length
    ? [...new Set([...state.loaded, ...decision.modules.filter((id) => fs.existsSync(moduleFile(id)))])]
    : state.loaded;
  if (decision.presets.length || isAgy) {
    writeState(sessionId, {
      loaded: nextLoaded,
      ...(isAgy ? { lastPromptHash: promptHash, ...(inv !== null ? { lastInvocationNum: inv } : {}) } : {}),
      updated: Date.now(),
    });
  }
  emit(isAgy ? 'PreInvocation' : 'UserPromptSubmit', text, isAgy);
  log({
    event: 'prompt',
    project: ctx.root,
    prompt: prompt.slice(0, 160),
    presets: decision.presets.map((p) => p.id),
    confidence: decision.confidence,
    scores: decision.scores,
    modules: decision.modules,
    chars: text.length,
    ms: Date.now() - started,
  });
}

function onSessionStart(input, started, isAgy = false) {
  const sessionId = input.session_id || input.conversationId;
  writeState(sessionId, { loaded: [], updated: Date.now() });
  cleanState();
  const found = findProject(input.cwd || input.workspacePaths?.[0] || (isAgy ? os.homedir() : process.env.CLAUDE_PROJECT_DIR));
  if (!found.file) {
    if (isAgy) emit('SessionStart', '', true);
    return;
  }
  const project = parseProject(fs.readFileSync(found.file, 'utf8'));
  const text = sessionSummary(project, path.relative(found.root, found.file) || 'PROJECT.md');
  emit('SessionStart', text, isAgy);
  log({ event: `session-${input.source ?? 'start'}`, project: found.root, chars: text.length, ms: Date.now() - started });
}

function explain(args) {
  const opts = { prompt: [], project: process.cwd(), files: null };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--project') opts.project = path.resolve(args[(i += 1)]);
    else if (args[i] === '--files') opts.files = args[(i += 1)].split(',').filter(Boolean);
    else opts.prompt.push(args[i]);
  }
  const catalog = loadCatalog();
  const ctx = buildContext(opts.project, opts.files);
  const decision = decide(opts.prompt.join(' '), ctx, catalog);
  console.log(JSON.stringify({ project: ctx.file ?? '(нет PROJECT.md)', web: ctx.web, ...decision }, null, 2));
  console.log('\n--- в контекст модели ---');
  console.log(render(decision, ctx, catalog) || '(ничего — запрос не про сайт или не распознан)');
}

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const started = Date.now();
  const args = process.argv.slice(2);
  if (args[0] === '--explain') return explain(args.slice(1));
  const agyFlag = args.includes('--antigravity');
  if (process.env.AGENT_KIT_ROUTE === 'off') {
    if (agyFlag) emit('', '', true);
    return;
  }
  let input = {};
  let isAgy = agyFlag;
  try {
    input = JSON.parse((await readStdin()) || '{}');
    isAgy = agyFlag || Boolean(input.hookEventName || input.conversationId);
    const event = input.hook_event_name || input.hookEventName;
    if (event === 'UserPromptSubmit') onPrompt(input, started, false);
    else if (event === 'PreInvocation') onPrompt(input, started, true);
    else if (event === 'SessionStart') onSessionStart(input, started, isAgy);
    else if (isAgy) emit('', '', true);
  } catch (error) {
    log({ event: 'error', hook: input.hook_event_name ?? input.hookEventName ?? null, error: String(error?.stack ?? error).slice(0, 500) });
    if (isAgy) emit('', '', true);
  }
}

const invokedDirectly = (() => {
  try {
    return fs.realpathSync(process.argv[1] ?? '') === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main().finally(() => {
    process.exitCode = 0;
  });
}
