#!/usr/bin/env node
// rails — хуки Claude Code, которые держат рельсы проекта.
//   PostToolUse (Edit|Write|MultiEdit): node rails.mjs post-edit — Biome форматирует и линтит изменённый файл;
//     что не исправилось само, возвращается модели как замечание.
//   Stop: node rails.mjs stop — если в сессии правились файлы проекта, гоняет check-all (типы, линт, границы, unit).
//     Красное — просит модель доделать (не больше 2 раз подряд), потом только предупреждает пользователя.
//     Шаг не запустился из-за окружения (версия Node и т. п.) — модель не держит, пользователю одно предупреждение за сессию.
// Работает только в проектах кита (есть PROJECT.md) или с AGENT_KIT_RAILS=on; AGENT_KIT_RAILS=off — выключить.
// Любая ошибка — тихий выход с кодом 0: хук не должен ломать работу.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAll, formatReport } from './check-all.mjs';
import { binPath, excerpt, findPackageRoot, isMain, rel, run } from './lib/common.mjs';

const STATE_DIR = path.join(os.tmpdir(), 'agent-kit');
const MAX_BLOCKS = 2;
const SKIP_DIRS = /(^|[\\/])(node_modules|\.git|dist|build|\.next|\.astro|\.vercel|\.output|coverage|\.logs)([\\/]|$)/;
const BIOME_EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts', '.json', '.jsonc', '.css', '.graphql', '.gql', '.astro', '.vue', '.svelte', '.html']);

const mode = () => (process.env.AGENT_KIT_RAILS ?? '').toLowerCase();
const isAgyInput = (input, agyFlag = false) => Boolean(agyFlag || input?.hookEventName || input?.conversationId);
const sessionOf = (input) => input?.session_id || input?.conversationId;

function ensureNodeDirInPath() {
  const dir = path.dirname(process.execPath);
  const parts = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (!parts.includes(dir)) process.env.PATH = [...parts, dir].join(path.delimiter);
}

// Корень пакета, если это проект кита: PROJECT.md в корне пакета или до трёх уровней выше.
export function railsRoot(start) {
  if (mode() === 'off') return null;
  const root = findPackageRoot(start);
  if (!root) return null;
  if (mode() === 'on') return root;
  let dir = root;
  for (let i = 0; i < 4; i += 1) {
    if (fs.existsSync(path.join(dir, 'PROJECT.md'))) return root;
    const parent = path.dirname(dir);
    if (parent === dir || dir === os.homedir()) break;
    dir = parent;
  }
  return null;
}

const stateFile = (sessionId) => path.join(STATE_DIR, `rails-${String(sessionId || 'default').replace(/[^\w-]/g, '_')}.json`);

function readState(sessionId) {
  try {
    return { roots: {}, ...JSON.parse(fs.readFileSync(stateFile(sessionId), 'utf8')) };
  } catch {
    return { roots: {} };
  }
}

function writeState(sessionId, state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(stateFile(sessionId), JSON.stringify({ ...state, updated: Date.now() }));
}

// Отпечаток рабочего дерева: git status + время и размер изменённых файлов (без .logs).
export function treeFingerprint(root) {
  const hash = crypto.createHash('sha1');
  const status = run('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: root, timeout: 10000 });
  if (status.code === 0) {
    for (const line of status.stdout.split('\n').filter(Boolean)) {
      const file = line.slice(3).split(' -> ').pop().replace(/^"|"$/g, '');
      if (SKIP_DIRS.test(file)) continue;
      let stat = null;
      try {
        stat = fs.statSync(path.join(root, file));
      } catch {
        stat = null;
      }
      hash.update(`${line.slice(0, 2)} ${file} ${stat ? `${stat.mtimeMs}:${stat.size}` : 'gone'}\n`);
    }
    return hash.digest('hex');
  }
  // Без git: время и размер файлов в src/ и конфигов в корне.
  const stack = [root];
  let count = 0;
  while (stack.length && count < 5000) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (SKIP_DIRS.test(entry.name) || entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) {
        if (dir !== root || ['src', 'app', 'tests', 'public'].includes(entry.name)) stack.push(full);
      } else {
        const stat = fs.statSync(full);
        hash.update(`${rel(root, full)} ${stat.mtimeMs}:${stat.size}\n`);
        count += 1;
      }
    }
  }
  return hash.digest('hex');
}

// ---------- PostToolUse ----------

// Строки репортёра github → «✗ файл:строка:колонка правило — сообщение».
export function biomeIssues(output, root) {
  const lines = [];
  for (const match of output.matchAll(/^::(error|warning|notice) title=([^,]*),file=([^,]*),line=(\d+),endLine=\d+,col=(\d+)[^:]*::(.*)$/gm)) {
    const [, level, rule, file, line, col, message] = match;
    const where = path.isAbsolute(file) ? path.relative(root, file) : file;
    lines.push(`${level === 'error' ? '✗' : '!'} ${where}:${line}:${col} ${rule} — ${message.trim()}`);
  }
  return lines.slice(0, 20).join('\n') + (lines.length > 20 ? `\n… +${lines.length - 20}` : '');
}

