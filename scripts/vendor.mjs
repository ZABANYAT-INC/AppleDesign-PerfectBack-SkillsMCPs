#!/usr/bin/env node
// vendor — чужие скилы на закреплённых коммитах (vendor/vendor.lock.json) → vendor/skills/<name>.
//   node scripts/vendor.mjs            скачать недостающие и устаревшие
//   node scripts/vendor.mjs --check    только проверить, что vendor/skills совпадает с замком (код 1 — нет)
//   node scripts/vendor.mjs --list     скилы из замка: имя, источник, когда звать
// Архивы — codeload.github.com (без API и его лимитов); распаковка своя (lib/tar.mjs), лицензия кладётся в каждый скил.

import fs from 'node:fs';
import path from 'node:path';
import { KIT_ROOT, isMain, parseArgs, readJson } from './lib/common.mjs';
import { readTarGz } from './lib/tar.mjs';

export const LOCK_FILE = path.join(KIT_ROOT, 'vendor', 'vendor.lock.json');
export const VENDOR_DIR = path.join(KIT_ROOT, 'vendor', 'skills');
const META = '.vendor.json';

const USAGE = `vendor — чужие скилы на закреплённых коммитах.

  node scripts/vendor.mjs [--check] [--list] [--force]

  --check   не скачивать, проверить состояние (код 1 — что-то не так)
  --list    показать скилы из замка
  --force   скачать заново даже актуальные`;

export function readLock(file = LOCK_FILE) {
  const lock = readJson(file);
  if (!lock || !Array.isArray(lock.sources)) throw new Error(`${path.relative(KIT_ROOT, file)}: нет sources`);
  const names = new Set();
  for (const source of lock.sources) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(source.repo ?? '')) throw new Error(`плохой repo: ${source.repo}`);
    if (!/^[0-9a-f]{40}$/.test(source.commit ?? '')) throw new Error(`${source.repo}: commit должен быть полным SHA`);
    for (const skill of source.skills ?? []) {
      if (!/^[a-z0-9-]{1,64}$/.test(skill.name ?? '')) throw new Error(`${source.repo}: плохое имя скила ${skill.name}`);
      if (names.has(skill.name)) throw new Error(`скил ${skill.name} в замке дважды`);
      names.add(skill.name);
    }
  }
  return lock;
}

// Скилы из замка плоским списком.
export function lockedSkills(lock = readLock()) {
  return lock.sources.flatMap((source) => (source.skills ?? []).map((skill) => ({ ...skill, repo: source.repo, commit: source.commit, license: source.license })));
}

// Состояние на диске: ok | missing | stale (другой коммит) | broken (нет SKILL.md или имя не то).
export function skillState(skill, dir = VENDOR_DIR) {
  const target = path.join(dir, skill.name);
  if (!fs.existsSync(path.join(target, 'SKILL.md'))) return 'missing';
  const meta = readJson(path.join(target, META));
  if (!meta || meta.commit !== skill.commit || meta.repo !== skill.repo || meta.path !== skill.path) return 'stale';
  const name = /^---\r?\n[\s\S]*?^name:\s*["']?([^"'\r\n]+)/m.exec(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8'))?.[1]?.trim();
  return name === skill.name ? 'ok' : 'broken';
}

async function download(url) {
  const response = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'agent-kit-vendor' } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

const LICENSE_NAMES = ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'LICENCE', 'COPYING'];

