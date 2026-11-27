#!/usr/bin/env node
// Тесты маршрутизатора: node scripts/test-route.mjs
// Проверяют выбор пресетов на типовых запросах (RU и EN), разбор PROJECT.md и работу хука целиком.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decide, render, parseProject, findProject, fileMatches, compileTrigger, matchTrigger, tokenize, loadCatalog } from './route.mjs';

const ROUTE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'route.mjs');
const catalog = loadCatalog();

const empty = { project: { exists: false }, web: false, files: [] };
const webNoProject = { project: { exists: false }, web: true, files: [] };
const showcase = { project: { exists: true, profile: 'astro', stage: 'pages', motion: 2, threeD: false, backend: false }, web: true, files: [] };
const app = { project: { exists: true, profile: 'next', stage: 'backend', motion: 1, threeD: false, backend: true }, web: true, files: [] };
const withGlb = { ...showcase, files: ['public/models/headphones.glb', 'src/pages/index.astro'] };

// [запрос, контекст, ожидаемый главный пресет или null, пресеты, которые должны быть среди выбранных]
const cases = [
  ['Сделай сайт для кофейни', empty, 'new-site'],
  ['Нужен лендинг для мобильного приложения', empty, 'new-site'],
  ['Build a portfolio website with a blog', empty, 'new-site'],
  ['Сделай сайт для кофейни', webNoProject, 'new-site'],
  ['Сделай сайт для кофейни', showcase, 'new-site'],
  ['Добавь секцию с тарифами', showcase, 'section'],
  ['Add a pricing section with three tiers', showcase, 'section'],
  ['Сделай плавную анимацию при скролле в hero', showcase, 'motion'],
  ['Make the hero scroll animation smoother', showcase, 'motion'],
  ['Сделай красивые переходы между страницами', showcase, 'motion'],
  ['Добавь hover-эффекты на кнопки', showcase, 'motion'],
  ['Добавь 3D-модель наушников на главную страницу', showcase, '3d'],
  ['Сделай как у Apple: 3D-модель вращается при скролле', showcase, '3d', ['motion']],
  ['поправь освещение', withGlb, '3d'],
  ['Выглядит дёшево, переделай хедер', showcase, 'design-pass'],
  ['Почему не работает форма входа?', app, 'bugfix', ['backend']],
  ['Fix the failing test in checkout', app, 'bugfix', ['backend']],
  ['почини тесты', withGlb, 'bugfix'],
  ['Подключи оплату через Stripe', app, 'backend'],
  ['Сделай личный кабинет с регистрацией', app, 'backend'],
  ['Сделай форму подписки на рассылку', showcase, 'backend'],
  ['Проверь скорость и доступность', showcase, 'audit'],
  ['Run a Lighthouse audit', showcase, 'audit'],
  ['Сайт тормозит на мобилке', showcase, 'audit'],
  ['Выкладываем на прод', showcase, 'release'],
  ['Deploy to Cloudflare', showcase, 'release'],
  ['ок', showcase, null],
  ['Что такое замыкание в JS?', showcase, null],
  ['почини ошибку в скрипте', empty, null],
];

for (const [prompt, ctx, primary, includes = []] of cases) {
  test(`«${prompt}» → ${primary ?? (includes.join(' + ') || 'ничего')}`, () => {
    const decision = decide(prompt, ctx, catalog);
    const ids = decision.presets.map((p) => p.id);
    if (primary) assert.equal(ids[0], primary, `выбрано ${ids.join(' + ') || 'ничего'}; очки ${JSON.stringify(decision.scores)}`);
    else if (!includes.length) assert.deepEqual(ids, [], `выбрано ${ids.join(' + ')}; очки ${JSON.stringify(decision.scores)}`);
    for (const id of includes) assert.ok(ids.includes(id), `нет ${id} среди ${ids.join(' + ')}; очки ${JSON.stringify(decision.scores)}`);
    assert.ok(decision.modules.length <= (catalog.scoring.maxModules ?? 4));
  });
}

test('новый сайт без PROJECT.md поглощает остальные пресеты', () => {
  const decision = decide('Make a landing page with a 3D model', empty, catalog);
  assert.deepEqual(decision.presets.map((p) => p.id), ['new-site']);
  assert.equal(decision.confidence, 'high');
  assert.ok(decision.notes.some((n) => n.startsWith('Also mentioned: 3d')), decision.notes.join(' | '));
});

