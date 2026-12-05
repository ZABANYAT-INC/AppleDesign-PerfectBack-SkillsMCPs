#!/usr/bin/env node
// Установщик agent-kit.
//   node scripts/install.mjs <claude-code|codex|opencode|antigravity> [--scope project|user] [--project <папка>] [--copy] [--uninstall] [--dry-run] [--claude-bin <путь>]
// Ставит скилы (свои и внешние из vendor/, ссылки или копии), субагентов, MCP-серверы, хуки и skillOverrides.
// Повторный запуск безопасен: своё обновляет, чужое не трогает, удалённое из набора убирает.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { toolchainProblems } from './lib/common.mjs';
import { LOCK_FILE, VENDOR_DIR, lockedSkills, readLock, skillState } from './vendor.mjs';

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKER = '.agent-kit-managed';
const AGENTS_MANIFEST = '.agent-kit-agents.json';
const MCP_MARK = ['AGENT_KIT', 'managed'];
const IS_WINDOWS = process.platform === 'win32';

const PLANNED = {
  'claude-desktop': 'скилы → ZIP в Customize → Skills, MCP → claude_desktop_config.json',
  chatgpt: 'скилы → Plugins → Skills, MCP → приложения/плагины',
};

const HELP = `Установка agent-kit.

  node scripts/install.mjs <claude-code|codex|opencode|antigravity> [параметры]

Параметры:
  --scope project|user   claude-code: project (по умолчанию) → <проект>/.claude/ и .mcp.json;
                         user → ~/.claude/ и «claude mcp add --scope user» (бэкап в ~/.claude/backups)
                         codex: project → <проект>/.agents/skills и .codex/;
                         user → ~/.agents/skills и ~/.codex/ (config.toml, hooks.json, agents)
                         opencode: project → <проект>/.opencode/ и opencode.json;
                         user → ~/.config/opencode/ (skills, agents, plugins, opencode.json)
                         antigravity: project → <проект>/.agents/plugins/agent-kit;
                         user → ~/.gemini/config/plugins/agent-kit
  --project <папка>      папка проекта для --scope project (по умолчанию текущая)
  --copy                 копировать скилы вместо символических ссылок (субагенты всегда копируются:
                         в них подставляется путь к набору)
  --uninstall            удалить установленное этим набором
  --dry-run              только показать план, ничего не менять
  --claude-bin <путь>    путь к claude CLI (по умолчанию claude из PATH)

Внешние скилы (vendor/vendor.lock.json) сначала скачать: node scripts/vendor.mjs.
В планах: ${Object.keys(PLANNED).join(', ')}.`;

const state = { changes: 0, warnings: [], errors: [] };

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(2);
}

const info = (message) => console.log(`· ${message}`);

function warn(message) {
  state.warnings.push(message);
  console.log(`! ${message}`);
}

function act(opts, message, fn) {
  if (opts.dryRun) {
    state.changes += 1;
    console.log(`→ ${message}`);
    return true;
  }
  try {
    fn();
    state.changes += 1;
    console.log(`✓ ${message}`);
    return true;
  } catch (error) {
    state.errors.push(`${message}: ${error.message}`);
    console.error(`✗ ${message}: ${error.message}`);
    return false;
  }
}

const expandHome = (p) => (p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(1)) : p);

function parseArgs(argv) {
  const opts = { target: null, scope: 'project', project: process.cwd(), copy: false, uninstall: false, dryRun: false, claudeBin: 'claude', help: false };
  const queue = argv.flatMap((arg) => (/^--[^=]+=/.test(arg) ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg]));
  while (queue.length) {
    const arg = queue.shift();
    const value = () => {
      const next = queue.shift();
      if (next === undefined || next.startsWith('--')) fail(`нужно значение для ${arg}`);
      return next;
    };
    if (arg === '--scope') opts.scope = value();
    else if (arg === '--project') opts.project = path.resolve(expandHome(value()));
    else if (arg === '--copy') opts.copy = true;
    else if (arg === '--uninstall') opts.uninstall = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--claude-bin') opts.claudeBin = expandHome(value());
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg.startsWith('-')) fail(`неизвестный параметр ${arg}`);
    else if (opts.target) fail(`лишний аргумент ${arg}`);
    else opts.target = arg;
  }
  if (!['project', 'user'].includes(opts.scope)) fail('--scope: project или user');
  return opts;
}

// --- Набор -------------------------------------------------------------------

// Тот же node, что запускает установщик, но по стабильному пути (/usr/local/bin/node, а не Cellar/<версия>),
// чтобы обновление Node не ломало конфиг MCP.
function stableNode() {
  const candidates = path.isAbsolute(process.argv0) ? [process.argv0] : [];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, IS_WINDOWS ? 'node.exe' : 'node'));
  }
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile() && samePath(candidate, process.execPath)) return candidate;
    } catch {
      // нет такого файла — следующий кандидат
    }
  }
  return process.execPath;
}

// Node, которым будут работать хуки и MCP, и pnpm рядом с ним: версия под профили, архитектура, путь с версией (nvm…).
function nodeProblems() {
  const problems = toolchainProblems().map((problem) => problem.text);
  // nvm, fnm, volta, asdf, mise: путь к node содержит версию — после её удаления хуки и MCP перестанут запускаться.
  if (/[\\/](\.nvm[\\/]versions|fnm[\\/]node-versions|\.volta[\\/]tools|\.asdf[\\/]installs|mise[\\/]installs)[\\/]/.test(stableNode())) {
    problems.push(`хуки и MCP будут запускаться через ${stableNode()} — после смены или удаления этой версии Node повторите установку`);
  }
  return problems;
}

const expand = (value) =>
  typeof value === 'string' && value.includes('${KIT_ROOT}') ? path.normalize(value.replaceAll('${KIT_ROOT}', KIT_ROOT)) : value;

// npx рядом с тем же node (тот же Node и npm, что у установщика); если его нет — из PATH.
function stableNpx() {
  const npx = path.join(path.dirname(stableNode()), IS_WINDOWS ? 'npx.cmd' : 'npx');
  return fs.existsSync(npx) ? npx : 'npx';
}

function resolveCommand(command) {
  if (command === 'node') return stableNode();
  if (command === 'npx') return stableNpx();
  return expand(command);
}

// Метка AGENT_KIT=managed в env отличает наши серверы от чужих с тем же именем
// (у npx-серверов нет пути внутри набора, по которому их можно узнать).
function resolveServer(config) {
  const server = {
    type: 'stdio',
    command: resolveCommand(config.command),
    args: (config.args || []).map(expand),
  };
  const env = Object.fromEntries(Object.entries(config.env || {}).map(([key, value]) => [key, expand(value)]));
  env[MCP_MARK[0]] = MCP_MARK[1];
  server.env = env;
  return server;
}

