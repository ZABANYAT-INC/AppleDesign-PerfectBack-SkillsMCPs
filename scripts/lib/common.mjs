// Общие помощники скриптов agent-kit: поиск проекта, запуск команд, аргументы, журналы, локальный сервер.
// Только встроенные модули Node. Пакеты проекта (playwright и т. п.) ищем в node_modules самого проекта.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const IS_WINDOWS = process.platform === 'win32';

// Скрипт запущен напрямую (node file.mjs), а не импортирован.
export function isMain(importMetaUrl) {
  try {
    return fs.realpathSync(process.argv[1] ?? '') === fs.realpathSync(fileURLToPath(importMetaUrl));
  } catch {
    return false;
  }
}

// ---------- Аргументы ----------

// spec: { name: 'bool' | 'string' | 'number' | 'list' }; list — через запятую или повтором флага.
// positional — сколько аргументов без флага принимает скрипт; лишние и неизвестные «-x» — ошибка, а не имя файла.
// После «--» всё позиционное (файл, начинающийся с «-»).
export function parseArgs(argv, spec, usage = '', { positional = Infinity } = {}) {
  const opts = { _: [] };
  for (const [name, type] of Object.entries(spec)) if (type === 'list') opts[name] = [];
  const die = (message) => {
    console.error(`✗ ${message}${usage ? `\n\n${usage}` : ''}`);
    process.exit(2);
  };
  for (let i = 0; i < argv.length; i += 1) {
    let arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--') {
      opts._.push(...argv.slice(i + 1));
      break;
    }
    if (/^-[^-\d]/.test(arg)) die(`неизвестный параметр ${arg}`);
    if (!arg.startsWith('--')) {
      opts._.push(arg);
      continue;
    }
    let inline = null;
    if (arg.includes('=')) [arg, inline] = [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)];
    const name = arg.slice(2);
    const type = spec[name];
    if (!type) die(`неизвестный параметр ${arg}`);
    if (type === 'bool') {
      opts[name] = inline === null ? true : !/^(0|false|no|off)$/i.test(inline);
      continue;
    }
    const value = inline ?? argv[(i += 1)];
    if (value === undefined || (inline === null && value.startsWith('--'))) die(`нужно значение для ${arg}`);
    if (type === 'number') {
      const number = Number(value);
      if (!Number.isFinite(number)) die(`${arg}: нужно число`);
      opts[name] = number;
    } else if (type === 'list') opts[name].push(...value.split(',').map((s) => s.trim()).filter(Boolean));
    else opts[name] = value;
  }
  if (opts._.length > positional) die(`лишние аргументы: ${opts._.slice(positional).join(' ')}`);
  return opts;
}

// ---------- Проект ----------

export const readJson = (file, fallback = null) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