test('корень проекта: не выше git-репозитория и домашней папки', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-kit-root-'));
  try {
    const repo = path.join(base, 'repo');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'apps', 'site', 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'apps', 'site', 'package.json'), '{}');
    fs.writeFileSync(path.join(base, 'package.json'), '{}');
    const found = findProject(path.join(repo, 'apps', 'site', 'src'));
    assert.equal(found.root, path.join(repo, 'apps', 'site'));
    assert.equal(found.web, true);
    const loose = path.join(base, 'loose');
    fs.mkdirSync(loose);
    assert.deepEqual(findProject(loose), { root: loose, file: null, web: false });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('рецепт движения выбирается по запросу и по уровню', () => {
  assert.equal(decide('анимация при скролле', showcase, catalog).presets[0].recipe, 'motion/scroll-story');
  assert.equal(decide('переходы между страницами', showcase, catalog).presets[0].recipe, 'motion/transitions');
  assert.equal(decide('анимация кнопки при наведении', showcase, catalog).presets[0].recipe, 'motion/micro');
  assert.equal(decide('добавь анимации', showcase, catalog).presets[0].recipe, 'motion/transitions');
});

test('модули подставляются под профиль и уровень движения', () => {
  assert.deepEqual(decide('Подключи оплату через Stripe', app, catalog).modules, ['backend/next', 'architecture/core']);
  assert.deepEqual(decide('Добавь секцию с тарифами', showcase, catalog).modules, ['design/tokens', 'ux/core', 'motion/core']);
  assert.deepEqual(decide('Добавь секцию с тарифами', { ...showcase, project: { ...showcase.project, motion: 1 } }, catalog).modules, ['design/tokens', 'ux/core']);
  const fresh = decide('Сделай сайт для кофейни', empty, catalog);
  assert.deepEqual(fresh.modules, ['design/direction', 'architecture/core']);
  assert.ok(fresh.notes.some((n) => n.includes('web skill')));
});

test('текст для модели короткий и с путями модулей', () => {
  const decision = decide('Сделай плавную анимацию при скролле', showcase, catalog);
  const text = render(decision, showcase, catalog);
  assert.match(text, /^\[agent-kit\] route: motion \[motion\/scroll-story\]/);
  assert.ok(text.split('\n').length <= 5, text);
  assert.ok(text.length < 900, `длина ${text.length}`);
  assert.equal(render(decide('ок', showcase, catalog), showcase, catalog), '');
});

test('триггеры: основы, точные слова, пропуски', () => {
  const t = (s) => tokenize(s);
  assert.ok(matchTrigger(t('сделай мне красивый сайт'), compileTrigger('сдела* сайт')));
  assert.ok(!matchTrigger(t('сделай мне очень красивый сайт'), compileTrigger('сдела* сайт')));
  assert.ok(matchTrigger(t('Ничего не работает!'), compileTrigger('не работа')));
  assert.ok(!matchTrigger(t('некоторые работают'), compileTrigger('не работа')));
  assert.ok(matchTrigger(t('It doesn’t work'), compileTrigger('doesn work')));
  assert.ok(!matchTrigger(t('generate a sitemap'), compileTrigger('make =site')));
  assert.ok(matchTrigger(t('Выглядит дёшево'), compileTrigger('выгляд* дешев')));
});

test('глобы для изменённых файлов', () => {
  assert.ok(fileMatches('public/models/a.glb', ['**/*.glb']));
  assert.ok(fileMatches('drizzle.config.ts', ['drizzle.config.*']));
  assert.ok(fileMatches('src/db/schema.ts', ['**/db/**']));
  assert.ok(fileMatches('db/schema.ts', ['**/db/**']));
  assert.ok(!fileMatches('src/dashboard.ts', ['**/db/**']));
});

test('разбор PROJECT.md', () => {
  const p = parseProject(['---', 'profile: showcase   # showcase | app', 'stage: motion', 'motion: L3', '3d: yes', 'backend: no', 'direction: "Swiss tech"', '---', '# Кофейня', '', '## Now', '- [ ] hero со скраб-видео', '- [ ] меню', '', '## Decisions', '| a | b |'].join('\n'));
  assert.equal(p.profile, 'astro');
  assert.equal(p.stage, 'motion');
  assert.equal(p.motion, 3);
  assert.equal(p.threeD, true);
  assert.equal(p.backend, false);
  assert.equal(p.direction, 'Swiss tech');
  assert.equal(p.now, '- [ ] hero со скраб-видео\n- [ ] меню');
  assert.equal(parseProject('---\nprofile: приложение\n---\n').profile, 'next');
});

