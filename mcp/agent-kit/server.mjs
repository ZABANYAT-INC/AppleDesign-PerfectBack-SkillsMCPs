#!/usr/bin/env node
// agent-kit — служебный MCP-сервер набора.
// Транспорт stdio: JSON-RPC 2.0, одно сообщение на строку. Без зависимостей.
// stdout — только протокол, логи — в stderr.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = path.resolve(process.env.AGENT_KIT_ROOT || path.join(HERE, '..', '..'));
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_NAME = 64;
const MAX_DESCRIPTION = 1024;
const MIN_DESCRIPTION = 40;
const ICON = { ok: '✓', warning: '!', error: '✗' };
const SERVER_INFO = { name: 'agent-kit', version: readKit().data.version || '0.0.0' };

const TOOLS = [
  {
    name: 'kit_status',
    title: 'Проверка сборки agent-kit',
    description:
      'Показывает состав набора agent-kit (скилы, внешние скилы, субагенты, MCP-серверы) и проверяет его: frontmatter SKILL.md ' +
      '(name, description), совпадение name с папкой, внешние скилы на закреплённых коммитах, frontmatter субагентов, ' +
      'файлы MCP-серверов из kit.json. Только чтение.',
    inputSchema: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: 'Проверить только этот скил (имя папки в skills/).' },
        format: { type: 'string', enum: ['text', 'json'], description: 'Формат ответа: text (по умолчанию) или json.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
];

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const log = (message) => process.stderr.write(`[agent-kit] ${message}\n`);
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const rel = (file) => path.relative(KIT_ROOT, file) || '.';
const short = (text, max = 110) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// --- Проверка набора --------------------------------------------------------

function readKit() {
  const file = path.join(KIT_ROOT, 'kit.json');
  try {
    return { file, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (error) {
    return { file, data: {}, error: error.message };
  }
}

function parseFrontmatter(text) {
  const source = text.replace(/^\uFEFF/, '');
  const match = source.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return null;
  const fields = {};
  const risky = [];
  let key = null;
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$/);
    if (pair) {
      key = pair[1];
      let value = (pair[2] ?? '').trim();
      if (/^[>|][+-]?$/.test(value)) value = '';
      else if (value.length >= 2 && /^(["']).*\1$/.test(value)) value = value.slice(1, -1);
      else if (/: |\s#/.test(value)) risky.push(key);
      fields[key] = value;
    } else if (key && /^[ \t]+\S/.test(line)) {
      fields[key] = fields[key] ? `${fields[key]} ${line.trim()}` : line.trim();
    }
  }
  return { fields, risky, body: source.slice(match[0].length) };
}

function finalize(item) {
  item.status = item.issues.some((i) => i.level === 'error') ? 'error' : item.issues.length ? 'warning' : 'ok';
  return item;
}

function inspectSkill(skillsDir, dir) {
  const file = path.join(skillsDir, dir, 'SKILL.md');
  const skill = { name: dir, declaredName: '', description: '', file: rel(file), status: 'ok', issues: [] };
  const issue = (level, message) => skill.issues.push({ level, message });
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    issue('error', 'нет файла SKILL.md');
    return finalize(skill);
  }
  const frontmatter = parseFrontmatter(text);
  if (!frontmatter) {
    issue('error', 'в начале файла нет frontmatter (блок между строками ---)');
    return finalize(skill);
  }
  const { fields, risky, body } = frontmatter;
  skill.declaredName = fields.name || '';
  skill.description = fields.description || '';
  if (!skill.declaredName) {
    issue('error', 'во frontmatter нет name');
  } else {
    if (skill.declaredName !== dir) issue('error', `name «${skill.declaredName}» не совпадает с папкой «${dir}»`);
    if (!NAME_RE.test(skill.declaredName)) issue('error', 'name: только строчные латинские буквы, цифры и одиночные дефисы');
    if (skill.declaredName.length > MAX_NAME) issue('error', `name длиннее ${MAX_NAME} символов`);
  }
  if (!skill.description) issue('error', 'во frontmatter нет description');
  else if (skill.description.length > MAX_DESCRIPTION) issue('error', `description длиннее ${MAX_DESCRIPTION} символов (${skill.description.length})`);
  else if (skill.description.length < MIN_DESCRIPTION) issue('warning', 'description слишком короткое — агенту трудно понять, когда применять скил');
  for (const key of risky) issue('warning', `${key}: значение с «: » или « #» без кавычек — YAML может прочитать его неверно`);
  if (!body.trim()) issue('warning', 'после frontmatter нет инструкций');
  return finalize(skill);
}

function inspectServers(kit) {
  return Object.entries(kit.mcpServers || {}).map(([name, config]) => {
    const server = { name, description: config?.description || '', status: 'ok', issues: [] };
    const issue = (level, message) => server.issues.push({ level, message });
    if (!NAME_RE.test(name)) issue('warning', 'имя сервера лучше писать строчными латинскими буквами, цифрами и дефисами');
    if (!config?.command) issue('error', 'не указан command');
    for (const arg of config?.args || []) {
      if (typeof arg !== 'string' || !arg.includes('${KIT_ROOT}')) continue;
      const file = path.normalize(arg.replaceAll('${KIT_ROOT}', KIT_ROOT));
      if (!fs.existsSync(file)) issue('error', `нет файла ${rel(file)}`);
    }
    return finalize(server);
  });
}

// Внешние скилы из vendor/vendor.lock.json: скачаны ли и с тем ли коммитом (node scripts/vendor.mjs).
function inspectVendor(kit, issues) {
  const lockFile = path.join(KIT_ROOT, kit.vendor || 'vendor/vendor.lock.json');
  if (!fs.existsSync(lockFile)) return { total: 0, ok: 0, skills: [] };
  let lock;
  try {
    lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  } catch (error) {
    issues.push({ level: 'error', file: rel(lockFile), message: `не читается: ${error.message}` });
    return { total: 0, ok: 0, skills: [] };
  }
  const skills = (lock.sources || []).flatMap((source) =>
    (source.skills || []).map((skill) => {
      const dir = path.join(path.dirname(lockFile), 'skills', skill.name);
      let meta = null;
      try {
        meta = JSON.parse(fs.readFileSync(path.join(dir, '.vendor.json'), 'utf8'));
      } catch {
        meta = null;
      }
      const status = !fs.existsSync(path.join(dir, 'SKILL.md')) ? 'missing' : meta?.commit === source.commit ? 'ok' : 'stale';
      return { name: skill.name, repo: source.repo, status, when: skill.when || '' };
    }),
  );
  const missing = skills.filter((skill) => skill.status === 'missing').map((skill) => skill.name);
  const stale = skills.filter((skill) => skill.status === 'stale').map((skill) => skill.name);
  if (missing.length) issues.push({ level: 'warning', file: rel(lockFile), message: `не скачаны: ${missing.join(', ')} — node scripts/vendor.mjs` });
  if (stale.length) issues.push({ level: 'warning', file: rel(lockFile), message: `другой коммит: ${stale.join(', ')} — node scripts/vendor.mjs` });
  return { total: skills.length, ok: skills.filter((skill) => skill.status === 'ok').length, skills };
}

// Субагенты agents/<name>.md: frontmatter name (= имя файла) и description.
function inspectAgents(kit, issues) {
  const dir = path.join(KIT_ROOT, kit.agentsDir || 'agents');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((file) => file.endsWith('.md')).sort();
  } catch {
    return [];
  }
  return files.map((file) => {
    const where = rel(path.join(dir, file));
    const frontmatter = parseFrontmatter(fs.readFileSync(path.join(dir, file), 'utf8'));
    const name = frontmatter?.fields.name || '';
    if (!frontmatter) issues.push({ level: 'error', file: where, message: 'нет frontmatter' });
    else if (!name) issues.push({ level: 'error', file: where, message: 'во frontmatter нет name' });
    else if (`${name}.md` !== file) issues.push({ level: 'error', file: where, message: `name «${name}» не совпадает с именем файла` });
    if (frontmatter && !frontmatter.fields.description) issues.push({ level: 'error', file: where, message: 'во frontmatter нет description' });
    return { name: name || file.replace(/\.md$/, ''), description: frontmatter?.fields.description || '' };
  });
}

function report(kit, skills, mcpServers, issues, vendor = { total: 0, ok: 0, skills: [] }, agents = []) {
  const all = [...issues, ...skills.flatMap((s) => s.issues), ...mcpServers.flatMap((s) => s.issues)];
  return {
    kit,
    summary: {
      skills: skills.length,
      vendorSkills: vendor.total,
      agents: agents.length,
      mcpServers: mcpServers.length,
      errors: all.filter((i) => i.level === 'error').length,
      warnings: all.filter((i) => i.level === 'warning').length,
    },
    skills,
    vendor,
    agents,
    mcpServers,
    issues,
  };
}

function collect() {
  const kit = readKit();
  const issues = [];
  if (kit.error) issues.push({ level: 'error', file: 'kit.json', message: `kit.json не читается: ${kit.error}` });
  const skillsDir = path.join(KIT_ROOT, kit.data.skillsDir || 'skills');
  let dirs = [];
  try {
    dirs = fs
      .readdirSync(skillsDir)
      .filter((entry) => !entry.startsWith('.'))
      .filter((entry) => {
        try {
          return fs.statSync(path.join(skillsDir, entry)).isDirectory();
        } catch {
          return false;
        }
      })
      .sort();
  } catch (error) {
    issues.push({ level: 'error', file: rel(skillsDir), message: `папка скилов не читается: ${error.message}` });
  }
  const skills = dirs.map((dir) => inspectSkill(skillsDir, dir));
  const byName = new Map();
  for (const skill of skills) {
    if (skill.declaredName) byName.set(skill.declaredName, [...(byName.get(skill.declaredName) || []), skill]);
  }
  for (const [name, list] of byName) {
    if (list.length < 2) continue;
    for (const skill of list) {
      skill.issues.push({ level: 'error', message: `name «${name}» повторяется в ${list.length} скилах` });
      finalize(skill);
    }
  }
  const kitInfo = { name: kit.data.name || 'agent-kit', version: kit.data.version || '?', root: KIT_ROOT };
  const vendor = inspectVendor(kit.data, issues);
  const agents = inspectAgents(kit.data, issues);
  return report(kitInfo, skills, inspectServers(kit.data), issues, vendor, agents);
}

function formatText(r) {
  const lines = [
    `${r.kit.name} ${r.kit.version} — ${r.kit.root}`,
    `Скилов: ${r.summary.skills}, MCP-серверов: ${r.summary.mcpServers}. Ошибок: ${r.summary.errors}, предупреждений: ${r.summary.warnings}.`,
  ];
  if (r.skills.length) {
    lines.push('', 'Скилы:');
    for (const s of r.skills) lines.push(`${ICON[s.status]} ${s.name} — ${short(s.description || '(нет описания)')}`);
  }
  if (r.vendor?.total) {
    lines.push('', `Внешние скилы (vendor, skillOverrides name-only): ${r.vendor.ok} из ${r.vendor.total} на закреплённых коммитах.`);
    for (const s of r.vendor.skills) lines.push(`${s.status === 'ok' ? ICON.ok : ICON.warning} ${s.name} — ${short(s.when || s.repo)}`);
  }
  if (r.agents?.length) {
    lines.push('', 'Субагенты:');
    for (const a of r.agents) lines.push(`· ${a.name} — ${short(a.description || '(нет описания)')}`);
  }
  if (r.mcpServers.length) {
    lines.push('', 'MCP-серверы:');
    for (const s of r.mcpServers) lines.push(`${ICON[s.status]} ${s.name} — ${short(s.description || '(нет описания)')}`);
  }
  const problems = [
    ...r.issues.map((i) => ({ where: i.file, ...i })),
    ...r.skills.flatMap((s) => s.issues.map((i) => ({ where: s.file, ...i }))),
    ...r.mcpServers.flatMap((s) => s.issues.map((i) => ({ where: `kit.json → mcpServers.${s.name}`, ...i }))),
  ];
  lines.push('');
  if (!problems.length) {
    lines.push('Проблем не найдено.');
  } else {
    lines.push('Проблемы:');
    for (const p of problems) lines.push(`${ICON[p.level]} ${p.where}: ${p.message}`);
  }
  return lines.join('\n');
}

// --- MCP ---------------------------------------------------------------------

const toolResult = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });

function callTool(params) {
  const name = params?.name;
  const args = params?.arguments ?? {};
  if (name !== 'kit_status') throw new RpcError(-32602, `Неизвестный инструмент: ${name}`);
  if (args.skill !== undefined && typeof args.skill !== 'string') return toolResult('skill должен быть строкой', true);
  if (args.format !== undefined && !['text', 'json'].includes(args.format)) return toolResult('format: text или json', true);
  try {
    let result = collect();
    if (args.skill) {
      const skill = result.skills.find((s) => s.name === args.skill);
      if (!skill) {
        const known = result.skills.map((s) => s.name).join(', ') || 'нет';
        return toolResult(`Скил «${args.skill}» не найден. Есть: ${known}.`, true);
      }
      result = report(result.kit, [skill], [], []);
    }
    return toolResult(args.format === 'json' ? JSON.stringify(result, null, 2) : formatText(result));
  } catch (error) {
    log(`kit_status: ${error.stack || error.message}`);
    return toolResult(`Не удалось проверить набор: ${error.message}`, true);
  }
}

function initialize(params) {
  const requested = params?.protocolVersion;
  const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
  const client = params?.clientInfo ? `${params.clientInfo.name} ${params.clientInfo.version ?? ''}`.trim() : 'клиент без clientInfo';
  log(`initialize: ${client}, протокол ${requested ?? '—'} → ${protocolVersion}`);
  return {
    protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: SERVER_INFO,
    instructions: 'Служебный сервер набора agent-kit. kit_status — состав и проверка скилов и MCP-серверов набора (только чтение).',
  };
}

function handle(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const hasId = Object.hasOwn(message, 'id');
  if (typeof message.method !== 'string') {
    // Ответы клиента на запросы сервера (сервер их не отправляет) — игнорируем.
    if (hasId && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))) return null;
    return { jsonrpc: '2.0', id: hasId ? message.id : null, error: { code: -32600, message: 'Invalid Request' } };
  }
  if (!hasId) {
    if (message.method === 'notifications/initialized') log('клиент готов');
    return null;
  }
  const { id, method, params } = message;
  try {
    switch (method) {
      case 'initialize':
        return { jsonrpc: '2.0', id, result: initialize(params) };
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
      case 'tools/call':
        return { jsonrpc: '2.0', id, result: callTool(params) };
      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  } catch (error) {
    if (!(error instanceof RpcError)) log(`${method}: ${error.stack || error.message}`);
    return { jsonrpc: '2.0', id, error: { code: error instanceof RpcError ? error.code : -32603, message: error.message } };
  }
}

process.stdout.on('error', () => process.exit(0));
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (Array.isArray(message)) {
    const responses = message.map(handle).filter(Boolean);
    if (responses.length) send(responses);
    return;
  }
  const response = handle(message);
  if (response) send(response);
});
input.on('close', () => log('stdin закрыт — завершаюсь'));
log(`запущен (Node ${process.version}), KIT_ROOT=${KIT_ROOT}`);