// Ближайшая папка с package.json; не выше корня git-репозитория и домашней папки.
export function findPackageRoot(start = process.cwd()) {
  const home = os.homedir();
  let dir = path.resolve(start);
  for (let depth = 0; depth < 12; depth += 1) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    if (fs.existsSync(path.join(dir, '.git')) || dir === home) return null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

export function readPackage(root) {
  return readJson(path.join(root, 'package.json'), {}) ?? {};
}

export function detectPM(root) {
  const pkg = readPackage(root);
  const declared = /^(pnpm|npm|yarn|bun)@/.exec(pkg.packageManager ?? '');
  if (declared) return declared[1];
  if (fs.existsSync(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(root, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(root, 'bun.lock')) || fs.existsSync(path.join(root, 'bun.lockb'))) return 'bun';
  return 'npm';
}

export const hasDep = (pkg, name) => Boolean(pkg.dependencies?.[name] || pkg.devDependencies?.[name] || pkg.peerDependencies?.[name]);

export function detectFramework(root) {
  const pkg = readPackage(root);
  if (hasDep(pkg, 'astro')) return 'astro';
  if (hasDep(pkg, 'next')) return 'next';
  return null;
}

// Исполняемый файл из node_modules/.bin проекта или null.
export function binPath(root, name) {
  const file = path.join(root, 'node_modules', '.bin', IS_WINDOWS ? `${name}.cmd` : name);
  return fs.existsSync(file) ? file : null;
}

export function resolveFrom(root, id) {
  try {
    return createRequire(path.join(root, 'package.json')).resolve(id);
  } catch {
    return null;
  }
}

// Импорт первого найденного пакета (например, @playwright/test или playwright). Сначала — из node_modules самого
// проекта: Node ищет и в родительских папках, а там может лежать чужая версия.
export async function importFrom(root, ids) {
  const own = path.join(root, 'node_modules') + path.sep;
  const found = ids.map((id) => ({ id, file: resolveFrom(root, id) })).filter((item) => item.file);
  const pick = found.find((item) => fs.realpathSync(item.file).startsWith(fs.realpathSync(path.join(root, 'node_modules')) + path.sep) || item.file.startsWith(own)) ?? found[0];
  if (!pick) return null;
  return { ...pick, mod: await import(pathToFileURL(pick.file).href) };
}

// ---------- Команды ----------

export const stripAnsi = (text) => String(text ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g, '');

const quoteWin = (arg) => (/^[\w\-.:\\/=@+,]+$/.test(arg) ? arg : `"${String(arg).replace(/"/g, '\\"')}"`);

// Синхронный запуск с захватом вывода. Никогда не бросает: ошибка — в поле error.
export function run(cmd, args = [], { cwd, env, timeout = 300000, input } = {}) {
  const started = Date.now();
  const shell = IS_WINDOWS && /\.(cmd|bat)$/i.test(cmd) ? true : IS_WINDOWS && !path.isAbsolute(cmd);
  const result = spawnSync(shell ? [cmd, ...args].map(quoteWin).join(' ') : cmd, shell ? [] : args, {
    cwd,
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', ...env },
    encoding: 'utf8',
    timeout,
    input,
    shell,
    maxBuffer: 64 * 1024 * 1024,
  });
  const timedOut = result.error?.code === 'ETIMEDOUT' || (result.signal === 'SIGTERM' && Date.now() - started >= timeout - 50);
  return {
    code: result.status ?? (timedOut ? 124 : 1),
    stdout: stripAnsi(result.stdout),
    stderr: stripAnsi(result.stderr),
    ms: Date.now() - started,
    timedOut,
    error: result.error && !timedOut ? result.error.message : null,
  };
}

// Есть ли команда в PATH (без запуска).
export function commandExists(name) {
  const exts = IS_WINDOWS ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  return (process.env.PATH || '').split(path.delimiter).some((dir) => dir && exts.some((ext) => fs.existsSync(path.join(dir, name + ext.toLowerCase())) || fs.existsSync(path.join(dir, name + ext))));
}

// Полный путь команды из PATH (с разыменованными ссылками) или null.
export function whichCommand(name) {
  const exts = IS_WINDOWS ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) {
      const file = dir && path.join(dir, name + ext.toLowerCase());
      try {
        if (file && fs.statSync(file).isFile()) return fs.realpathSync(file);
      } catch {
        // нет здесь — дальше по PATH
      }
    }
  }
  return null;
}

// Архитектура исполняемого файла по заголовку: Mach-O или ELF → 'x64' | 'arm64'; скрипт, universal или неизвестное → null.
export function binaryArch(file) {
  let header;
  try {
    const fd = fs.openSync(file, 'r');
    header = Buffer.alloc(20);
    fs.readSync(fd, header, 0, 20, 0);
    fs.closeSync(fd);
  } catch {
    return null;
  }
  if (header.readUInt32LE(0) === 0xfeedfacf) return { 0x01000007: 'x64', 0x0100000c: 'arm64' }[header.readUInt32LE(4)] ?? null;
  if (header.readUInt32BE(0) === 0x7f454c46) return { 0x3e: 'x64', 0xb7: 'arm64' }[header.readUInt16LE(18)] ?? null;
  return null;
}

const versionAtLeast = (version, min) => {
  const a = version.replace(/^v/, '').split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
};

// Минимальный Node для генераторов профилей (engines закреплённых версий): Astro 7.4 — >=22.23.4, Next.js 16 — >=20.9.0.
export const NODE_MIN = { astro: '22.23.4', next: '20.9.0' };

// Проблемы окружения для проектов кита. blocking — с этим проект не соберётся или проверки упадут не по вине кода.
// Параметры можно подменить (тесты); по умолчанию — текущий node и pnpm из PATH.
export function toolchainProblems({ node = process.versions.node, arch = process.arch, platform = process.platform, pnpmArch, translated, profiles = Object.keys(NODE_MIN) } = {}) {
  const problems = [];
  for (const profile of profiles) {
    if (NODE_MIN[profile] && !versionAtLeast(node, NODE_MIN[profile])) {
      problems.push({ blocking: true, text: `Node ${node} не подходит профилю ${profile} (нужна ${NODE_MIN[profile]}+) — поставьте Node 24 LTS` });
    }
  }
  const major = Number(node.replace(/^v/, '').split('.')[0]);
  if (!(major === 22 || major === 24 || major >= 26)) {
    problems.push({ blocking: false, text: `Node ${node} не LTS: dependency-cruiser (шаг boundaries в check-all) на нём не запускается — поставьте Node 24 LTS` });
  }
  const pnpm = pnpmArch === undefined ? binaryArch(whichCommand('pnpm') ?? '') : pnpmArch;
  if (pnpm && pnpm !== arch) {
    problems.push({ blocking: true, text: `pnpm собран под ${pnpm}, а node — под ${arch}: pnpm поставит нативные модули (Biome, Rolldown, Tailwind) не той архитектуры, и они не загрузятся. Поставьте pnpm под этот node: npm i -g pnpm` });
  }
  const rosetta = translated ?? (platform === 'darwin' && arch === 'x64' && spawnSync('sysctl', ['-in', 'sysctl.proc_translated'], { encoding: 'utf8' }).stdout?.trim() === '1');
  if (rosetta) problems.push({ blocking: false, text: 'node x64 работает под Rosetta на Apple Silicon — сборки и проверки медленнее; поставьте arm64-сборку Node' });
  return problems;
}