// Внешние скилы из замка: в списке установки только скачанные (node scripts/vendor.mjs).
function loadVendor(ownNames) {
  if (!fs.existsSync(LOCK_FILE)) return { skills: [], names: [], problems: [] };
  const locked = lockedSkills(readLock());
  const problems = {};
  const skills = [];
  for (const skill of locked) {
    if (ownNames.has(skill.name)) throw new Error(`внешний скил ${skill.name} совпадает по имени со своим скилом набора`);
    const status = skillState(skill);
    if (status !== 'ok') (problems[status] ??= []).push(skill.name);
    if (status === 'ok' || status === 'stale') skills.push({ name: skill.name, source: path.join(VENDOR_DIR, skill.name), vendor: true });
  }
  const label = { missing: 'не скачаны', stale: 'скачан другой коммит', broken: 'SKILL.md с другим именем' };
  const grouped = Object.entries(problems).map(([status, names]) =>
    names.length === locked.length ? `${label[status]} все (${names.length})` : `${label[status]}: ${names.join(', ')}`,
  );
  return { skills, names: locked.map((skill) => skill.name), problems: grouped };
}

// Субагенты: agents/<name>.md, имя — из frontmatter; {kit} в тексте → путь к набору.
function loadAgents(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => {
      const source = path.join(dir, file);
      const text = fs.readFileSync(source, 'utf8');
      const name = /^---\r?\n[\s\S]*?^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(text)?.[1];
      if (!name || !/^[a-z0-9-]+$/.test(name)) throw new Error(`${path.relative(KIT_ROOT, source)}: нет name во frontmatter (строчные буквы, цифры, дефисы)`);
      if (`${name}.md` !== file) throw new Error(`${path.relative(KIT_ROOT, source)}: имя файла должно быть ${name}.md`);
      return { name, file, source, content: text.replaceAll('{kit}', KIT_ROOT) };
    });
}

function loadKit() {
  const kit = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'kit.json'), 'utf8'));
  const skillsDir = path.join(KIT_ROOT, kit.skillsDir || 'skills');
  const own = fs
    .readdirSync(skillsDir)
    .filter((name) => !name.startsWith('.') && fs.existsSync(path.join(skillsDir, name, 'SKILL.md')))
    .sort()
    .map((name) => ({ name, source: path.join(skillsDir, name) }));
  const vendor = loadVendor(new Set(own.map((skill) => skill.name)));
  const servers = Object.fromEntries(Object.entries(kit.mcpServers || {}).map(([name, config]) => [name, resolveServer(config)]));
  const agents = loadAgents(path.join(KIT_ROOT, kit.agentsDir || 'agents'));
  return { kit, skills: [...own, ...vendor.skills], vendor, agents, servers, hooks: resolveHooks(kit.hooks) };
}

// Хуки из kit.json → формат settings.json: { Событие: [{ matcher?, hooks: [{ type, command, timeout }] }] }.
function resolveHooks(config) {
  const quote = (part) => `"${part}"`;
  return Object.fromEntries(
    Object.entries(config || {}).map(([event, entries]) => [
      event,
      entries.map((entry) => {
        const parts = [entry.command === 'node' ? stableNode() : expand(entry.command), ...(entry.args || []).map(expand)];
        const hook = { type: 'command', command: parts.map(quote).join(' ') };
        if (entry.timeout) hook.timeout = entry.timeout;
        return entry.matcher ? { matcher: entry.matcher, hooks: [hook] } : { hooks: [hook] };
      }),
    ]),
  );
}

// --- Что принадлежит набору --------------------------------------------------

// Реальный путь даже для несуществующих файлов: раскрываем симлинки в существующей части пути.
function canonical(p) {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    return parent === resolved ? resolved : path.join(canonical(parent), path.basename(resolved));
  }
}

const ROOT_REAL = canonical(KIT_ROOT);

function isInside(target, root = ROOT_REAL) {
  const relative = path.relative(root, canonical(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function samePath(a, b) {
  const real = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
}

function isOurServer(config) {
  if (config?.env?.[MCP_MARK[0]] === MCP_MARK[1]) return true;
  const parts = [config?.command, ...(Array.isArray(config?.args) ? config.args : [])];
  return parts.some((part) => typeof part === 'string' && path.isAbsolute(part) && isInside(part));
}

// Наш хук — тот, в команде которого есть путь внутри набора (в кавычках или без; симлинки раскрываются).
function isOurHook(hook) {
  if (typeof hook?.command !== 'string') return false;
  if (hook.command.includes(KIT_ROOT) || hook.command.includes(ROOT_REAL)) return true;
  const tokens = [...hook.command.matchAll(/"([^"]+)"|'([^']+)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  return tokens.some((token) => path.isAbsolute(token) && isInside(token));
}

function sameServer(a, b) {
  const normalize = (s) => JSON.stringify({ command: s?.command, args: s?.args ?? [], env: s?.env ?? {} });
  return normalize(a) === normalize(b);
}

// none — пусто; link/copy — установлено набором; foreign — чужое, не трогаем.
function ownership(dest) {
  let stat;
  try {
    stat = fs.lstatSync(dest);
  } catch {
    return { kind: 'none' };
  }
  if (stat.isSymbolicLink()) {
    let target = null;
    try {
      target = path.resolve(path.dirname(dest), fs.readlinkSync(dest).replace(/^\\\\\?\\/, ''));
    } catch {
      target = null;
    }
    return target && isInside(target) ? { kind: 'link', target } : { kind: 'foreign' };
  }
  if (stat.isDirectory()) {
    try {
      const marker = JSON.parse(fs.readFileSync(path.join(dest, MARKER), 'utf8'));
      if (marker?.kit === 'agent-kit' && typeof marker.source === 'string' && isInside(marker.source)) {
        return { kind: 'copy', source: marker.source };
      }
    } catch {
      // нет маркера — папка не наша
    }
  }
  return { kind: 'foreign' };
}

function removeOwned(dest, own) {
  if (own.kind === 'link') fs.unlinkSync(dest);
  else if (own.kind === 'copy') fs.rmSync(dest, { recursive: true, force: true });
}

// --- Скилы -------------------------------------------------------------------

// Возвращает имена убранных внешних скилов (их skillOverrides тоже надо убрать).
function syncSkills(destDir, skills, opts) {
  const wanted = new Set(skills.map((skill) => skill.name));
  const removedVendor = [];
  let entries = [];
  try {
    entries = fs.readdirSync(destDir);
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    const dest = path.join(destDir, entry);
    const own = ownership(dest);
    if (own.kind !== 'link' && own.kind !== 'copy') continue;
    if (!opts.uninstall && wanted.has(entry)) continue;
    act(opts, `убрать скил ${entry} (${own.kind === 'link' ? 'ссылка' : 'копия'}) из ${destDir}`, () => removeOwned(dest, own));
    if (isInside(own.kind === 'link' ? own.target : own.source, canonical(VENDOR_DIR))) removedVendor.push(entry);
  }
  if (opts.uninstall) return removedVendor;
  for (const skill of skills) {
    const dest = path.join(destDir, skill.name);
    const own = ownership(dest);
    if (own.kind === 'foreign') {
      warn(`пропускаю ${dest}: там чужой скил с тем же именем`);
      continue;
    }
    if (!opts.copy && own.kind === 'link' && samePath(own.target, skill.source)) {
      info(`скил ${skill.name} уже подключён`);
      continue;
    }
    const verb = own.kind === 'none' ? 'установить' : 'обновить';
    if (opts.copy) {
      act(opts, `${verb} скил ${skill.name} (копия) → ${dest}`, () => {
        removeOwned(dest, own);
        fs.mkdirSync(destDir, { recursive: true });
        fs.cpSync(skill.source, dest, { recursive: true, dereference: true });
        const marker = { kit: 'agent-kit', source: skill.source, installedAt: new Date().toISOString() };
        fs.writeFileSync(path.join(dest, MARKER), `${JSON.stringify(marker, null, 2)}\n`);
      });
    } else {
      act(opts, `${verb} скил ${skill.name} (ссылка) → ${dest}`, () => {
        removeOwned(dest, own);
        fs.mkdirSync(destDir, { recursive: true });
        fs.symlinkSync(skill.source, dest, IS_WINDOWS ? 'junction' : 'dir');
      });
    }
  }
  return removedVendor;
}

// --- Субагенты ----------------------------------------------------------------
// Копии agents/*.md (с подставленным путём к набору) лежат плоско в .claude/agents — так их видит любая версия
// Claude Code. Чьи они — записано в манифесте .agent-kit-agents.json рядом: файл, источник, sha256 записанного.
// Файлы не из манифеста — чужие, их не трогаем.

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function readAgentsManifest(dir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, AGENTS_MANIFEST), 'utf8'));
    if (manifest?.kit === 'agent-kit' && manifest.files && typeof manifest.files === 'object') return manifest;
  } catch {
    // манифеста нет — наших агентов здесь нет
  }
  return { kit: 'agent-kit', files: {} };
}

