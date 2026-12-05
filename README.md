# agent-kit

Личный набор скилов, субагентов, MCP-серверов и хуков: один репозиторий → установка в Claude Code, Codex, OpenCode, Antigravity, Claude Desktop и ChatGPT на macOS и Windows.

Версия 0.7.0 — поддержка **Claude Code**, **Codex**, **OpenCode** и **Antigravity**: кит для сайтов от нуля до продакшна. Оркестратор `web`, маршрутизатор на хуках/плагинах, модули по этапам (architecture, design, motion, 3d, ux, backend, audit, ship), рельсы проекта (Biome после каждой правки, проверки перед концом хода), скрипты проверок, read-only субагенты-ревьюеры, внешние скилы на закреплённых коммитах и пилот «кит против базового Claude Code».

## Быстрая установка промптом (для любого агента)

Откройте свой CLI/IDE (Claude Code, Codex, OpenCode или Antigravity) и вставьте этот промпт — агент сам скачает репозиторий, проверит окружение и безопасно установит набор (свои конфиги и чужие скилы/MCP не затираются, делаются бэкапы):

```text
Установи себе agent-kit из https://github.com/ZABANYAT-INC/AppleDesign-PerfectBack-SkillsMCPs.git:
1. Склонируй репозиторий в ~/Projects/agent-kit (если папка уже есть — сделай git pull).
2. Выполни в ~/Projects/agent-kit:
   node scripts/vendor.mjs
   node scripts/test-scripts.mjs && node scripts/test-route.mjs && node scripts/test-mcp.mjs
3. Определи, в какой среде ты запущен (claude-code, codex, opencode или antigravity), и запусти:
   node scripts/install.mjs <цель> --scope user --dry-run
   Если план без ошибок — запусти без --dry-run:
   node scripts/install.mjs <цель> --scope user
4. Покажи краткий итог: что установлено и какая следующая команда нужна для перезапуска/проверки.
```

## Что нужно

- Node.js 24 LTS (или 22 не ниже 22.23.4 — этого требует Astro 7). На Apple Silicon — сборка arm64, не x64 под Rosetta. Нечётные 23 и 25 не подходят: dependency-cruiser их не поддерживает, шаг `boundaries` в check-all не запустится.
- Хуки и MCP запускаются тем node, которым запущен установщик (абсолютный путь). Запускайте установку из обычного терминала, где `node -v` показывает нужную версию; с nvm/fnm после смены версии Node установку нужно повторить.
- pnpm 10+ той же архитектуры, что node: pnpm 11+ — нативный бинарник, и поставленный под x64-node он на arm64-node ставит модули не той архитектуры (Biome, Rolldown не загрузятся). Ставить тем же node: `npm i -g pnpm`.
- Установщик и `scaffold` проверяют это сами: предупреждают или останавливаются до генерации проекта с понятной причиной.
- Claude Code 2.1.129+ (нужен `skillOverrides`).

## Установка (Claude Code)

```bash
cd ~/Projects/agent-kit
node scripts/vendor.mjs                                    # внешние скилы → vendor/skills (закреплённые коммиты)
node scripts/test-scripts.mjs && node scripts/test-route.mjs && node scripts/test-mcp.mjs
node scripts/install.mjs claude-code --scope user --dry-run   # план без изменений
node scripts/install.mjs claude-code --scope user             # для всех проектов
claude mcp list                                            # agent-kit, chrome-devtools, context7 — Connected
```

Только в один проект: `node scripts/install.mjs claude-code --project ~/Projects/<сайт>` (скилы и субагенты в `.claude/`, MCP в `.mcp.json`, хуки и `skillOverrides` в `.claude/settings.local.json`).

Что ставится:

| Что | Куда (глобально) | Примечание |
|---|---|---|
| Скилы `web`, `kit-status` | `~/.claude/skills` (ссылки) | `--copy` — копии, если приложение не видит симлинки |
| 11 внешних скилов из `vendor/` | `~/.claude/skills` (ссылки) | `skillOverrides: name-only`: в контексте только имя, когда звать — подсказывают модули и маршрутизатор. Свои значения в `skillOverrides` установщик не трогает |
| Субагенты `design-critic`, `perf-a11y-auditor`, `code-reviewer` | `~/.claude/agents/*.md` (копии) | только чтение; чужие файлы с тем же именем не перезаписываются, локальные правки сохраняются в `*.agent-kit.bak` |
| MCP `agent-kit`, `chrome-devtools`, `context7` | `claude mcp add --scope user` | метка `AGENT_KIT=managed`; чужой сервер с тем же именем пропускается |
| Хуки `UserPromptSubmit`, `SessionStart`, `PostToolUse`, `Stop` | `~/.claude/settings.json` | перед правкой — копия в `~/.claude/backups` |

- `--dry-run` — показать план без изменений; повторный запуск безопасен («изменений нет»).
- `--uninstall` — удалить только установленное набором (свои скилы, агенты, серверы и настройки остаются).
- `--claude-bin <путь>` — другой `claude` CLI.

## Установка (Antigravity)

```bash
cd ~/Projects/agent-kit
node scripts/vendor.mjs
node scripts/install.mjs antigravity --scope user --dry-run
node scripts/install.mjs antigravity --scope user
```

Ставит единый плагин в `~/.gemini/config/plugins/agent-kit` (или `<проект>/.agents/plugins/agent-kit` при `--scope project`): `plugin.json`, `mcp_config.json` (`agent-kit`, `chrome-devtools`, `context7`), `hooks.json` (`SessionStart`, `PreInvocation`, `PostToolUse`, `PostInvocation`, `Stop`), свои скилы (`web`, `kit-status`) и сконвертированных read-only субагентов. Внешние скилы остаются в `vendor/skills/` и подключаются по явному пути из подсказки маршрутизатора, не занимая стартовый бюджет скилов.

## Установка (Codex)

```bash
cd ~/Projects/agent-kit
node scripts/vendor.mjs
node scripts/install.mjs codex --scope user --dry-run
node scripts/install.mjs codex --scope user
```

Ставит скилы в `~/.agents/skills` (или `.agents/skills`), read-only субагентов в `~/.codex/agents/*.toml`, MCP-серверы и `features.codex_hooks = true` в `~/.codex/config.toml` (не затрагивая чужие секции и с бэкапом) и хуки в `~/.codex/hooks.json`.

## Установка (OpenCode)

```bash
cd ~/Projects/agent-kit
node scripts/vendor.mjs
node scripts/install.mjs opencode --scope user --dry-run
node scripts/install.mjs opencode --scope user
```

Ставит скилы в `~/.config/opencode/skills` (или `.opencode/skills`), read-only субагентов в `~/.config/opencode/agents/*.md`, плагин маршрутизации и рельс в `~/.config/opencode/plugins/agent-kit.js` и MCP-серверы в `~/.config/opencode/opencode.json` (поддерживает и `.jsonc`, с бэкапом и без перезаписи чужих серверов).

## Как кит решает, что применять

1. **Маршрутизатор** `scripts/route.mjs` (хук `UserPromptSubmit`) читает запрос, `PROJECT.md` (профиль, этап, уровень движения) и изменённые файлы из git. По `skills/web/catalog.json` выбирает пресет задачи и добавляет 2–4 строки: какие модули прочитать, какие внешние скилы позвать, какие проверки запустить (`node "<kit>/scripts/…"` или субагент) и что считается «готово». Миллисекунды, без токенов на рассуждения.
2. **Оркестратор** `web` нужен, когда проекта ещё нет или задача неясна: бриф, профиль («Витрина» на Astro 7 или «Приложение» на Next.js 16), решения в `PROJECT.md`.
3. **После `/clear` и сжатия** хук `SessionStart` возвращает сводку `PROJECT.md`, список скриптов и субагентов кита.
4. **Рельсы** `scripts/rails.mjs`: после каждой правки (`PostToolUse`) Biome форматирует файл и возвращает модели то, что не исправилось само; перед концом хода (`Stop`), если правились файлы проекта, гоняется `check-all` (типы, линт, slop-lint, границы, unit). Красное — модель доделывает (не больше 2 раз подряд), потом предупреждение. Рельсы работают только в проектах кита (есть `PROJECT.md`).