export function pmRun(pm, script, extra = []) {
  // Нет нужного менеджера в PATH — npm run выполнит те же скрипты package.json.
  if (pm !== 'npm' && !commandExists(pm)) pm = 'npm';
  // pnpm/yarn/bun принимают аргументы сразу, npm — после «--».
  if (pm === 'npm') return ['npm', ['run', script, ...(extra.length ? ['--', ...extra] : [])]];
  return [pm, ['run', script, ...extra]];
}

export function pmExec(pm) {
  return { pnpm: ['pnpm', ['dlx']], yarn: ['yarn', ['dlx']], bun: ['bunx', []], npm: ['npx', ['--yes']] }[pm] ?? ['npx', ['--yes']];
}

// Выдержка из длинного вывода: сначала блоки с ошибками (×, error, FAIL, TS2322…), потом хвост с итогом.
const IMPORTANT = /(^|\s)(×|✖|✗|✘)\s|\b(error|ERROR|Error|FAIL|failed|Failed|TS\d{4}|AssertionError|Expected|Received|Cannot find|is not assignable)\b/;
const NOISE = /\bDEPRECATED\b|^\s*i\s/;

export function excerpt(text, max = 30) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line, i, all) => line || (i > 0 && all[i - 1]));
  if (lines.length <= max) return lines.join('\n').trim();
  const blocks = [];
  let current = [];
  for (const line of lines) {
    if (!line) {
      if (current.length) blocks.push(current);
      current = [];
    } else current.push(line);
  }
  if (current.length) blocks.push(current);
  const tail = lines.filter(Boolean).slice(-3);
  const picked = [];
  let used = 0;
  for (const block of blocks) {
    if (NOISE.test(block[0]) || !block.some((line) => IMPORTANT.test(line))) continue;
    const room = max - tail.length - 1 - used;
    if (room <= 0) break;
    const part = block.slice(0, room);
    picked.push(...part, '');
    used += part.length + 1;
  }
  if (!picked.length) {
    const head = Math.ceil(max * 0.6);
    return [...lines.slice(0, head), `… (${lines.length - max} строк пропущено)`, ...lines.slice(-(max - head))].join('\n').trim();
  }
  const shown = picked.filter((line) => !tail.includes(line));
  return [...shown, `… (полный вывод длиннее на ${Math.max(0, lines.length - used)} строк)`, ...tail].join('\n').trim();
}

// Диагностика Biome (обычный вывод): «файл:строка:кол правило ━━━» и через пару строк «× сообщение» →
// одна строка на замечание. Нет диагностик Biome — null.
export function biomeDiagnostics(text, max = 20) {
  const lines = stripAnsi(text).split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const head = /^(\S+?)(?::(\d+):(\d+))? ((?:lint|assist|format|parse|syntax|check)[\w/.-]*|format)\b.*━/.exec(lines[i]);
    if (!head) continue;
    const [, file, line, col, category] = head;
    let message = '';
    let level = '✗';
    for (let j = i + 1; j < Math.min(lines.length, i + 6); j += 1) {
      const m = /^\s*([×!i])\s+(.+)$/.exec(lines[j]);
      if (m) {
        level = m[1] === '×' ? '✗' : '!';
        message = m[2].trim();
        break;
      }
    }
    if (category === 'format') message = message || 'not formatted';
    out.push(`${level} ${file}${line ? `:${line}:${col}` : ''} ${category} — ${message.replace(/^Formatter would have printed the following content:?$/, 'not formatted (run the format script)')}`);
  }
  if (!out.length) return null;
  const errors = out.filter((line) => line.startsWith('✗'));
  const ordered = [...errors, ...out.filter((line) => !line.startsWith('✗'))];
  return ordered.slice(0, max).join('\n') + (ordered.length > max ? `\n… +${ordered.length - max}` : '');
}

// ---------- Журналы ----------