function syncAgents(dir, agents, opts) {
  const manifest = readAgentsManifest(dir);
  const files = { ...manifest.files };
  const wanted = new Map(opts.uninstall ? [] : agents.map((agent) => [agent.file, agent]));
  let dirty = false;
  const write = (fn) => {
    fn();
    dirty = true;
  };
  for (const file of Object.keys(files)) {
    if (wanted.has(file)) continue;
    const dest = path.join(dir, file);
    if (!fs.existsSync(dest)) {
      if (!opts.dryRun) write(() => delete files[file]);
      continue;
    }
    act(opts, `убрать субагента ${file.replace(/\.(md|toml)$/, '')} из ${dir}`, () =>
      write(() => {
        fs.rmSync(dest, { force: true });
        delete files[file];
      }),
    );
  }
  for (const [file, agent] of wanted) {
    const dest = path.join(dir, file);
    const exists = fs.existsSync(dest);
    const current = exists ? fs.readFileSync(dest, 'utf8') : null;
    if (exists && !files[file] && current !== agent.content) {
      warn(`пропускаю субагента ${dest}: там чужой файл с тем же именем`);
      continue;
    }
    if (current === agent.content) {
      if (files[file]?.sha256 !== sha256(agent.content) && !opts.dryRun) write(() => (files[file] = { source: agent.source, sha256: sha256(agent.content) }));
      info(`субагент ${agent.name} уже установлен`);
      continue;
    }
    const edited = exists && files[file]?.sha256 && sha256(current) !== files[file].sha256;
    act(opts, `${exists ? 'обновить' : 'установить'} субагента ${agent.name} → ${dest}${edited ? ' (локальные правки сохраню в .bak)' : ''}`, () =>
      write(() => {
        fs.mkdirSync(dir, { recursive: true });
        if (edited) fs.writeFileSync(`${dest}.agent-kit.bak`, current);
        fs.writeFileSync(dest, agent.content);
        files[file] = { source: agent.source, sha256: sha256(agent.content) };
      }),
    );
  }
  if (!dirty || opts.dryRun) return;
  const manifestFile = path.join(dir, AGENTS_MANIFEST);
  try {
    if (Object.keys(files).length) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(manifestFile, `${JSON.stringify({ kit: 'agent-kit', root: KIT_ROOT, files }, null, 2)}\n`);
    } else fs.rmSync(manifestFile, { force: true });
  } catch (error) {
    state.errors.push(`${manifestFile}: ${error.message}`);
    console.error(`✗ ${manifestFile}: ${error.message}`);
  }
}

// --- MCP: проект (.mcp.json) -------------------------------------------------

