#!/usr/bin/env node
// optimize-3d — сжатие модели glTF/GLB по бюджетам 3d/pipeline и отчёт «до/после».
//   node optimize-3d.mjs in.glb [out.glb] [--configurator] [--keep-parts] [--jsx src/widgets/x/model.tsx]
//   node optimize-3d.mjs public/models --check        только проверить бюджеты (файл или папка)
// Сжатие — glTF Transform CLI (закреплённая версия через npx): dedup, prune, weld, simplify, instance, resize,
// Meshopt и WebP. Статистика считается без зависимостей (lib/gltf.mjs).

import fs from 'node:fs';
import path from 'node:path';
import { binPath, excerpt, findPackageRoot, isMain, logDir, parseArgs, rel, run } from './lib/common.mjs';
import { gltfStats } from './lib/gltf.mjs';

export const TOOLS = { gltfTransform: '@gltf-transform/cli@4.5.1', gltfjsx: 'gltfjsx@6.5.3' };

const USAGE = `optimize-3d — сжать модель и проверить бюджеты (3d/pipeline).

  node optimize-3d.mjs <in.glb|in.gltf> [out.glb] [параметры]
  node optimize-3d.mjs <файл|папка> --check

  out.glb               куда записать (по умолчанию <имя>.optimized.glb рядом с исходником)
  --configurator        бюджет 3 МБ вместо 1,5 МБ и сохранить части (как --keep-parts)
  --keep-parts          не склеивать меши и узлы, не сводить материалы в палитру — части остаются
                        адресуемыми по именам (смена цвета, разнесённый вид, анимация частей)
  --no-simplify         не упрощать геометрию (--simplify false) — для гладких силуэтов и тонких деталей
  --compress meshopt    meshopt (по умолчанию) | draco | quantize | none
  --textures webp       webp (по умолчанию) | avif | ktx2 (нужен KTX-Software) | auto (формат исходника)
  --texture-size 2048   максимальная сторона текстуры
  --budget-mb 1.5       свой бюджет размера, МБ
  --max-tris 100000     свой бюджет треугольников
  --jsx <файл.tsx>      ещё и типизированный компонент R3F (gltfjsx --types)
  --check               не сжимать, только статистика и бюджеты
  --json                отчёт в JSON
Код выхода: 0 — в бюджете, 1 — бюджет превышен или сжатие упало, 2 — неверные параметры.`;

const MB = 1024 * 1024;
const COMPRESS = new Set(['meshopt', 'draco', 'quantize', 'none']);
const TEXTURES = new Set(['webp', 'avif', 'ktx2', 'auto']);

export function budgets(opts = {}) {
  return {
    bytes: Math.round((opts.budgetMb ?? (opts.configurator ? 3 : 1.5)) * MB),
    triangles: opts.maxTris ?? 100000,
    texture: opts.textureSize ?? 2048,
    drawCalls: { warn: 100, error: 300 },
  };
}

// Проверка статистики против бюджетов: [{ id, ok, level, text }].
export function evaluate(stats, limits) {
  const out = [];
  const add = (id, level, text) => out.push({ id, level, text });
  add('size', stats.bytes <= limits.bytes ? 'ok' : 'error', `${fmtBytes(stats.bytes)} ${stats.bytes <= limits.bytes ? '≤' : '>'} ${fmtBytes(limits.bytes)}`);
  add('triangles', stats.triangles <= limits.triangles ? 'ok' : 'error', `${fmtCount(stats.triangles)} ${stats.triangles <= limits.triangles ? '≤' : '>'} ${fmtCount(limits.triangles)}`);
  add('textures', stats.maxTexture <= limits.texture ? 'ok' : 'error', stats.textures.length ? `max ${stats.maxTexture}px ${stats.maxTexture <= limits.texture ? '≤' : '>'} ${limits.texture}px` : 'none');
  const dc = stats.drawCalls;
  add('draw calls', dc > limits.drawCalls.error ? 'error' : dc > limits.drawCalls.warn ? 'warn' : 'ok', `${dc}${dc > limits.drawCalls.warn ? ` > ${limits.drawCalls.warn} — join meshes or instance` : ''}`);
  return out;
}

export const fmtBytes = (bytes) => (bytes >= MB ? `${(bytes / MB).toFixed(2)} MB` : `${Math.round(bytes / 1024)} KB`);
const fmtCount = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n));
const texSummary = (stats) => {
  if (!stats.textures.length) return '—';
  const formats = [...new Set(stats.textures.map((t) => t.format))].join('/');
  return `${stats.textures.length} · max ${stats.maxTexture}px · ${formats}`;
};

export function optimizeArgs(input, output, opts) {
  const args = ['--yes', TOOLS.gltfTransform, 'optimize', input, output];
  args.push('--compress', opts.compress === 'none' ? 'false' : (opts.compress ?? 'meshopt'));
  args.push('--texture-compress', opts.textures ?? 'webp');
  args.push('--texture-size', String(opts.textureSize ?? 2048));
  if (opts.noSimplify) args.push('--simplify', 'false');
  if (opts.keepParts) args.push('--join-named', 'false', '--flatten', 'false', '--palette', 'false');
  return args;
}

