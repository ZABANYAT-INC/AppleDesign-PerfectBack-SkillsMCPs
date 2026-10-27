#!/usr/bin/env node
// Установщик agent-kit.
//   node scripts/install.mjs claude-code [--scope project|user] [--project <папка>] [--copy] [--uninstall] [--dry-run] [--claude-bin <путь>]
// Ставит скилы (ссылки или копии), MCP-серверы и хуки маршрутизатора.
// Повторный запуск безопасен: своё обновляет, чужое не трогает, ссылки на удалённые из набора скилы убирает.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKER = '.agent-kit-managed';
const IS_WINDOWS = process.platform === 'win32';

const PLANNED = {
  codex: 'скилы → ~/.agents/skills, MCP → ~/.codex/config.toml',
  opencode: 'скилы → ~/.config/opencode/skills, MCP → ~/.config/opencode/opencode.json',
  antigravity: 'скилы → ~/.gemini/config/skills, MCP → ~/.gemini/config/mcp_config.json',
  'claude-desktop': 'скилы → ZIP в Customize → Skills, MCP → claude_desktop_config.json',
  chatgpt: 'скилы → Plugins → Skills, MCP → приложения/плагины',
};

const HELP = `Установка agent-kit.

  node scripts/install.mjs claude-code [параметры]

Параметры:
  --scope project|user   project (по умолчанию): <проект>/.claude/skills, <проект>/.mcp.json,
                         хуки — в <проект>/.claude/settings.local.json
                         user: ~/.claude/skills, «claude mcp add --scope user», хуки — в ~/.claude/settings.json
                         (перед правкой — копия в ~/.claude/backups)
  --project <папка>      папка проекта для --scope project (по умолчанию текущая)
  --copy                 копировать скилы вместо символических ссылок
  --uninstall            удалить установленное этим набором
  --dry-run              только показать план, ничего не менять
  --claude-bin <путь>    путь к claude CLI (по умолчанию claude из PATH)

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

const expand = (value) =>
  typeof value === 'string' && value.includes('${KIT_ROOT}') ? path.normalize(value.replaceAll('${KIT_ROOT}', KIT_ROOT)) : value;

function resolveServer(config) {
  const server = {
    type: 'stdio',
    command: config.command === 'node' ? stableNode() : expand(config.command),
    args: (config.args || []).map(expand),
  };
  const env = Object.fromEntries(Object.entries(config.env || {}).map(([key, value]) => [key, expand(value)]));
  if (Object.keys(env).length) server.env = env;
  return server;
}

function loadKit() {
  const kit = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'kit.json'), 'utf8'));
  const skillsDir = path.join(KIT_ROOT, kit.skillsDir || 'skills');
  const skills = fs
    .readdirSync(skillsDir)
    .filter((name) => !name.startsWith('.') && fs.existsSync(path.join(skillsDir, name, 'SKILL.md')))
    .sort()
    .map((name) => ({ name, source: path.join(skillsDir, name) }));
  const servers = Object.fromEntries(Object.entries(kit.mcpServers || {}).map(([name, config]) => [name, resolveServer(config)]));
  return { kit, skills, servers, hooks: resolveHooks(kit.hooks) };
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
  const parts = [config?.command, ...(Array.isArray(config?.args) ? config.args : [])];
  return parts.some((part) => typeof part === 'string' && path.isAbsolute(part) && isInside(part));
}

function isOurHook(hook) {
  return typeof hook?.command === 'string' && (hook.command.includes(KIT_ROOT) || hook.command.includes(ROOT_REAL));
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

function syncSkills(destDir, skills, opts) {
  const wanted = new Set(skills.map((skill) => skill.name));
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
  }
  if (opts.uninstall) return;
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

// --- Хуки: settings.local.json проекта или ~/.claude/settings.json -----------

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

function syncHooks(file, hooks, opts, { backup = false } = {}) {
  let raw = null;
  let settings = {};
  if (fs.existsSync(file)) {
    raw = fs.readFileSync(file, 'utf8');
    try {
      settings = JSON.parse(raw);
    } catch (error) {
      state.errors.push(`${file}: ${error.message}`);
      console.error(`✗ ${file} не читается как JSON (${error.message}) — хуки не трогаю`);
      return;
    }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      state.errors.push(`${file}: ожидался объект JSON`);
      console.error(`✗ ${file}: ожидался объект JSON — хуки не трогаю`);
      return;
    }
  }
  const wanted = opts.uninstall ? [] : hookKeys(hooks, false);
  if (JSON.stringify(hookKeys(settings.hooks, true)) === JSON.stringify(wanted)) {
    if (wanted.length) info(`хуки уже подключены в ${file}`);
    return;
  }
  const next = { ...settings };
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
  const events = Object.keys(hooks).join(', ');
  act(opts, `${file}: ${opts.uninstall ? 'убрать' : 'подключить'} хуки ${events}`, () => {
    if (backup && raw !== null) {
      const dir = path.join(path.dirname(file), 'backups');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${path.basename(file)}.agent-kit-${stamp}.bak`), raw, { mode: 0o600 });
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  });
}