function syncProjectMcp(projectDir, servers, opts) {
  const file = path.join(projectDir, '.mcp.json');
  let config = { mcpServers: {} };
  if (fs.existsSync(file)) {
    try {
      config = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      state.errors.push(`${file}: ${error.message}`);
      console.error(`✗ ${file} не читается как JSON (${error.message}) — MCP не трогаю`);
      return;
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) config = {};
    if (!config.mcpServers || typeof config.mcpServers !== 'object') config.mcpServers = {};
  }
  const changes = [];
  for (const [name, current] of Object.entries(config.mcpServers)) {
    if (isOurServer(current) && (opts.uninstall || !servers[name])) {
      delete config.mcpServers[name];
      changes.push(`убрать ${name}`);
    }
  }
  if (!opts.uninstall) {
    for (const [name, server] of Object.entries(servers)) {
      const current = config.mcpServers[name];
      if (current && !isOurServer(current)) {
        warn(`пропускаю MCP ${name}: в ${file} уже есть чужой сервер с этим именем`);
        continue;
      }
      if (current && sameServer(current, server)) {
        info(`MCP ${name} уже настроен в ${file}`);
        continue;
      }
      config.mcpServers[name] = server;
      changes.push(`${current ? 'обновить' : 'добавить'} MCP ${name}`);
    }
  }
  if (changes.length) act(opts, `${file}: ${changes.join(', ')}`, () => fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`));
}

// --- MCP: глобально (claude mcp add --scope user) ----------------------------

function readUserServers() {
  try {
    return JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')).mcpServers ?? {};
  } catch {
    return {};
  }
}

const quoteWindows = (arg) => (/^[\w\-.:\\/=@]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '\\"')}"`);

function runClaude(opts, args) {
  const result = IS_WINDOWS
    ? spawnSync([opts.claudeBin, ...args].map(quoteWindows).join(' '), { shell: true, encoding: 'utf8' })
    : spawnSync(opts.claudeBin, args, { encoding: 'utf8' });
  if (result.error) throw new Error(`не запускается ${opts.claudeBin}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${result.stderr || ''}${result.stdout || ''}`.trim() || `код выхода ${result.status}`);
}

function syncUserMcp(servers, opts) {
  const existing = readUserServers();
  const remove = (name) => act(opts, `claude mcp remove --scope user ${name}`, () => runClaude(opts, ['mcp', 'remove', '--scope', 'user', name]));
  for (const [name, current] of Object.entries(existing)) {
    if (isOurServer(current) && (opts.uninstall || !servers[name])) remove(name);
  }
  if (opts.uninstall) return;
  for (const [name, server] of Object.entries(servers)) {
    const current = existing[name];
    if (current && !isOurServer(current)) {
      warn(`пропускаю MCP ${name}: в ~/.claude.json уже есть чужой сервер с этим именем`);
      continue;
    }
    if (current && sameServer(current, server)) {
      info(`MCP ${name} уже настроен (user)`);
      continue;
    }
    if (current && !remove(name)) continue;
    const env = Object.entries(server.env ?? {}).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
    const args = ['mcp', 'add', '--scope', 'user', '--transport', 'stdio', name, ...env, '--', server.command, ...server.args];
    act(opts, `claude ${args.join(' ')}`, () => runClaude(opts, args));
  }
}

// --- Хуки и skillOverrides: settings.local.json проекта или ~/.claude/settings.json

const hookKeys = (hooks, onlyOurs) =>
  Object.entries(hooks && typeof hooks === 'object' ? hooks : {})
    .flatMap(([event, groups]) =>
      (Array.isArray(groups) ? groups : []).flatMap((group) =>
        (Array.isArray(group?.hooks) ? group.hooks : [])
          .filter((hook) => !onlyOurs || isOurHook(hook))
          .map((hook) => JSON.stringify([event, group.matcher ?? '', hook.command, hook.timeout ?? null])),
      ),
    )
    .sort();

// skillOverrides: внешним скилам — "name-only" (в контексте только имя; когда звать, подсказывают модули).
// Ключ, который пользователь уже выставил сам, не трогаем; при удалении убираем только наши "name-only".
const OVERRIDE = 'name-only';

function planOverrides(current, names, removed, opts) {
  const overrides = current && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {};
  const changes = [];
  for (const name of opts.uninstall ? [...names, ...removed] : removed) {
    if (overrides[name] === OVERRIDE) {
      delete overrides[name];
      changes.push(`-${name}`);
    }
  }
  if (!opts.uninstall) {
    for (const name of names) {
      if (overrides[name] === undefined) {
        overrides[name] = OVERRIDE;
        changes.push(`+${name}`);
      } else if (overrides[name] !== OVERRIDE) info(`skillOverrides.${name} = "${overrides[name]}" — выбор пользователя, не трогаю`);
    }
  }
  return { overrides, changes };
}

function backupFile(file, raw) {
  if (raw === null) return;
  const dir = path.join(path.dirname(file), 'backups');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${path.basename(file)}.agent-kit-${stamp}.bak`), raw, { mode: 0o600 });
}

function syncSettings(file, { hooks, overrideNames, removedOverrides }, opts, { backup = false } = {}) {
  let raw = null;
  let settings = {};
  if (fs.existsSync(file)) {
    raw = fs.readFileSync(file, 'utf8');
    try {
      settings = JSON.parse(raw);
    } catch (error) {
      state.errors.push(`${file}: ${error.message}`);
      console.error(`✗ ${file} не читается как JSON (${error.message}) — хуки и skillOverrides не трогаю`);
      return;
    }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      state.errors.push(`${file}: ожидался объект JSON`);
      console.error(`✗ ${file}: ожидался объект JSON — хуки и skillOverrides не трогаю`);
      return;
    }
  }
  const next = { ...settings };
  const parts = [];

  // Хуки
  const wanted = opts.uninstall ? [] : hookKeys(hooks, false);
  if (JSON.stringify(hookKeys(settings.hooks, true)) === JSON.stringify(wanted)) {
    if (wanted.length) info(`хуки уже подключены в ${file}`);
  } else {
    const merged = {};
    for (const [event, groups] of Object.entries(settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {})) {
      if (!Array.isArray(groups)) {
        merged[event] = groups;
        continue;
      }
      const kept = groups
        .map((group) => (Array.isArray(group?.hooks) ? { ...group, hooks: group.hooks.filter((hook) => !isOurHook(hook)) } : group))
        .filter((group) => !Array.isArray(group?.hooks) || group.hooks.length);
      if (kept.length) merged[event] = kept;
    }
    if (!opts.uninstall) for (const [event, groups] of Object.entries(hooks)) merged[event] = [...(merged[event] || []), ...groups];
    if (Object.keys(merged).length) next.hooks = merged;
    else delete next.hooks;
    parts.push(`${opts.uninstall ? 'убрать' : 'подключить'} хуки ${Object.keys(hooks).join(', ')}`);
  }

  // skillOverrides
  const { overrides, changes } = planOverrides(settings.skillOverrides, overrideNames, removedOverrides, opts);
  if (changes.length) {
    if (Object.keys(overrides).length) next.skillOverrides = overrides;
    else delete next.skillOverrides;
    parts.push(`skillOverrides ${changes.join(' ')}`);
  } else if (overrideNames.length && !opts.uninstall) info(`skillOverrides для внешних скилов уже выставлены в ${file}`);

  if (!parts.length) return;
  act(opts, `${file}: ${parts.join('; ')}`, () => {
    if (backup) backupFile(file, raw);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  });
}

// --- Antigravity: плагин ~/.gemini/config/plugins/agent-kit или <проект>/.agents/plugins/agent-kit

function resolveAntigravityServer(config) {
  const server = {
    command: resolveCommand(config.command),
    args: (config.args || []).map(expand),
  };
  const env = Object.fromEntries(Object.entries(config.env || {}).map(([key, value]) => [key, expand(value)]));
  env[MCP_MARK[0]] = MCP_MARK[1];
  server.env = env;
  return server;
}

function resolveAntigravityHooks() {
  const quote = (part) => `"${part}"`;
  const nodeBin = stableNode();
  const cmd = (...parts) => [nodeBin, ...parts].map(quote).join(' ');
  return {
    'agent-kit-router': {
      SessionStart: [{ type: 'command', command: cmd(path.join(KIT_ROOT, 'scripts', 'route.mjs'), '--antigravity'), timeout: 30 }],
      PreInvocation: [{ type: 'command', command: cmd(path.join(KIT_ROOT, 'scripts', 'route.mjs'), '--antigravity'), timeout: 30 }],
    },
    'agent-kit-rails': {
      PostToolUse: [
        {
          matcher: 'edit_file|write_file|write_to_file|replace_file_content|multi_replace_file_content',
          hooks: [{ type: 'command', command: cmd(path.join(KIT_ROOT, 'scripts', 'rails.mjs'), 'post-edit', '--antigravity'), timeout: 30 }],
        },
      ],
      PostInvocation: [{ type: 'command', command: cmd(path.join(KIT_ROOT, 'scripts', 'rails.mjs'), 'post-invocation', '--antigravity'), timeout: 15 }],
      Stop: [{ type: 'command', command: cmd(path.join(KIT_ROOT, 'scripts', 'rails.mjs'), 'stop', '--antigravity'), timeout: 300 }],
    },
  };
}

function parseFrontmatter(content) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  const body = match ? match[2] : content;
  const descMatch = match?.[1].match(/^description:\s*(.+)$/m);
  let description = descMatch ? descMatch[1].trim() : '';
  if (description.length >= 2 && /^(["']).*\1$/.test(description)) description = description.slice(1, -1);
  return { frontmatter: match?.[1] || '', body: body.replace(/^\r?\n/, ''), description };
}

function convertAgentForAntigravity(agent) {
  const { body, description } = parseFrontmatter(agent.content);
  const tools = ['read_file', 'run_command', 'manage_task'];
  const frontmatter = [
    '---',
    `name: ${agent.name}`,
    `description: ${JSON.stringify(description)}`,
    'subagent: true',
    'mainAgent: false',
    'tools:',
    ...tools.map((tool) => `  - ${tool}`),
    '---',
    '',
  ].join('\n');
  return `${frontmatter}${body}`;
}

function buildAntigravityPluginJson(kit) {
  return {
    name: 'agent-kit',
    displayName: 'Agent Kit',
    version: kit.version,
    description:
      'Website builder kit (Astro 7 & Next.js 16): routing hooks, staged design/motion/3D/UX/backend modules, deterministic quality rails, review subagents, and MCP tools.',
    suggestedPrompts: [
      'Проверь сборку agent-kit через kit-status',
      'Сделай сайт небольшой архитектурной студии с нуля',
      'Проведи аудит скорости, доступности и дизайна этого сайта',
    ],
  };
}

function syncJsonFile(file, data, label, opts) {
  const next = `${JSON.stringify(data, null, 2)}\n`;
  const exists = fs.existsSync(file);
  const current = exists ? fs.readFileSync(file, 'utf8') : null;
  if (current === next) {
    info(`${label} уже настроен`);
    return;
  }
  act(opts, `${exists ? 'обновить' : 'создать'} ${label} → ${file}`, () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next);
  });
}

function isOwnedAntigravityPlugin(pluginDir) {
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(pluginDir, MARKER), 'utf8'));
    return marker?.kit === 'agent-kit';
  } catch {
    return false;
  }
}

function installAntigravity(loaded, opts) {
  const { kit, skills, vendor, agents } = loaded;
  const ownSkills = skills.filter((skill) => !skill.vendor);
  const agyAgents = agents.map((agent) => ({ ...agent, content: convertAgentForAntigravity(agent) }));
  const agyServers = Object.fromEntries(Object.entries(kit.mcpServers || {}).map(([name, config]) => [name, resolveAntigravityServer(config)]));
  const agyHooks = resolveAntigravityHooks();
  const pluginDir =
    opts.scope === 'user' ? path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agent-kit') : path.join(opts.project, '.agents', 'plugins', 'agent-kit');
  const where = opts.scope === 'user' ? 'глобально (~/.gemini/config/plugins/agent-kit)' : `проект ${pluginDir}`;

  console.log(`agent-kit ${kit.version} → Antigravity, ${where}${opts.uninstall ? ', удаление' : ''}${opts.dryRun ? ' [dry-run: ничего не меняю]' : ''}`);
  console.log(
    [
      `Скилы: ${ownSkills.map((s) => s.name).join(', ') || 'нет'} (внешних в vendor/skills: ${vendor.skills.length} из ${vendor.names.length}, по пути из route.mjs)`,
      `Субагенты: ${agyAgents.map((a) => a.name).join(', ') || 'нет'}`,
      `MCP: ${Object.keys(agyServers).join(', ') || 'нет'}`,
      `Хуки: SessionStart, PreInvocation, PostToolUse, PostInvocation, Stop.`,
    ].join('. '),
  );
  if (vendor.problems.length && !opts.uninstall) {
    warn(`внешние скилы: ${vendor.problems.join('; ')} — запустите node "${path.join(KIT_ROOT, 'scripts', 'vendor.mjs')}" и повторите установку`);
  }
  if (!opts.uninstall) for (const problem of nodeProblems()) warn(problem);

  const exists = fs.existsSync(pluginDir);
  if (exists && !isOwnedAntigravityPlugin(pluginDir)) {
    const msg = `пропускаю ${pluginDir}: там чужой плагин без метки ${MARKER}`;
    state.errors.push(msg);
    console.error(`✗ ${msg}`);
    return;
  }
  if (opts.uninstall) {
    if (!exists) {
      info(`плагин agent-kit не установлен в ${pluginDir}`);
      return;
    }
    act(opts, `удалить плагин agent-kit из ${pluginDir}`, () => fs.rmSync(pluginDir, { recursive: true, force: true }));
    return;
  }

  syncJsonFile(path.join(pluginDir, MARKER), { kit: 'agent-kit', root: KIT_ROOT }, 'маркер плагина', opts);
  syncJsonFile(path.join(pluginDir, 'plugin.json'), buildAntigravityPluginJson(kit), 'plugin.json', opts);
  syncJsonFile(path.join(pluginDir, 'mcp_config.json'), { mcpServers: agyServers }, 'mcp_config.json', opts);
  syncJsonFile(path.join(pluginDir, 'hooks.json'), agyHooks, 'hooks.json', opts);
  syncSkills(path.join(pluginDir, 'skills'), ownSkills, opts);
  syncAgents(path.join(pluginDir, 'agents'), agyAgents, opts);
}

// --- Codex: ~/.agents/skills + ~/.codex/{config.toml,hooks.json,agents/*.toml}

const tomlStr = (value) => JSON.stringify(String(value));

function tomlMultiline(value) {
  const escaped = String(value).replace(/"""/g, '\\"\\"\\"');
  return `"""\n${escaped.endsWith('\n') ? escaped : `${escaped}\n`}"""`;
}

function convertAgentForCodex(agent) {
  const { body, description } = parseFrontmatter(agent.content);
  const content = [
    `# AGENT_KIT:managed`,
    `name = ${tomlStr(agent.name)}`,
    `description = ${tomlStr(description)}`,
    `sandbox_mode = "read-only"`,
    `developer_instructions = ${tomlMultiline(body)}`,
    '',
  ].join('\n');
  return { ...agent, file: `${agent.name}.toml`, content };
}