function report(rows, before, after, limits, out) {
  const lines = [];
  const verdict = evaluate(after ?? before, limits);
  const mark = { ok: '✓', warn: '!', error: '✗' };
  const cell = (text) => String(text).padEnd(26);
  lines.push(rows.title);
  if (after) lines.push(`${''.padEnd(12)}${cell('before')}${cell('after')}budget`);
  const line = (label, b, a, id) => {
    const check = verdict.find((item) => item.id === id);
    lines.push(`${label.padEnd(12)}${after ? cell(b) + cell(a) : cell(b)}${check ? `${mark[check.level]} ${check.text}` : ''}`);
  };
  const s = after ?? before;
  line('size', fmtBytes(before.bytes), after ? fmtBytes(after.bytes) : '', 'size');
  line('triangles', fmtCount(before.triangles), after ? fmtCount(after.triangles) : '', 'triangles');
  line('draw calls', before.drawCalls, after ? after.drawCalls : '', 'draw calls');
  line('textures', texSummary(before), after ? texSummary(after) : '', 'textures');
  line('VRAM ~', fmtBytes(before.vram), after ? fmtBytes(after.vram) : '', null);
  lines.push(`parts: ${s.meshes} meshes · ${s.materials} materials · ${s.nodes} nodes · ${s.animations} animations`);
  if (s.loader.length) lines.push(`loader needs: ${s.loader.join(', ')}`);
  if (out) lines.push(out);
  const errors = verdict.filter((item) => item.level === 'error');
  lines.push(errors.length ? `optimize-3d: ✗ over budget — ${errors.map((item) => item.id).join(', ')}` : 'optimize-3d: ✓ within budget');
  return { text: lines.join('\n'), ok: !errors.length, verdict };
}

function listModels(target) {
  if (fs.statSync(target).isFile()) return [target];
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && !['node_modules', '.git'].includes(entry.name)) walk(full);
      else if (/\.(glb|gltf)$/i.test(entry.name)) out.push(full);
    }
  };
  walk(target);
  return out.sort();
}

// gltfjsx строит адрес модели от --root (папки на диске): для <проект>/public/models/x.glb это <проект>/public,
// тогда в компоненте будет useGLTF('/models/x.glb').
function publicDir(file) {
  const root = findPackageRoot(path.dirname(file));
  if (!root) return null;
  const pub = path.join(root, 'public');
  const relPath = path.relative(pub, file);
  return relPath.startsWith('..') || path.isAbsolute(relPath) ? null : pub;
}

// Компонент gltfjsx под React 19, pnpm и строгий tsconfig: JSX из 'react', без типа GLTF из three-stdlib,
// без GLTFAction у моделей без анимаций, без абсолютных путей в шапке; затем Biome проекта.
export function fixComponent(file, model, stats) {
  const root = findPackageRoot(path.dirname(file)) ?? path.dirname(file);
  let text = fs.readFileSync(file, 'utf8');
  text = text.replace(/^\/\*\s*\nAuto-generated by:[\s\S]*?\*\/\s*\n/, `// Generated by gltfjsx (${TOOLS.gltfjsx}) via agent-kit optimize-3d from ${rel(root, model)}.\n\n`);
  // drei возвращает GLTF из three-stdlib (транзитивная зависимость, при pnpm не видна проекту, а GLTF из three
  // с ним несовместим) — описываем только nodes/materials/animations и приводим через unknown.
  text = text.replace(/^import \{ GLTF \} from 'three-stdlib'\n/m, '').replace(/type GLTFResult = GLTF & \{/, 'type GLTFResult = {').replace(/\) as GLTFResult/g, ') as unknown as GLTFResult');
  const body = text.replace(/^import .*$/gm, '');
  if (/\bReact\./.test(body)) text = text.replace(/(?<!React\.)\bJSX\.IntrinsicElements/g, 'React.JSX.IntrinsicElements');
  else text = text.replace(/^import React from 'react'$/m, "import type { JSX } from 'react'");
  if (!stats.animations && !/\b(type|interface) GLTFAction\b/.test(text)) text = text.replace(/^\s*animations: GLTFAction\[\]\n/m, '');
  fs.writeFileSync(file, text);
  const biome = binPath(root, 'biome');
  if (biome) run(biome, ['check', '--write', '--unsafe', '--no-errors-on-unmatched', path.relative(fs.realpathSync(root), fs.realpathSync(file))], { cwd: fs.realpathSync(root), timeout: 30000 });
}