Выключатели: `#noroute` в запросе или запрос с `/` — маршрутизатор молчит; `AGENT_KIT_ROUTE=off`, `AGENT_KIT_RAILS=off` (или `on` — рельсы без `PROJECT.md`), `AGENT_KIT_LOG=off`.

Проверить маршрут без Claude Code:

```bash
node scripts/route.mjs --explain "добавь секцию с тарифами" --project ~/Projects/<сайт>
```

Каждый выбор пишется в `.logs/route.jsonl` — по журналу видно, где маршрутизатор ошибся.

## Скрипты для проектов

Все с `--help`, код выхода: 0 — зелёное, 1 — красное, 2 — не запустилось (окружение, например версия Node) или неверные параметры. Сбой окружения не считается красным: хук `Stop` не заставляет модель «чинить» проект, а один раз за сессию предупреждает человека. Модели скрипты называет маршрутизатор с абсолютным путём.

| Скрипт | Что делает |
|---|---|
| `scaffold.mjs astro\|next [папка]` | новый проект с рельсами: Biome, TypeScript, dependency-cruiser, knip, Vitest, Playwright + axe; генераторы закреплены |
| `check-all.mjs [--full] [--fix]` | типы, линт, slop-lint, границы, unit; `--full` — ещё knip и e2e (свежая сборка на своём порту: Astro 4329, Next 3029) |
| `slop-lint.mjs` | анти-слоп и токены дизайна в исходниках (`--rules` — список правил) |
| `click-audit.mjs [--serve preview] [--shots]` | клики, фокус, размеры целей, мёртвые кнопки, axe, скриншоты 375/768/1440 |
| `lighthouse.mjs [--pages /,/x] [--runs 3]` | оценки, Web Vitals и вес JS против бюджетов профиля |
| `optimize-3d.mjs <in.glb>` | сжатие модели (meshopt + WebP) и бюджеты 3D; `--check`, `--jsx` |

Серверы `click-audit`, `lighthouse` и e2e скрипты поднимают сами и гасят в конце. Astro 7 под ИИ-агентом уводит `astro dev`/`astro preview` в фон (команда печатает адрес и выходит) — поэтому набор запускает Astro с `--ignore-lock`: свой сервер на переднем плане, рядом с dev-сервером агента. Фоновый сервер Astro гасится `pnpm astro dev stop` / `pnpm astro preview stop`.

## Внешние скилы

`vendor/vendor.lock.json` — репозиторий, полный SHA коммита, лицензия и «когда звать» для каждого скила (GSAP, Vercel, Chrome DevTools, Emil Kowalski). `node scripts/vendor.mjs` скачивает архивы GitHub без git в `vendor/skills/<name>` вместе с лицензией; `--check` — проверить, `--force` — перекачать. Обновить скил — поменять `commit` в замке, запустить `vendor.mjs` и установщик. В `catalog.json → modules.*.skills` указано, какому модулю какие скилы нужны.

## Пилот: кит против базового Claude Code

`scripts/pilot.mjs` прогоняет брифы `pilot/briefs/*.md` (3D-витрина колонки, студия, сервис бронирования) двумя вариантами: **kit** (проект с установленным набором) и **baseline** (Claude Code + скил `frontend-design` от Anthropic). Каждый прогон — в своей папке, `claude -p` без пользовательских настроек, скилов и MCP (`--setting-sources project,local`, `--strict-mcp-config`), без автопамяти. Потом одинаковая оценка: сборка, `check-all --full`, slop-lint, click-audit, Lighthouse, скриншоты → `report.md`.

