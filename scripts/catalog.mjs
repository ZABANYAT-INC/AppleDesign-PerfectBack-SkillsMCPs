#!/usr/bin/env node
// Каталог модулей: оценивает их стоимость в токенах, проверяет пресеты и записывает tokens в skills/web/catalog.json.
//   node scripts/catalog.mjs           пересчитать и записать
//   node scripts/catalog.mjs --check   только проверить (код 1 при ошибках), ничего не записывать
// Оценка грубая: ≈4 символа латиницы или ≈2,5 символа кириллицы на токен.

import fs from 'node:fs';
import path from 'node:path';
import { WEB_DIR, compileTrigger } from './route.mjs';

const CATALOG_FILE = path.join(WEB_DIR, 'catalog.json');
const checkOnly = process.argv.includes('--check');
const catalog = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
const errors = [];
const warnings = [];

export const estimateTokens = (text) => Math.ceil([...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) < 128 ? 0.25 : 0.4), 0));

// Модули
const rows = [];
for (const [id, module] of Object.entries(catalog.modules)) {
  const file = path.join(WEB_DIR, 'modules', `${id}.md`);
  const exists = fs.existsSync(file);
  const tokens = exists ? estimateTokens(fs.readFileSync(file, 'utf8')) : null;
  module.tokens = tokens;
  rows.push([id, exists ? String(tokens) : '—', exists ? '' : 'не написан']);
}

// Проверки: скрипт или субагент должны существовать
const KIT_ROOT = path.resolve(WEB_DIR, '..', '..');
for (const [id, check] of Object.entries(catalog.checks ?? {})) {
  if (check.script && !fs.existsSync(path.join(KIT_ROOT, 'scripts', check.script))) errors.push(`проверка ${id}: нет scripts/${check.script}`);
  if (check.agent && !fs.existsSync(path.join(KIT_ROOT, 'agents', `${check.agent}.md`))) errors.push(`проверка ${id}: нет agents/${check.agent}.md`);
  if (check.args && !check.script) errors.push(`проверка ${id}: args без script`);
  if (!check.text) warnings.push(`проверка ${id}: нет text`);
}

// Внешние скилы модулей должны быть в vendor/vendor.lock.json
let vendorNames = new Set();
try {
  const lock = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'vendor', 'vendor.lock.json'), 'utf8'));
  vendorNames = new Set(lock.sources.flatMap((source) => (source.skills ?? []).map((skill) => skill.name)));
} catch (error) {
  warnings.push(`vendor/vendor.lock.json не читается: ${error.message}`);
}
for (const [id, module] of Object.entries(catalog.modules)) {
  for (const name of module.skills ?? []) if (!vendorNames.has(name)) errors.push(`модуль ${id}: скила ${name} нет в vendor/vendor.lock.json`);
}

// Пресеты
const ids = new Set(catalog.presets.map((p) => p.id));
const expandModule = (entry, preset) => {
  const raw = entry.split('?')[0];
  if (raw.includes('{profile}')) return ['astro', 'next'].map((p) => raw.replace('{profile}', p));
  if (raw.includes('{motion}')) return Object.keys(preset.pick ?? {});
  return [raw];
};
for (const preset of catalog.presets) {
  const where = `пресет ${preset.id}`;
  for (const entry of preset.load ?? []) {
    for (const id of expandModule(entry, preset)) if (!catalog.modules[id]) errors.push(`${where}: модуль ${id} не описан в modules`);
  }
  for (const id of Object.keys(preset.pick ?? {})) if (!catalog.modules[id]) errors.push(`${where}: рецепт ${id} не описан в modules`);
  for (const id of preset.combine ?? []) if (!ids.has(id)) errors.push(`${where}: combine → нет пресета ${id}`);
  for (const id of preset.checks ?? []) if (!catalog.checks?.[id]) errors.push(`${where}: нет проверки ${id} в checks`);
  const seen = new Set();
  for (const trigger of Object.values(preset.triggers ?? {}).flat()) {
    if (!/^[\p{L}\p{N}*= ]+$/u.test(trigger)) warnings.push(`${where}: в триггере «${trigger}» есть знаки кроме букв, цифр, * и =`);
    if (!compileTrigger(trigger).length) errors.push(`${where}: пустой триггер «${trigger}»`);
    if (seen.has(trigger)) warnings.push(`${where}: триггер «${trigger}» повторяется`);
    seen.add(trigger);
  }
}

// Стоимость пресетов: худший случай по подстановкам
const cost = (id) => catalog.modules[id]?.tokens ?? 0;
const presetRows = catalog.presets.map((preset) => {
  const modules = [...new Set((preset.load ?? []).flatMap((entry) => expandModule(entry, preset)))];
  const worst = modules.reduce((sum, id) => sum + cost(id), 0);
  return [preset.id, String(worst), modules.join(', ')];
});

// Сам оркестратор
const skill = fs.readFileSync(path.join(WEB_DIR, 'SKILL.md'), 'utf8');
const description = /^description:\s*"?(.*?)"?\s*$/m.exec(skill)?.[1] ?? '';

const table = (head, body) => {
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  return [head, ...body].map((r) => r.map((c, i) => c.padEnd(widths[i])).join('  ')).join('\n');
};
console.log(table(['модуль', '≈токенов', ''], rows));
console.log(`\n${table(['пресет', '≈токенов (максимум)', 'модули'], presetRows)}`);
console.log(`\nweb: описание в списке скилов ≈${estimateTokens(description)} токенов, SKILL.md целиком ≈${estimateTokens(skill)}.`);
for (const w of warnings) console.log(`! ${w}`);
for (const e of errors) console.log(`✗ ${e}`);
if (!checkOnly && !errors.length) {
  fs.writeFileSync(CATALOG_FILE, `${JSON.stringify(catalog, null, 2)}\n`);
  console.log('✓ catalog.json обновлён');
}
process.exitCode = errors.length ? 1 : 0;