function extractEditedFiles(input) {
  const args = input?.tool_input && typeof input.tool_input === 'object' ? input.tool_input : (input?.toolCall?.args ?? {});
  const raw = [];
  for (const key of ['file_path', 'filePath', 'Path', 'TargetFile', 'path', 'filename']) {
    if (typeof args[key] === 'string' && args[key].trim()) raw.push(args[key].trim());
  }
  if (Array.isArray(args.files)) {
    for (const item of args.files) {
      if (typeof item === 'string' && item.trim()) raw.push(item.trim());
      else if (item && typeof item === 'object') {
        const p = item.file_path ?? item.filePath ?? item.path ?? item.Path;
        if (typeof p === 'string' && p.trim()) raw.push(p.trim());
      }
    }
  }
  const patches = [
    typeof input?.tool_input === 'string' ? input.tool_input : null,
    typeof args.patch === 'string' ? args.patch : null,
    typeof args.patchText === 'string' ? args.patchText : null,
    typeof args.input === 'string' ? args.input : null,
    typeof args.diff === 'string' ? args.diff : null,
  ];
  for (const text of patches) {
    if (!text || !text.includes('*** ')) continue;
    for (const match of text.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+)$/gm)) {
      const candidate = match[1].trim().replace(/^["']|["']$/g, '');
      if (candidate) raw.push(candidate);
    }
  }
  const seen = new Set();
  const files = [];
  for (const item of raw) {
    const file = !path.isAbsolute(item) && input?.cwd ? path.resolve(input.cwd, item) : item;
    if (!path.isAbsolute(file) || seen.has(file) || SKIP_DIRS.test(file)) continue;
    seen.add(file);
    try {
      if (fs.statSync(file).isFile()) files.push(file);
    } catch {
      // удалённый или несуществующий файл
    }
  }
  return files;
}

export function postEdit(input, { agy = false } = {}) {
  const isAgy = isAgyInput(input, agy);
  const failOut = isAgy ? {} : null;
  if (isAgy && input?.error) return {};
  const files = extractEditedFiles(input);
  if (!files.length) return failOut;

  const sessionId = sessionOf(input);
  let state = null;
  const issues = [];

  for (const file of files) {
    const root = railsRoot(path.dirname(file));
    if (!root) continue;
    state ??= readState(sessionId);
    state.roots[root] = { ...(state.roots[root] ?? {}), dirty: true };

    const biome = binPath(root, 'biome');
    if (!biome || !BIOME_EXT.has(path.extname(file).toLowerCase())) continue;
    // Biome ждёт путь внутри корня без символических ссылок (/tmp → /private/tmp на macOS), иначе падает.
    const realRoot = fs.realpathSync(root);
    const relFile = path.relative(realRoot, fs.realpathSync(file));
    if (relFile.startsWith('..')) continue;
    const result = run(biome, ['check', '--write', '--no-errors-on-unmatched', '--files-ignore-unknown=true', '--reporter=github', relFile], { cwd: realRoot, timeout: 20000 });
    if (result.code === 0 || result.timedOut || result.error) continue;
    const output = `${result.stdout}\n${result.stderr}`.trim();
    // Сбой самого Biome — не повод останавливать модель.
    if (/Biome encountered an unexpected error/.test(output)) continue;
    const reason = `[agent-kit rails] Biome could not auto-fix ${relFile} — fix these, do not disable the rule:\n${biomeIssues(output, realRoot) || excerpt(output, 25)}`;
    issues.push({ file: relFile, reason });
  }

  if (!state) return failOut;
  if (!issues.length) {
    writeState(sessionId, state);
    return failOut;
  }
  if (!isAgy) {
    writeState(sessionId, state);
    return { decision: 'block', reason: issues.map((item) => item.reason).join('\n\n') };
  }
  let pending = Array.isArray(state.pendingBiome) ? state.pendingBiome : [];
  for (const item of issues) {
    pending = pending.filter((existing) => existing.file !== item.file);
    pending.push(item);
  }
  state.pendingBiome = pending.slice(-5);
  writeState(sessionId, state);
  return {};
}

export function postInvocation(input) {
  const sessionId = sessionOf(input);
  const state = readState(sessionId);
  if (!Array.isArray(state.pendingBiome) || !state.pendingBiome.length) return {};
  const text = state.pendingBiome.map((item) => item.reason).join('\n\n');
  state.pendingBiome = [];
  writeState(sessionId, state);
  return { injectSteps: [{ systemMessage: { systemMessage: text } }] };
}

// ---------- Stop ----------