// <проект>/.logs/<sub>; внутри .logs кладём .gitignore со «*», чтобы журналы не попадали в git.
export function logDir(root, sub) {
  const base = path.join(root, '.logs');
  const dir = sub ? path.join(base, sub) : base;
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(base, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  return dir;
}

export const rel = (root, file) => path.relative(root, file).split(path.sep).join('/') || '.';

export function slug(text) {
  return (
    String(text)
      .replace(/^https?:\/\/[^/]+/, '')
      .replace(/[?#].*$/, '')
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase() || 'home'
  );
}

// ---------- Локальный сервер ----------

const URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?\/?[^\s'"\\<>]*/;
// Строки про чужой сервер: «already running at …», «alongside the one …», «port … in use».
const FOREIGN_URL = /already running|alongside|in use|is used/i;

// Адрес поднятого сервера из его вывода (только целые строки): сначала строка «Local …» (Vite, Astro, Next),
// иначе первый адрес в строке не про чужой сервер. Astro под агентом пишет JSON с «\n» внутри — обратная косая
// черта адрес обрывает. null — адреса пока нет.
export function serverUrl(output) {
  const text = String(output ?? '');
  const lines = text.slice(0, text.lastIndexOf('\n') + 1);
  const tidy = (url) => url.replace('0.0.0.0', 'localhost').replace(/[).,;]+$/, '');
  const local = new RegExp(`\\bLocal\\b:?\\s+(${URL_RE.source})`).exec(lines);
  if (local) return tidy(local[1]);
  for (const line of lines.split('\n')) {
    if (FOREIGN_URL.test(line)) continue;
    const match = URL_RE.exec(line);
    if (match) return tidy(match[0]);
  }
  return null;
}

export async function waitForUrl(url, timeout = 60000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
      if (response.status < 500) return true;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error.cause?.code ?? error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${url} не ответил за ${Math.round(timeout / 1000)} с (${last})`);
}

export async function isUp(url) {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
    return response.status < 500;
  } catch {
    return false;
  }
}

// Astro 7 под ИИ-агентом (CLAUDECODE и т. п.) сам уводит astro dev/preview в фон: печатает адрес и выходит,
// а сервер остаётся жить после скрипта (или подхватывается чужой, со старой сборкой).
// --ignore-lock — штатный разовый сервер на переднем плане, его можно погасить. Другим командам флаг не добавляем.
export function foregroundArgs(root, script) {
  const command = String(readPackage(root).scripts?.[script] ?? '');
  const last = command.split(/&&|\|\||;/).pop().trim();
  if (!/^(?:(?:pnpm|npm|yarn|bun)\s+(?:exec\s+|run\s+)?|npx\s+|bunx\s+)?astro\s+(?:dev|preview)\b/.test(last)) return [];
  return /--ignore-lock|--background/.test(last) ? [] : ['--ignore-lock'];
}

// Запускает скрипт package.json (dev, preview, start) и ждёт адрес из его вывода.
export async function startServer(root, script, { timeout = 120000, logFile } = {}) {
  const pm = detectPM(root);
  const [cmd, args] = pmRun(pm, script, foregroundArgs(root, script));
  const child = spawn(IS_WINDOWS ? [cmd, ...args].join(' ') : cmd, IS_WINDOWS ? [] : args, {
    cwd: root,
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', BROWSER: 'none' },
    detached: !IS_WINDOWS,
    shell: IS_WINDOWS,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const log = logFile ? fs.createWriteStream(logFile) : null;
  const stop = () =>
    new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once('exit', () => resolve());
      try {
        if (IS_WINDOWS) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
        else process.kill(-child.pid, 'SIGTERM');
      } catch {
        resolve();
      }
      setTimeout(() => {
        try {
          if (!IS_WINDOWS) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // уже завершён
        }
        resolve();
      }, 4000).unref();
    });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${cmd} ${args.join(' ')}: адрес не появился за ${Math.round(timeout / 1000)} с\n${excerpt(output, 20)}`)), timeout);
    const onData = (chunk) => {
      const text = stripAnsi(chunk.toString());
      output += text;
      log?.write(text);
      const found = serverUrl(output);
      if (found) {
        clearTimeout(timer);
        resolve(found);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`${cmd} ${args.join(' ')} завершился с кодом ${code}\n${excerpt(output, 20)}`));
    });
  }).catch(async (error) => {
    await stop();
    throw error;
  });
  try {
    await waitForUrl(url, timeout);
  } catch (error) {
    await stop();
    throw error;
  }
  return { url, stop, output: () => output };
}

// ---------- PROJECT.md ----------

// Профиль из PROJECT.md (astro | next) или по зависимостям.
export function projectProfile(root) {
  const file = path.join(root, 'PROJECT.md');
  if (fs.existsSync(file)) {
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(file, 'utf8'));
    const value = front && /^\s*profile\s*:\s*["']?([\w-]+)/m.exec(front[1]);
    const map = { showcase: 'astro', astro: 'astro', app: 'next', next: 'next', nextjs: 'next' };
    if (value && map[value[1].toLowerCase()]) return map[value[1].toLowerCase()];
  }
  return detectFramework(root);
}
