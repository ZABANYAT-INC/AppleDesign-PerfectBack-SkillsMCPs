#!/usr/bin/env node
// icons — поиск и извлечение чистых перекрашиваемых SVG-иконок (локальные пакеты или Iconify API).
//   node icons.mjs search <запрос…> [--project <папка>] [--limit 12] [--prefix lucide,tabler,ph]
//   node icons.mjs get <имя…> [--out <папка>] [--stroke 1.75] [--size 24]
// Код выхода: 0 — найдено/сохранено, 1 — ничего не найдено или ошибка сети, 2 — неверные параметры.

import fs from 'node:fs';
import path from 'node:path';
import { findPackageRoot, isMain, parseArgs, rel } from './lib/common.mjs';

const USAGE = `icons — поиск и сохранение чистых SVG-иконок под currentColor.

  node icons.mjs search <запрос…> [--project <папка>] [--limit 12] [--prefix lucide,tabler,ph] [--online]
  node icons.mjs get <prefix:name|name…> [--out <папка>] [--stroke 1.75] [--size 24]

Примеры:
  node icons.mjs search battery volume bluetooth
  node icons.mjs get lucide:battery-charging lucide:volume-2 --out src/shared/icons`;

const DEFAULT_PREFIXES = ['lucide', 'tabler', 'ph'];
const LOCAL_PACKS = [
  ['lucide', path.join('node_modules', '@lucide', 'astro', 'dist', 'icons')],
  ['lucide', path.join('node_modules', 'lucide-static', 'icons')],
  ['lucide', path.join('node_modules', 'lucide', 'dist', 'esm', 'icons')],
];

export function normalizeSvg(raw, { size = 24, strokeWidth = 1.75 } = {}) {
  const innerMatch = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/i.exec(raw);
  if (!innerMatch) return raw.trim();
  const attrs = innerMatch[1] ?? '';
  let body = (innerMatch[2] ?? '').trim();
  const vb = /viewBox\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? `0 0 ${size} ${size}`;
  const isFilled = /\bfill\s*=\s*["']currentColor["']/i.test(attrs) || (!/\bfill\s*=\s*["']none["']/i.test(attrs) && /\bfill\s*=\s*["']#[0-9a-f]{3,8}["']/i.test(body));

  body = body
    .replace(/\b(stroke|fill)\s*=\s*["']#[0-9a-fA-F]{3,8}["']/g, (_, prop) => `${prop}="currentColor"`)
    .replace(/\s+(class|data-[\w-]+)\s*=\s*["'][^"']*["']/g, '');

  const head = isFilled
    ? `xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${vb}" fill="currentColor" aria-hidden="true"`
    : `xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${vb}" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;

  return `<svg ${head}>${body}</svg>\n`;
}

export function searchLocalIcons(root, queries, { limit = 12 } = {}) {
  if (!root) return [];
  const terms = queries.map((q) => q.toLowerCase().trim()).filter(Boolean);
  if (!terms.length) return [];
  const found = [];
  const seen = new Set();

  for (const [prefix, relDir] of LOCAL_PACKS) {
    const dir = path.join(root, relDir);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).sort()) {
      if (!file.endsWith('.svg') && !file.endsWith('.astro')) continue;
      const name = file.replace(/\.(svg|astro)$/, '');
      const id = `${prefix}:${name}`;
      if (seen.has(id)) continue;
      if (terms.some((term) => name.includes(term))) {
        seen.add(id);
        found.push({ id, source: 'local', file: path.join(dir, file) });
        if (found.length >= limit) return found;
      }
    }
  }
  return found;
}

function readLocalIcon(root, spec) {
  if (!root) return null;
  const [prefix, name] = spec.includes(':') ? spec.split(':') : ['lucide', spec];
  for (const [packPrefix, relDir] of LOCAL_PACKS) {
    if (packPrefix !== prefix) continue;
    const svgFile = path.join(root, relDir, `${name}.svg`);
    if (fs.existsSync(svgFile)) return fs.readFileSync(svgFile, 'utf8');
    const astroFile = path.join(root, relDir, `${name}.astro`);
    if (fs.existsSync(astroFile)) {
      const m = /<svg[\s\S]*<\/svg>/i.exec(fs.readFileSync(astroFile, 'utf8'));
      if (m) return m[0];
    }
  }
  return null;
}

async function searchIconify(queries, prefixes, limit) {
  const url = `https://api.iconify.design/search?query=${encodeURIComponent(queries.join(' '))}&prefixes=${encodeURIComponent(prefixes.join(','))}&limit=${limit}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return (data.icons ?? []).map((id) => ({ id, source: 'iconify' }));
}

async function fetchIconify(spec) {
  const [prefix, name] = spec.includes(':') ? spec.split(':') : ['lucide', spec];
  const url = `https://api.iconify.design/${encodeURIComponent(prefix)}/${encodeURIComponent(name)}.svg`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Iconify ${spec}: HTTP ${res.status}`);
  return await res.text();
}

async function main() {
  const opts = parseArgs(
    process.argv.slice(2),
    { project: 'string', limit: 'number', prefix: 'list', out: 'string', stroke: 'number', size: 'number', online: 'bool' },
    USAGE,
  );
  if (opts.help) return console.log(USAGE);
  const [cmd, ...args] = opts._;
  if (!['search', 'get'].includes(cmd) || !args.length) {
    console.error(`✗ укажите команду search или get и имена/запросы\n\n${USAGE}`);
    process.exit(2);
  }
  const root = findPackageRoot(opts.project ?? process.cwd());
  const prefixes = opts.prefix.length ? opts.prefix : DEFAULT_PREFIXES;
  const limit = opts.limit ?? 12;

  if (cmd === 'search') {
    const local = opts.online ? [] : searchLocalIcons(root, args, { limit });
    if (local.length) {
      for (const item of local) console.log(`${item.id}  (local)`);
      return;
    }
    try {
      const remote = await searchIconify(args, prefixes, limit);
      if (!remote.length) {
        console.error(`✗ ничего не найдено по: ${args.join(', ')}`);
        process.exit(1);
      }
      for (const item of remote) console.log(item.id);
    } catch (error) {
      console.error(`✗ Iconify недоступен (${error.message}) — поставьте @lucide/astro или lucide-static в проект`);
      process.exit(1);
    }
    return;
  }

  const outDir = opts.out ? path.resolve(opts.project ?? process.cwd(), opts.out) : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });
  for (const spec of args) {
    const cleanName = spec.includes(':') ? spec.split(':')[1] : spec;
    let raw = readLocalIcon(root, spec);
    if (!raw) raw = await fetchIconify(spec);
    const svg = normalizeSvg(raw, { size: opts.size ?? 24, strokeWidth: opts.stroke ?? 1.75 });
    if (outDir) {
      const dest = path.join(outDir, `${cleanName}.svg`);
      fs.writeFileSync(dest, svg);
      console.log(`✓ ${rel(opts.project ?? process.cwd(), dest)}`);
    } else {
      console.log(`<!-- ${spec} -->\n${svg}`);
    }
  }
}

if (isMain(import.meta.url)) main();