test('хук целиком: JSON на входе и выходе, slash-команды и мусор не ломают запрос', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-kit-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    fs.writeFileSync(path.join(dir, 'PROJECT.md'), '---\nprofile: showcase\nstage: pages\nmotion: L2\n---\n# Test\n\n## Now\n- [ ] pricing\n');
    const run = (input) =>
      spawnSync(process.execPath, [ROUTE], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: { ...process.env, AGENT_KIT_LOG: 'off' } });
    const session = `test-${process.pid}`;
    const prompt = run({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd: dir, prompt: 'Добавь секцию с тарифами' });
    assert.equal(prompt.status, 0);
    const out = JSON.parse(prompt.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(out.hookSpecificOutput.additionalContext, /route: section/);
    const start = run({ hook_event_name: 'SessionStart', source: 'compact', session_id: session, cwd: dir });
    assert.equal(start.status, 0);
    assert.match(JSON.parse(start.stdout).hookSpecificOutput.additionalContext, /PROJECT\.md: showcase \(Astro\) · stage pages[\s\S]*pricing/);
    for (const input of [{ hook_event_name: 'UserPromptSubmit', cwd: dir, prompt: '/web сделай сайт' }, { hook_event_name: 'UserPromptSubmit', cwd: dir, prompt: 'ок' }, 'не json']) {
      const r = run(input);
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('хук Antigravity: SessionStart, PreInvocation (дедупликация в рамках хода и сброс на новом ходе), пути vendor-скилов', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-kit-agy-route-'));
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    fs.writeFileSync(path.join(dir, 'PROJECT.md'), '---\nprofile: showcase\nstage: pages\nmotion: L3\n---\n# Test\n\n## Now\n- [ ] scroll hero\n');
    const run = (input) =>
      spawnSync(process.execPath, [ROUTE, '--antigravity'], {
        input: typeof input === 'string' ? input : JSON.stringify(input),
        encoding: 'utf8',
        env: { ...process.env, AGENT_KIT_LOG: 'off' },
      });
    const conv = `agy-${process.pid}-${Date.now()}`;

    const start = run({ hookEventName: 'SessionStart', conversationId: conv, workspacePaths: [dir] });
    assert.equal(start.status, 0);
    const startOut = JSON.parse(start.stdout);
    assert.match(startOut.injectSteps[0].systemMessage.systemMessage, /PROJECT\.md: showcase \(Astro\) · stage pages[\s\S]*scroll hero/);

    const first = run({ hookEventName: 'PreInvocation', conversationId: conv, workspacePaths: [dir], invocationNum: 1, lastUserInput: 'Сделай анимацию при скролле' });
    assert.equal(first.status, 0);
    const firstMsg = JSON.parse(first.stdout).injectSteps[0].systemMessage.systemMessage;
    assert.match(firstMsg, /route: motion \[motion\/scroll-story\]/);
    if (fs.existsSync(path.join(path.dirname(ROUTE), '..', 'vendor', 'skills', 'gsap-scrolltrigger', 'SKILL.md'))) {
      assert.match(firstMsg, /vendor\/skills\/gsap-scrolltrigger\/SKILL\.md/);
    }

    const repeat = run({ hookEventName: 'PreInvocation', conversationId: conv, workspacePaths: [dir], invocationNum: 2, lastUserInput: 'Сделай анимацию при скролле' });
    assert.equal(repeat.status, 0);
    assert.deepEqual(JSON.parse(repeat.stdout), {});

    const nextTurn = run({ hookEventName: 'PreInvocation', conversationId: conv, workspacePaths: [dir], invocationNum: 1, lastUserInput: 'Сделай анимацию при скролле' });
    assert.equal(nextTurn.status, 0);
    const nextMsg = JSON.parse(nextTurn.stdout).injectSteps[0].systemMessage.systemMessage;
    assert.match(nextMsg, /Modules already loaded this session: motion\/core, motion\/scroll-story/);

    for (const input of [
      { hookEventName: 'PreInvocation', conversationId: conv, workspacePaths: [dir], invocationNum: 1, lastUserInput: 'ок' },
      { hookEventName: 'PreInvocation', conversationId: conv, workspacePaths: [dir], invocationNum: 1, lastUserInput: '/web сделай сайт' },
      'не json',
    ]) {
      const r = run(input);
      assert.equal(r.status, 0);
      assert.deepEqual(JSON.parse(r.stdout), {});
    }

    const emptyWs = spawnSync(process.execPath, [ROUTE, '--antigravity'], {
      cwd: dir,
      input: JSON.stringify({ hookEventName: 'PreInvocation', conversationId: conv, cwd: '', workspacePaths: [], invocationNum: 1, lastUserInput: 'почини ошибку в скрипте' }),
      encoding: 'utf8',
      env: { ...process.env, AGENT_KIT_LOG: 'off' },
    });
    assert.equal(emptyWs.status, 0);
    assert.deepEqual(JSON.parse(emptyWs.stdout), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