export function stop(input, { checkAllFn = checkAll, agy = false } = {}) {
  const isAgy = isAgyInput(input, agy);
  if (isAgy && input?.terminationReason && input.terminationReason !== 'NO_TOOL_CALL') return {};
  const sessionId = sessionOf(input);
  const state = readState(sessionId);
  const roots = Object.entries(state.roots).filter(([, info]) => info.dirty);
  if (!roots.length) return isAgy ? {} : null;
  const active = Boolean(input?.stop_hook_active || input?.continuationActive);
  const red = [];
  const env = [];
  for (const [root, info] of roots.slice(0, 2)) {
    if (!fs.existsSync(root) || !railsRoot(root)) {
      delete state.roots[root];
      continue;
    }
    const fp = treeFingerprint(root);
    if (fp === info.greenFp) {
      state.roots[root] = { ...info, dirty: false };
      continue;
    }
    // Модель остановилась снова, ничего не поменяв после нашей просьбы, или просьб уже достаточно — не держим.
    const stuck = active && fp === info.redFp;
    if (stuck || (info.blocks ?? 0) >= MAX_BLOCKS) {
      red.push({ root, text: info.redText ?? 'check-all is red', final: true });
      state.roots[root] = { ...info, dirty: false, blocks: 0 };
      continue;
    }
    const report = checkAllFn(root, { timeout: 150, budget: roots.length > 1 ? 130 : 260, lines: 20 });
    const failed = report.steps.filter((step) => step.status === 'fail');
    if (report.ok || !failed.length) {
      // Не все шаги успели — зелёным не считаем, при следующей остановке проверим снова.
      const complete = !report.steps.some((step) => step.incomplete);
      state.roots[root] = complete ? { dirty: false, greenFp: treeFingerprint(root), blocks: 0 } : { dirty: true, blocks: 0 };
      // Красного нет, но шаг не запустился из-за окружения (версия Node…): модели тут чинить нечего — не держим её,
      // человеку говорим один раз за сессию.
      const blocked = report.steps.filter((step) => step.status === 'env');
      if (blocked.length && !state.envWarned?.[root]) {
        env.push({ root, text: blocked.map((step) => `${step.id}: ${step.note}`).join('; ') });
        state.envWarned = { ...state.envWarned, [root]: true };
      }
      continue;
    }
    const text = formatReport(report, { quiet: true });
    state.roots[root] = { ...info, dirty: true, redFp: fp, redText: text, blocks: (info.blocks ?? 0) + 1 };
    red.push({ root, text, final: false });
  }
  writeState(sessionId, state);
  const envMessage = env.length
    ? `agent-kit: часть проверок не запускается из-за окружения, код проекта ни при чём — ${env.map((item) => (env.length > 1 || roots.length > 1 ? `${path.basename(item.root)}: ${item.text}` : item.text)).join('; ')}`
    : null;
  if (!red.length) return isAgy ? {} : envMessage ? { systemMessage: envMessage } : null;
  const pending = red.filter((item) => !item.final);
  if (pending.length) {
    return {
      decision: isAgy ? 'continue' : 'block',
      reason: `[agent-kit rails] check-all is red after your changes. Fix the causes (never silence a rule; record real exceptions in PROJECT.md → Decisions), then finish.\n${pending
        .map((item) => (red.length > 1 ? `${item.root}\n${item.text}` : item.text))
        .join('\n\n')}`,
    };
  }
  if (isAgy) return {};
  const redMessage = `agent-kit: check-all всё ещё красный (${red.map((item) => path.basename(item.root)).join(', ')}) — подробности в .logs/check-all/`;
  return { systemMessage: envMessage ? `${redMessage}\n${envMessage}` : redMessage };
}

// ---------- Запуск ----------

async function readStdin() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const args = process.argv.slice(2);
  const agyFlag = args.includes('--antigravity');
  const command = args.find((arg) => !arg.startsWith('-'));
  if (mode() === 'off' || !['post-edit', 'post-invocation', 'stop'].includes(command)) {
    if (agyFlag) process.stdout.write('{}');
    return;
  }
  ensureNodeDirInPath();
  let isAgy = agyFlag;
  try {
    const input = JSON.parse((await readStdin()) || '{}');
    isAgy = isAgyInput(input, agyFlag);
    const output =
      command === 'post-edit'
        ? postEdit(input, { agy: isAgy })
        : command === 'post-invocation'
          ? postInvocation(input)
          : stop(input, { agy: isAgy });
    if (isAgy) process.stdout.write(JSON.stringify(output ?? {}));
    else if (output) process.stdout.write(JSON.stringify(output));
  } catch (error) {
    process.stderr.write(`agent-kit rails: ${error.message}\n`);
    if (isAgy) process.stdout.write('{}');
  }
}

if (isMain(import.meta.url)) main().finally(() => (process.exitCode = 0));
