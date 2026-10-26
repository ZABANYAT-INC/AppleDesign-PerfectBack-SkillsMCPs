#!/usr/bin/env node
// Дымовой тест MCP-сервера agent-kit по stdio: node scripts/test-mcp.mjs

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'mcp', 'agent-kit', 'server.mjs');

let failed = 0;
let nextId = 1;
let stderr = '';
let buffer = '';
const waiting = new Map();

function check(name, ok, details) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (!ok) {
    failed += 1;
    if (details) console.log(`     ${details}`);
  }
}

const child = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'] });
child.stdout.setEncoding('utf8');
child.stderr.setEncoding('utf8');
child.stderr.on('data', (chunk) => {
  stderr += chunk;
});
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      check('stdout содержит только JSON-RPC', false, line);
      continue;
    }
    const resolve = waiting.get(message.id);
    waiting.delete(message.id);
    resolve?.(message);
  }
});

const write = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
const textOf = (response) => response?.result?.content?.[0]?.text ?? '';

function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`нет ответа на ${method} за 5 с`)), 5000);
    waiting.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    write({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
  });
}

let output = '';
try {
  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test-mcp', version: '0.1.0' },
  });
  check('initialize', init.result?.protocolVersion === '2025-06-18' && Boolean(init.result?.capabilities?.tools), JSON.stringify(init));
  write({ jsonrpc: '2.0', method: 'notifications/initialized' });

  const ping = await request('ping');
  check('ping', Boolean(ping.result) && Object.keys(ping.result).length === 0, JSON.stringify(ping));

  const list = await request('tools/list', {});
  const names = (list.result?.tools ?? []).map((tool) => tool.name);
  check('tools/list → kit_status', names.includes('kit_status'), JSON.stringify(list));

  const call = await request('tools/call', { name: 'kit_status', arguments: {} });
  output = textOf(call);
  check('kit_status выполняется', call.result?.isError === false, JSON.stringify(call));

  const json = await request('tools/call', { name: 'kit_status', arguments: { format: 'json' } });
  let parsed = null;
  try {
    parsed = JSON.parse(textOf(json));
  } catch {
    parsed = null;
  }
  check(
    'kit_status format=json: ошибок нет, kit-status на месте',
    parsed?.summary?.errors === 0 && parsed.skills.some((s) => s.name === 'kit-status'),
    textOf(json),
  );

  const one = await request('tools/call', { name: 'kit_status', arguments: { skill: 'kit-status' } });
  check('kit_status skill=kit-status', one.result?.isError === false && textOf(one).includes('kit-status'), textOf(one));

  const missing = await request('tools/call', { name: 'kit_status', arguments: { skill: 'no-such-skill' } });
  check('неизвестный скил → isError', missing.result?.isError === true, JSON.stringify(missing));

  const badTool = await request('tools/call', { name: 'no_such_tool', arguments: {} });
  check('неизвестный инструмент → -32602', badTool.error?.code === -32602, JSON.stringify(badTool));

  const badMethod = await request('no/such/method', {});
  check('неизвестный метод → -32601', badMethod.error?.code === -32601, JSON.stringify(badMethod));
} catch (error) {
  check('обмен с сервером', false, error.message);
} finally {
  child.stdin.end();
}

const exitCode = await new Promise((resolve) => {
  if (child.exitCode !== null) {
    resolve(child.exitCode);
    return;
  }
  const timer = setTimeout(() => {
    child.kill();
    resolve('не завершился за 3 с');
  }, 3000);
  child.on('exit', (code) => {
    clearTimeout(timer);
    resolve(code);
  });
});
check('сервер завершается после закрытия stdin', exitCode === 0, `код выхода: ${exitCode}`);

if (output) console.log(`\n--- kit_status ---\n${output}`);
if (failed) console.log(`\n--- stderr сервера ---\n${stderr}`);
console.log(failed ? `\nПровалено проверок: ${failed}` : '\nВсе проверки пройдены.');
process.exitCode = failed ? 1 : 0;