export async function fetchSource(source, { dir = VENDOR_DIR, fetchFn = download } = {}) {
  const archive = await fetchFn(`https://codeload.github.com/${source.repo}/tar.gz/${source.commit}`);
  const { entries, comment } = readTarGz(archive);
  if (comment && comment !== source.commit) throw new Error(`${source.repo}: в архиве коммит ${comment}, ждали ${source.commit}`);
  const root = entries[0]?.path.split('/')[0];
  const file = (relPath) => entries.find((entry) => entry.type === 'file' && entry.path === `${root}/${relPath}`);
  const license = (source.licenseFile ? [source.licenseFile] : LICENSE_NAMES).map(file).find(Boolean);
  const done = [];
  for (const skill of source.skills ?? []) {
    const prefix = `${root}/${skill.path.replace(/\/+$/, '')}/`;
    const files = entries.filter((entry) => entry.type === 'file' && entry.path.startsWith(prefix));
    if (!files.some((entry) => entry.path === `${prefix}SKILL.md`)) throw new Error(`${source.repo}@${source.commit.slice(0, 7)}: нет ${skill.path}/SKILL.md`);
    const tmp = path.join(dir, `.${skill.name}.tmp`);
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const entry of files) {
      const relPath = entry.path.slice(prefix.length);
      if (relPath.split('/').includes('..')) continue;
      const dest = path.join(tmp, relPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, entry.data, { mode: entry.mode & 0o111 ? 0o755 : 0o644 });
    }
    const skillMd = fs.readFileSync(path.join(tmp, 'SKILL.md'), 'utf8');
    const name = /^---\r?\n[\s\S]*?^name:\s*["']?([^"'\r\n]+)/m.exec(skillMd)?.[1]?.trim();
    if (name !== skill.name) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw new Error(`${source.repo}/${skill.path}: в SKILL.md name «${name}», в замке «${skill.name}» — имена должны совпадать`);
    }
    if (license && !fs.existsSync(path.join(tmp, 'LICENSE'))) fs.writeFileSync(path.join(tmp, 'LICENSE'), license.data);
    if (!license) fs.writeFileSync(path.join(tmp, 'LICENSE.vendor.md'), `${source.license}: ${source.licenseNote ?? 'see the source repository'}\nSource: https://github.com/${source.repo}/tree/${source.commit}/${skill.path}\n`);
    fs.writeFileSync(path.join(tmp, META), `${JSON.stringify({ repo: source.repo, commit: source.commit, path: skill.path, license: source.license, fetchedAt: new Date().toISOString() }, null, 2)}\n`);
    const target = path.join(dir, skill.name);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(tmp, target);
    done.push(skill.name);
  }
  return done;
}

// Убрать из vendor/skills то, чего больше нет в замке (только папки с нашим .vendor.json).
export function pruneVendor(lock, dir = VENDOR_DIR) {
  const wanted = new Set(lockedSkills(lock).map((skill) => skill.name));
  const removed = [];
  if (!fs.existsSync(dir)) return removed;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (entry.startsWith('.') || wanted.has(entry) || !fs.existsSync(path.join(full, META))) continue;
    fs.rmSync(full, { recursive: true, force: true });
    removed.push(entry);
  }
  return removed;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2), { check: 'bool', list: 'bool', force: 'bool' }, USAGE);
  if (opts.help) return console.log(USAGE);
  const lock = readLock();
  const skills = lockedSkills(lock);
  if (opts.list) {
    for (const skill of skills) console.log(`${skill.name.padEnd(28)} ${skill.repo}@${skill.commit.slice(0, 7)} · ${skill.license} · ${skill.when ?? ''}`);
    return;
  }
  const states = skills.map((skill) => ({ skill, state: skillState(skill) }));
  if (opts.check) {
    const bad = states.filter((item) => item.state !== 'ok');
    for (const item of bad) console.log(`✗ ${item.skill.name}: ${item.state}`);
    console.log(bad.length ? `vendor: ✗ ${bad.length} из ${skills.length} не готовы — node scripts/vendor.mjs` : `vendor: ✓ ${skills.length} скилов на закреплённых коммитах`);
    process.exitCode = bad.length ? 1 : 0;
    return;
  }
  fs.mkdirSync(VENDOR_DIR, { recursive: true });
  let failed = 0;
  for (const source of lock.sources) {
    const need = (source.skills ?? []).filter((skill) => opts.force || skillState({ ...skill, repo: source.repo, commit: source.commit }) !== 'ok');
    if (!need.length) {
      console.log(`· ${source.repo}@${source.commit.slice(0, 7)}: актуально`);
      continue;
    }
    try {
      const done = await fetchSource({ ...source, skills: need });
      console.log(`✓ ${source.repo}@${source.commit.slice(0, 7)}: ${done.join(', ')}`);
    } catch (error) {
      failed += 1;
      console.error(`✗ ${source.repo}: ${error.message}`);
    }
  }
  const removed = pruneVendor(lock);
  if (removed.length) console.log(`· убраны устаревшие: ${removed.join(', ')}`);
  process.exitCode = failed ? 1 : 0;
}

if (isMain(import.meta.url)) main();