// --- Запуск ------------------------------------------------------------------

const opts = parseArgs(process.argv.slice(2));
if (opts.help || !opts.target) {
  console.log(HELP);
  process.exit(opts.help ? 0 : 2);
}
if (PLANNED[opts.target]) {
  console.log(`Цель ${opts.target} пока в планах (${PLANNED[opts.target]}). Сейчас доступна: claude-code.`);
  process.exit(2);
}
if (opts.target !== 'claude-code') fail(`неизвестная цель ${opts.target}. Доступна: claude-code`);

let loaded;
try {
  loaded = loadKit();
} catch (error) {
  fail(`не читается набор: ${error.message}`);
}
const { kit, skills, servers, hooks } = loaded;

if (opts.scope === 'project' && !(fs.existsSync(opts.project) && fs.statSync(opts.project).isDirectory())) {
  fail(`нет папки проекта ${opts.project}`);
}

const where = opts.scope === 'user' ? 'глобально (~/.claude)' : `проект ${opts.project}`;
console.log(`agent-kit ${kit.version} → Claude Code, ${where}${opts.uninstall ? ', удаление' : ''}${opts.dryRun ? ' [dry-run: ничего не меняю]' : ''}`);
console.log(
  `Скилы: ${skills.map((s) => s.name).join(', ') || 'нет'}. MCP: ${Object.keys(servers).join(', ') || 'нет'}. Хуки: ${Object.keys(hooks).join(', ') || 'нет'}.`,
);

const skillsDir = opts.scope === 'user' ? path.join(os.homedir(), '.claude', 'skills') : path.join(opts.project, '.claude', 'skills');
syncSkills(skillsDir, skills, opts);
if (opts.scope === 'user') syncUserMcp(servers, opts);
else syncProjectMcp(opts.project, servers, opts);
if (opts.scope === 'user') syncHooks(path.join(os.homedir(), '.claude', 'settings.json'), hooks, opts, { backup: true });
else syncHooks(path.join(opts.project, '.claude', 'settings.local.json'), hooks, opts);

console.log('');
const warnings = state.warnings.length ? ` Предупреждений: ${state.warnings.length}.` : '';
if (state.errors.length) console.log(`Готово с ошибками: ${state.errors.length}.${warnings}`);
else if (!state.changes) console.log(`Всё уже установлено, изменений нет.${warnings}`);
else console.log(`${opts.dryRun ? 'План' : 'Готово'}: изменений — ${state.changes}.${warnings}`);
if (!opts.uninstall && !opts.dryRun && !state.errors.length) {
  console.log(
    opts.scope === 'user'
      ? 'Дальше: claude mcp get agent-kit — сервер должен быть в списке; в любом проекте спросите «Проверь сборку».'
      : `Дальше: cd "${opts.project}" && claude — одобрите сервер agent-kit из .mcp.json; маршрутизатор пишет журнал в ${path.join(KIT_ROOT, '.logs', 'route.jsonl')}.`,
  );
}
process.exitCode = state.errors.length ? 1 : 0;