export function optimize(input, output, opts = {}) {
  const limits = budgets(opts);
  const before = gltfStats(input);
  // Журналы — в .logs проекта (или текущей папки), не рядом с моделью: public/ уходит на сайт как есть.
  const logs = logDir(findPackageRoot(path.dirname(path.resolve(output))) ?? process.cwd(), 'optimize-3d');
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  const result = run('npx', optimizeArgs(input, output, opts), { timeout: 900000 });
  fs.writeFileSync(path.join(logs, `${path.basename(output)}.log`), `${result.stdout}\n${result.stderr}`);
  if (result.code !== 0 || !fs.existsSync(output)) return { ok: false, before, error: excerpt(`${result.stdout}\n${result.stderr}`, 20) };
  const after = gltfStats(output);
  let jsx = null;
  if (opts.jsx) {
    const root = publicDir(path.resolve(output));
    const args = ['--yes', TOOLS.gltfjsx, path.resolve(output), '--types', '--output', path.resolve(opts.jsx), ...(root ? ['--root', root] : [])];
    const gen = run('npx', args, { cwd: path.dirname(path.resolve(opts.jsx)), timeout: 300000 });
    fs.writeFileSync(path.join(logs, 'gltfjsx.log'), `${gen.stdout}\n${gen.stderr}`);
    jsx = gen.code === 0 && fs.existsSync(opts.jsx) ? { ok: true, file: opts.jsx } : { ok: false, error: excerpt(`${gen.stdout}\n${gen.stderr}`, 12) };
    if (jsx.ok) fixComponent(path.resolve(opts.jsx), path.resolve(output), after);
  }
  return { ok: true, before, after, limits, jsx };
}

function main() {
  const opts = parseArgs(
    process.argv.slice(2),
    { configurator: 'bool', 'keep-parts': 'bool', 'no-simplify': 'bool', compress: 'string', textures: 'string', 'texture-size': 'number', 'budget-mb': 'number', 'max-tris': 'number', jsx: 'string', check: 'bool', json: 'bool' },
    USAGE,
    { positional: 2 },
  );
  if (opts.help) return console.log(USAGE);
  const [input, outputArg] = opts._;
  if (!input || !fs.existsSync(input)) {
    console.error(`✗ ${input ? `нет файла ${input}` : 'укажите модель'}\n\n${USAGE}`);
    process.exit(2);
  }
  // Без расширения gltf-transform пишет JSON-glTF и рядом buffer.bin и текстуры — это не то, что ждут.
  if (outputArg && !/\.(glb|gltf)$/i.test(outputArg)) {
    console.error(`✗ ${outputArg}: куда записать — файл .glb (или .gltf)\n\n${USAGE}`);
    process.exit(2);
  }
  if (opts.compress && !COMPRESS.has(opts.compress)) {
    console.error(`✗ --compress: ${[...COMPRESS].join(' | ')}`);
    process.exit(2);
  }
  if (opts.textures && !TEXTURES.has(opts.textures)) {
    console.error(`✗ --textures: ${[...TEXTURES].join(' | ')}`);
    process.exit(2);
  }
  const settings = {
    configurator: opts.configurator,
    keepParts: opts['keep-parts'] || opts.configurator,
    noSimplify: opts['no-simplify'],
    compress: opts.compress,
    textures: opts.textures,
    textureSize: opts['texture-size'],
    budgetMb: opts['budget-mb'],
    maxTris: opts['max-tris'],
    jsx: opts.jsx,
  };
  const limits = budgets(settings);
  const cwd = process.cwd();
  if (opts.check || fs.statSync(input).isDirectory()) {
    const files = listModels(path.resolve(input));
    const results = files.map((file) => {
      const stats = gltfStats(file);
      return { file: rel(cwd, file), stats, ...report({ title: `optimize-3d · ${rel(cwd, file)}` }, stats, null, limits) };
    });
    if (opts.json) console.log(JSON.stringify(results.map(({ text, ...item }) => item), null, 2));
    else console.log(results.length ? results.map((item) => item.text).join('\n\n') : `optimize-3d: моделей нет в ${input}`);
    process.exitCode = results.every((item) => item.ok) ? 0 : 1;
    return;
  }
  const output = outputArg ?? path.join(path.dirname(input), `${path.basename(input).replace(/\.(glb|gltf)$/i, '')}.optimized.glb`);
  if (path.resolve(output) === path.resolve(input)) {
    console.error('✗ out.glb совпадает с исходником — укажите другой файл');
    process.exit(2);
  }
  const result = optimize(path.resolve(input), path.resolve(output), settings);
  if (!result.ok) {
    console.error(`✗ gltf-transform optimize упал:\n${result.error}`);
    process.exitCode = 1;
    return;
  }
  const jsxLine = result.jsx ? (result.jsx.ok ? `component: ${rel(cwd, path.resolve(result.jsx.file))}` : `✗ gltfjsx: ${result.jsx.error}`) : null;
  const summary = report({ title: `optimize-3d · ${rel(cwd, path.resolve(input))} → ${rel(cwd, path.resolve(output))}` }, result.before, result.after, limits, jsxLine);
  if (opts.json) console.log(JSON.stringify({ ok: summary.ok, input, output, before: result.before, after: result.after, verdict: summary.verdict, jsx: result.jsx }, null, 2));
  else console.log(summary.text);
  process.exitCode = summary.ok && (!result.jsx || result.jsx.ok) ? 0 : 1;
}

if (isMain(import.meta.url)) main();