function renderCodexServerToml(name, server) {
  const key = /^[A-Za-z0-9_-]+$/.test(name) ? name : tomlStr(name);
  const lines = [
    `# AGENT_KIT:managed`,
    `[mcp_servers.${key}]`,
    `command = ${tomlStr(server.command)}`,
    `args = [${server.args.map(tomlStr).join(', ')}]`,
  ];
  const envEntries = Object.entries(server.env || {});
  if (envEntries.length) {
    lines.push('', `[mcp_servers.${key}.env]`);
    for (const [k, v] of envEntries) {
      const envKey = /^[A-Za-z0-9_-]+$/.test(k) ? k : tomlStr(k);
      lines.push(`${envKey} = ${tomlStr(v)}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

// Разбивает TOML на преамбулу и блоки [header]...; не рвёт многострочные строки """/'''.
function splitTomlBlocks(raw) {
  const lines = raw.split(/\r?\n/);
  const preamble = [];
  const blocks = [];
  let current = null;
  let inMultiline = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (inMultiline) {
      if (line.includes(inMultiline)) inMultiline = null;
      (current ? current.lines : preamble).push(line);
      continue;
    }
    const trimmed = line.trim();
    const headerMatch = /^\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
    if (headerMatch) {
      const attachedComments = [];
      const target = current ? current.lines : preamble;
      while (target.length && target[target.length - 1].trim().startsWith('#')) attachedComments.unshift(target.pop());
      current = { header: headerMatch[1].trim(), lines: [...attachedComments, line] };
      blocks.push(current);
      continue;
    }
    if ((trimmed.includes('"""') && trimmed.split('"""').length % 2 === 0) || (trimmed.includes("'''") && trimmed.split("'''").length % 2 === 0)) {
      inMultiline = trimmed.includes('"""') ? '"""' : "'''";
    }
    (current ? current.lines : preamble).push(line);
  }
  return { preamble, blocks };
}

function parseTomlServerName(header) {
  const match = /^mcp_servers\.("[^"]+"|'[^']+'|[A-Za-z0-9_-]+)(?:\.env)?$/.exec(header);
  if (!match) return null;
  const raw = match[1];
  return (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")) ? raw.slice(1, -1) : raw;
}

function isOurCodexBlock(blockLines) {
  const text = blockLines.join('\n');
  if (text.includes('AGENT_KIT:managed') || /AGENT_KIT\s*=\s*["']managed["']/.test(text)) return true;
  return text.includes(KIT_ROOT) || text.includes(ROOT_REAL);
}

function syncCodexConfig(file, servers, opts, { backup = false } = {}) {
  const exists = fs.existsSync(file);
  const raw = exists ? fs.readFileSync(file, 'utf8') : '';
  const { preamble, blocks } = raw ? splitTomlBlocks(raw) : { preamble: [], blocks: [] };

  const serverOwnership = new Map();
  for (const block of blocks) {
    const srvName = parseTomlServerName(block.header);
    if (!srvName) continue;
    const prev = serverOwnership.get(srvName);
    serverOwnership.set(srvName, prev === true || isOurCodexBlock(block.lines));
  }

  const changes = [];
  const nextBlocks = [];
  let hasFeatures = false;
  let hasCodexHooks = false;

  for (const block of blocks) {
    if (block.header === 'features') {
      hasFeatures = true;
      const lines = [...block.lines];
      hasCodexHooks = lines.some((l) => /^\s*codex_hooks\s*=/.test(l));
      if (!opts.uninstall && !hasCodexHooks) {
        lines.push('codex_hooks = true');
        changes.push('включить features.codex_hooks');
      }
      nextBlocks.push({ ...block, lines });
      continue;
    }
    const srvName = parseTomlServerName(block.header);
    if (srvName) {
      if (serverOwnership.get(srvName)) {
        if (!block.header.endsWith('.env') && (opts.uninstall || !servers[srvName])) changes.push(`убрать MCP ${srvName}`);
        continue;
      }
      nextBlocks.push(block);
      continue;
    }
    nextBlocks.push(block);
  }

  if (!opts.uninstall && !hasFeatures) {
    nextBlocks.unshift({ header: 'features', lines: ['[features]', 'codex_hooks = true'] });
    changes.push('добавить [features] codex_hooks = true');
  }

  if (!opts.uninstall) {
    for (const [name, server] of Object.entries(servers)) {
      if (serverOwnership.has(name) && !serverOwnership.get(name)) {
        warn(`пропускаю MCP ${name}: в ${file} уже есть чужой сервер с этим именем`);
        continue;
      }
      const rendered = renderCodexServerToml(name, server).trimEnd();
      const prevText = blocks
        .filter((b) => parseTomlServerName(b.header) === name)
        .map((b) => b.lines.join('\n').trim())
        .join('\n\n');
      if (prevText === rendered.trim()) {
        info(`MCP ${name} уже настроен в ${file}`);
      } else {
        changes.push(`${serverOwnership.has(name) ? 'обновить' : 'добавить'} MCP ${name}`);
      }
      nextBlocks.push({ header: `mcp_servers.${name}`, lines: rendered.split('\n') });
    }
  }

  const outSections = [];
  const preambleText = preamble.join('\n').trim();
  if (preambleText) outSections.push(preambleText);
  for (const block of nextBlocks) {
    const text = block.lines.join('\n').trim();
    if (text) outSections.push(text);
  }
  const nextRaw = outSections.length ? `${outSections.join('\n\n')}\n` : '';

  if (!changes.length && nextRaw === raw) return;
  if (!changes.length) return;
  act(opts, `${file}: ${changes.join(', ')}`, () => {
    if (backup && exists) backupFile(file, raw);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, nextRaw);
  });
}

function installCodex(loaded, opts) {
  const { kit, skills, vendor, agents, servers, hooks } = loaded;
  const codexAgents = agents.map(convertAgentForCodex);
  const skillsDir = opts.scope === 'user' ? path.join(os.homedir(), '.agents', 'skills') : path.join(opts.project, '.agents', 'skills');
  const codexDir = opts.scope === 'user' ? path.join(os.homedir(), '.codex') : path.join(opts.project, '.codex');
  const where = opts.scope === 'user' ? 'глобально (~/.agents/skills, ~/.codex)' : `проект ${opts.project}`;

  console.log(`agent-kit ${kit.version} → Codex, ${where}${opts.uninstall ? ', удаление' : ''}${opts.dryRun ? ' [dry-run: ничего не меняю]' : ''}`);
  const ownSkills = skills.filter((s) => !s.vendor).map((s) => s.name);
  console.log(
    [
      `Скилы: ${ownSkills.join(', ') || 'нет'}; внешние: ${vendor.skills.length} из ${vendor.names.length}`,
      `Субагенты: ${codexAgents.map((a) => a.name).join(', ') || 'нет'}`,
      `MCP: ${Object.keys(servers).join(', ') || 'нет'}`,
      `Хуки: ${Object.keys(hooks).join(', ') || 'нет'}.`,
    ].join('. '),
  );
  if (vendor.problems.length && !opts.uninstall) {
    warn(`внешние скилы: ${vendor.problems.join('; ')} — запустите node "${path.join(KIT_ROOT, 'scripts', 'vendor.mjs')}" и повторите установку`);
  }
  if (!opts.uninstall) for (const problem of nodeProblems()) warn(problem);

  syncSkills(skillsDir, skills, opts);
  syncAgents(path.join(codexDir, 'agents'), codexAgents, opts);
  syncCodexConfig(path.join(codexDir, 'config.toml'), servers, opts, { backup: opts.scope === 'user' });
  syncSettings(path.join(codexDir, 'hooks.json'), { hooks, overrideNames: [], removedOverrides: [] }, opts, { backup: opts.scope === 'user' });
}

// --- OpenCode: ~/.config/opencode или <проект>/.opencode + opencode.json

function parseJsonc(raw) {
  let out = '';
  let inStr = false;
  let escape = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inStr) {
      out += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    out += ch;
  }
  const noTrailing = out.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(noTrailing);
}

function convertAgentForOpencode(agent) {
  const { body, description } = parseFrontmatter(agent.content);
  const frontmatter = [
    '---',
    `description: ${JSON.stringify(description)}`,
    'mode: subagent',
    'permission:',
    '  edit: deny',
    '  bash:',
    '    "*": ask',
    '    "git status*": allow',
    '    "git diff*": allow',
    '    "git log*": allow',
    '---',
    '',
  ].join('\n');
  return { ...agent, content: `${frontmatter}${body}` };
}

function buildOpencodePlugin() {
  const nodeBin = stableNode();
  const routeScript = path.join(KIT_ROOT, 'scripts', 'route.mjs');
  const railsScript = path.join(KIT_ROOT, 'scripts', 'rails.mjs');
  return `// AGENT_KIT:managed
import { spawnSync } from 'node:child_process';

const NODE = ${JSON.stringify(nodeBin)};
const ROUTE = ${JSON.stringify(routeScript)};
const RAILS = ${JSON.stringify(railsScript)};
const EDIT_TOOLS = new Set(['edit', 'write', 'patch', 'multiedit']);

function runHook(script, args, payload) {
  const res = spawnSync(NODE, [script, ...args], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 30000,
  });
  return res.stdout?.trim() || '';
}

export const AgentKitPlugin = async ({ directory }) => ({
  'chat.message': async (_input, output) => {
    const text = (output.parts || []).map((p) => (p.type === 'text' ? p.text : '')).join('\\n').trim();
    if (!text) return;
    const hint = runHook(ROUTE, [], { prompt: text, cwd: directory });
    if (hint) output.parts.push({ type: 'text', text: \`\\n\\n\${hint}\` });
  },
  'tool.execute.after': async (input) => {
    const name = String(input.tool || '').toLowerCase();
    if (!EDIT_TOOLS.has(name)) return;
    const filePath = input.args?.filePath || input.args?.path || '';
    if (filePath) runHook(RAILS, ['post-edit'], { tool_name: input.tool, tool_input: { filePath }, cwd: directory });
  },
  event: async ({ event }) => {
    if (event?.type === 'session.idle') runHook(RAILS, ['stop'], { cwd: directory });
  },
});
`;
}

function syncOpencodePlugin(file, opts) {
  const exists = fs.existsSync(file);
  const current = exists ? fs.readFileSync(file, 'utf8') : null;
  const isOurs = current !== null && current.includes('AGENT_KIT:managed');
  if (opts.uninstall) {
    if (!exists) return;
    if (!isOurs) {
      warn(`пропускаю ${file}: чужой плагин без метки AGENT_KIT:managed`);
      return;
    }
    act(opts, `убрать плагин ${file}`, () => fs.rmSync(file, { force: true }));
    return;
  }
  if (exists && !isOurs) {
    warn(`пропускаю ${file}: там чужой файл без метки AGENT_KIT:managed`);
    return;
  }
  const next = buildOpencodePlugin();
  if (current === next) {
    info(`плагин OpenCode уже установлен (${file})`);
    return;
  }
  act(opts, `${exists ? 'обновить' : 'установить'} плагин OpenCode → ${file}`, () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next);
  });
}

function resolveOpencodeServer(server) {
  return {
    type: 'local',
    command: [server.command, ...server.args],
    environment: server.env,
    enabled: true,
  };
}

function isOurOpencodeServer(cfg) {
  if (cfg?.environment?.[MCP_MARK[0]] === MCP_MARK[1]) return true;
  return Array.isArray(cfg?.command) && cfg.command.some((part) => typeof part === 'string' && path.isAbsolute(part) && isInside(part));
}

function syncOpencodeConfig(file, servers, opts, { backup = false } = {}) {
  let raw = null;
  let config = {};
  if (fs.existsSync(file)) {
    raw = fs.readFileSync(file, 'utf8');
    try {
      config = parseJsonc(raw);
    } catch (error) {
      state.errors.push(`${file}: ${error.message}`);
      console.error(`✗ ${file} не читается как JSON/JSONC (${error.message}) — MCP не трогаю`);
      return;
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) config = {};
  }
  const mcp = config.mcp && typeof config.mcp === 'object' && !Array.isArray(config.mcp) ? { ...config.mcp } : {};
  const changes = [];
  for (const [name, current] of Object.entries(mcp)) {
    if (isOurOpencodeServer(current) && (opts.uninstall || !servers[name])) {
      delete mcp[name];
      changes.push(`убрать ${name}`);
    }
  }
  if (!opts.uninstall) {
    for (const [name, server] of Object.entries(servers)) {
      const target = resolveOpencodeServer(server);
      const current = mcp[name];
      if (current && !isOurOpencodeServer(current)) {
        warn(`пропускаю MCP ${name}: в ${file} уже есть чужой сервер с этим именем`);
        continue;
      }
      if (current && JSON.stringify(current) === JSON.stringify(target)) {
        info(`MCP ${name} уже настроен в ${file}`);
        continue;
      }
      mcp[name] = target;
      changes.push(`${current ? 'обновить' : 'добавить'} MCP ${name}`);
    }
  }
  if (!changes.length) return;
  const next = { ...config };
  if (Object.keys(mcp).length) next.mcp = mcp;
  else delete next.mcp;
  act(opts, `${file}: ${changes.join(', ')}`, () => {
    if (backup) backupFile(file, raw);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  });
}

function installOpencode(loaded, opts) {
  const { kit, skills, vendor, agents, servers } = loaded;
  const ocAgents = agents.map(convertAgentForOpencode);
  const baseDir = opts.scope === 'user' ? path.join(os.homedir(), '.config', 'opencode') : path.join(opts.project, '.opencode');
  const configDir = opts.scope === 'user' ? baseDir : opts.project;
  const jsonFile = path.join(configDir, 'opencode.json');
  const jsoncFile = path.join(configDir, 'opencode.jsonc');
  const configFile = !fs.existsSync(jsonFile) && fs.existsSync(jsoncFile) ? jsoncFile : jsonFile;
  const where = opts.scope === 'user' ? 'глобально (~/.config/opencode)' : `проект ${opts.project}`;

  console.log(`agent-kit ${kit.version} → OpenCode, ${where}${opts.uninstall ? ', удаление' : ''}${opts.dryRun ? ' [dry-run: ничего не меняю]' : ''}`);
  const ownSkills = skills.filter((s) => !s.vendor).map((s) => s.name);
  console.log(
    [
      `Скилы: ${ownSkills.join(', ') || 'нет'}; внешние: ${vendor.skills.length} из ${vendor.names.length}`,
      `Субагенты: ${ocAgents.map((a) => a.name).join(', ') || 'нет'}`,
      `MCP: ${Object.keys(servers).join(', ') || 'нет'}`,
      `Плагин: agent-kit.js (route + rails).`,
    ].join('. '),
  );
  if (vendor.problems.length && !opts.uninstall) {
    warn(`внешние скилы: ${vendor.problems.join('; ')} — запустите node "${path.join(KIT_ROOT, 'scripts', 'vendor.mjs')}" и повторите установку`);
  }
  if (!opts.uninstall) for (const problem of nodeProblems()) warn(problem);

  syncSkills(path.join(baseDir, 'skills'), skills, opts);
  syncAgents(path.join(baseDir, 'agents'), ocAgents, opts);
  syncOpencodePlugin(path.join(baseDir, 'plugins', 'agent-kit.js'), opts);
  syncOpencodeConfig(configFile, servers, opts, { backup: opts.scope === 'user' });
}

// --- Запуск ------------------------------------------------------------------

const opts = parseArgs(process.argv.slice(2));
if (opts.help || !opts.target) {
  console.log(HELP);
  process.exit(opts.help ? 0 : 2);
}
if (PLANNED[opts.target]) {
  console.log(`Цель ${opts.target} пока в планах (${PLANNED[opts.target]}). Сейчас доступны: claude-code, codex, opencode, antigravity.`);
  process.exit(2);
}
if (!['claude-code', 'codex', 'opencode', 'antigravity'].includes(opts.target)) fail(`неизвестная цель ${opts.target}. Доступны: claude-code, codex, opencode, antigravity`);

let loaded;
try {
  loaded = loadKit();
} catch (error) {
  fail(`не читается набор: ${error.message}`);
}
const { kit, skills, vendor, agents, servers, hooks } = loaded;

if (opts.scope === 'project' && !(fs.existsSync(opts.project) && fs.statSync(opts.project).isDirectory())) {
  fail(`нет папки проекта ${opts.project}`);
}

if (opts.target === 'antigravity') {
  installAntigravity(loaded, opts);
} else if (opts.target === 'codex') {
  installCodex(loaded, opts);
} else if (opts.target === 'opencode') {
  installOpencode(loaded, opts);
} else {
  const where = opts.scope === 'user' ? 'глобально (~/.claude)' : `проект ${opts.project}`;
  console.log(`agent-kit ${kit.version} → Claude Code, ${where}${opts.uninstall ? ', удаление' : ''}${opts.dryRun ? ' [dry-run: ничего не меняю]' : ''}`);
  const ownSkills = skills.filter((skill) => !skill.vendor).map((skill) => skill.name);
  console.log(
    [
      `Скилы: ${ownSkills.join(', ') || 'нет'}; внешние: ${vendor.skills.length} из ${vendor.names.length} (skillOverrides: name-only)`,
      `Субагенты: ${agents.map((agent) => agent.name).join(', ') || 'нет'}`,
      `MCP: ${Object.keys(servers).join(', ') || 'нет'}`,
      `Хуки: ${Object.keys(hooks).join(', ') || 'нет'}.`,
    ].join('. '),
  );
  if (vendor.problems.length && !opts.uninstall) {
    warn(`внешние скилы: ${vendor.problems.join('; ')} — запустите node "${path.join(KIT_ROOT, 'scripts', 'vendor.mjs')}" и повторите установку`);
  }
  if (!opts.uninstall) for (const problem of nodeProblems()) warn(problem);

  const claudeDir = opts.scope === 'user' ? path.join(os.homedir(), '.claude') : path.join(opts.project, '.claude');
  const removedVendor = syncSkills(path.join(claudeDir, 'skills'), skills, opts);
  syncAgents(path.join(claudeDir, 'agents'), agents, opts);
  if (opts.scope === 'user') syncUserMcp(servers, opts);
  else syncProjectMcp(opts.project, servers, opts);
  syncSettings(
    path.join(claudeDir, opts.scope === 'user' ? 'settings.json' : 'settings.local.json'),
    { hooks, overrideNames: opts.uninstall ? vendor.names : vendor.skills.map((skill) => skill.name), removedOverrides: removedVendor },
    opts,
    { backup: opts.scope === 'user' },
  );
}

console.log('');
const warnings = state.warnings.length ? ` Предупреждений: ${state.warnings.length}.` : '';
if (state.errors.length) console.log(`Готово с ошибками: ${state.errors.length}.${warnings}`);
else if (!state.changes) console.log(`Всё уже установлено, изменений нет.${warnings}`);
else console.log(`${opts.dryRun ? 'План' : 'Готово'}: изменений — ${state.changes}.${warnings}`);
if (!opts.uninstall && !opts.dryRun && !state.errors.length) {
  if (opts.target === 'antigravity') {
    console.log(
      `Дальше: плагин доступен со следующего хода в Antigravity (страница Customizations → agent-kit). Журнал маршрутизатора: ${path.join(KIT_ROOT, '.logs', 'route.jsonl')}.`,
    );
  } else if (opts.target === 'codex') {
    console.log(
      `Дальше: перезапустите Codex; скилы в ${opts.scope === 'user' ? '~/.agents/skills' : '.agents/skills'}, MCP и hooks в ${opts.scope === 'user' ? '~/.codex' : '.codex'}. Журнал маршрутизатора: ${path.join(KIT_ROOT, '.logs', 'route.jsonl')}.`,
    );
  } else if (opts.target === 'opencode') {
    console.log(
      `Дальше: перезапустите OpenCode; скилы, агенты и плагин в ${opts.scope === 'user' ? '~/.config/opencode' : '.opencode'}. Журнал маршрутизатора: ${path.join(KIT_ROOT, '.logs', 'route.jsonl')}.`,
    );
  } else {
    console.log(
      opts.scope === 'user'
        ? `Дальше: перезапустите Claude Code; claude mcp list — серверы ${Object.keys(servers).join(', ')} должны быть Connected; /agents — субагенты набора. Журнал маршрутизатора: ${path.join(KIT_ROOT, '.logs', 'route.jsonl')}.`
        : `Дальше: cd "${opts.project}" && claude — одобрите серверы из .mcp.json (${Object.keys(servers).join(', ')}); журнал маршрутизатора: ${path.join(KIT_ROOT, '.logs', 'route.jsonl')}.`,
    );
  }
}
process.exitCode = state.errors.length ? 1 : 0;