```bash
node scripts/pilot.mjs --dry-run                       # план и команды, бесплатно
node scripts/pilot.mjs --briefs studio --yes           # один бриф × 2 варианта
node scripts/pilot.mjs --yes --runs 2                  # все брифы, по 2 прогона
node scripts/pilot.mjs --report ~/agent-kit-pilot/<дата>  # пересобрать отчёт
```

Прогоны тратят деньги: потолки `--max-budget-usd 8` и `--max-turns 400` на прогон, `--timeout-min 120`. Без `--yes` ничего не запускается. Перед прогонами пилот проверяет окружение (Node под профиль брифа, pnpm той же архитектуры, что node) и при ✗ не стартует; с nvm — `nvm use 24` в том же терминале.

## Как поменять маршрутизацию

Пресеты, триггеры, проверки и скилы модулей — в `skills/web/catalog.json`, код трогать не нужно.

- Триггер — основы слов по порядку: `сдела* сайт` совпадёт с «сделай мне сайт». Слова короче 4 букв совпадают только целиком, `слово*` — префикс для короткой основы, `=слово` — только целиком.
- Вес триггера — число слов в нём. Побеждает пресет с наибольшей суммой, второй добавляется, если сочетается с первым (`combine`).
- Проверка — `script` (+ `args`) из `scripts/` или `agent` из `agents/`.
- После правки: `node scripts/test-route.mjs` и `node scripts/catalog.mjs` — проверка каталога (скрипты, агенты, скилы из замка) и пересчёт стоимости модулей в токенах.

## Структура

```text
skills/
  web/                 оркестратор: SKILL.md, catalog.json, templates/ (PROJECT.md, DESIGN.md, AUDIT.md)
    modules/           модули по этапам, грузятся через Read по подсказке маршрутизатора
  kit-status/          проверка сборки через MCP agent-kit
agents/                субагенты-ревьюеры (frontmatter Claude Code, {kit} → путь к набору)
scripts/               install, route, rails, catalog, vendor, pilot, скрипты проверок, тесты
  lib/                 общие функции, glTF, tar, фикстуры для тестов
  templates/           файлы рельс для scaffold (astro, next, common)
vendor/                vendor.lock.json; skills/ — скачанные внешние скилы (в .gitignore)
pilot/briefs/          брифы пилота
mcp/agent-kit/         служебный MCP-сервер (kit_status)
kit.json               манифест: версия, MCP-серверы, хуки, цели установки
```

Модули, шаблоны и субагенты написаны по-английски: так они занимают меньше токенов. Отвечает модель на языке пользователя, триггеры маршрутизатора — на русском и английском.

## Цели

| Цель | Скилы | MCP | Хуки | Статус |
|---|---|---|---|---|
| Claude Code | `~/.claude/skills`, `.claude/skills` | `claude mcp add --scope user`, `.mcp.json` | `settings.json`, `.claude/settings.local.json` | этап 1 |
| Codex (CLI, ChatGPT desktop) | `~/.agents/skills`, `.agents/skills` | `~/.codex/config.toml` → `[mcp_servers.*]` | `~/.codex/hooks.json` | пилот |
| OpenCode | `~/.config/opencode/skills`, `.opencode/skills` | `opencode.json` → `mcp` | `plugins/agent-kit.js` | пилот |
| Antigravity (App 2.0, IDE, CLI) | `~/.gemini/config/plugins/agent-kit/skills`, `.agents/plugins/agent-kit/skills` | `plugins/agent-kit/mcp_config.json` | `plugins/agent-kit/hooks.json` | пилот |
| Claude Desktop / claude.ai | ZIP: Customize → Skills | `claude_desktop_config.json` | — | план |
| ChatGPT | Plugins → Skills (Business/Enterprise/Edu) | приложения / плагины | — | план |

Windows: установщик рассчитан и на Windows (junction, `claude.cmd`), но пока проверен только на macOS и Linux.
