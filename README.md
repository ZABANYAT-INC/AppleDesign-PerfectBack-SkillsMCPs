# agent-kit

Личный набор скилов, MCP-серверов и хуков: один репозиторий → установка в Claude Code, Codex, OpenCode, Antigravity, Claude Desktop и ChatGPT на macOS и Windows.

Сейчас — этап 1 для **Claude Code**: кит для сайтов от нуля до продакшна. Оркестратор `web`, маршрутизатор на хуках, каталог пресетов задач и шаблоны памяти проекта. Готовы 18 модулей: architecture, design, motion, 3d, ux, backend, audit и ship. Следующими пишутся скрипты проверок, субагенты и подключение сторонних скилов.

## Быстрый старт (Claude Code)

```bash
cd ~/Projects/agent-kit
node scripts/test-route.mjs                                   # тесты маршрутизатора
node scripts/test-mcp.mjs                                     # проверить MCP-сервер
node scripts/install.mjs claude-code --project ~/Projects/<сайт>   # скилы, MCP и хуки в проект
cd ~/Projects/<сайт> && claude                                # «сделай сайт для …»
```

Глобально, для всех проектов: `node scripts/install.mjs claude-code --scope user`. Скилы попадут в `~/.claude/skills`, MCP — через `claude mcp add --scope user`, хуки — в `~/.claude/settings.json`. Перед правкой установщик кладёт копию файла в `~/.claude/backups`.

- `--dry-run` — показать план без изменений
- `--uninstall` — удалить установленное набором
- `--copy` — копировать скилы вместо ссылок (если приложение не видит симлинки)

## Как кит решает, что применять

1. **Маршрутизатор** `scripts/route.mjs` висит на хуке `UserPromptSubmit`. Он читает запрос, `PROJECT.md` проекта (профиль, этап, уровень движения) и изменённые файлы из git. По `skills/web/catalog.json` выбирает пресет задачи и добавляет модели 2–4 строки: какие модули прочитать, что не трогать, что считается «готово». Выбор занимает миллисекунды и не тратит токены на рассуждения.
2. **Оркестратор** `web` нужен, когда проекта ещё нет или задача неясна: проводит бриф, выбирает профиль («Витрина» на Astro или «Приложение» на Next.js) и записывает решения в `PROJECT.md`.
3. **После `/clear` и сжатия контекста** хук `SessionStart` возвращает модели сводку `PROJECT.md`: профиль, этап и ближайшие шаги.

Если запрос не про сайт, маршрутизатор молчит. Запросы, начинающиеся с `/`, и запросы с `#noroute` он не трогает. Отключить совсем: `AGENT_KIT_ROUTE=off`.

Проверить маршрут без Claude Code:

```bash
node scripts/route.mjs --explain "добавь секцию с тарифами" --project ~/Projects/<сайт>
```

Каждый выбор пишется в `.logs/route.jsonl` — по журналу видно, где маршрутизатор ошибся.

## Как поменять маршрутизацию

Пресеты и триггеры лежат в `skills/web/catalog.json`, код трогать не нужно.

- Триггер — основы слов по порядку: `сдела* сайт` совпадёт с «сделай мне сайт». Слова короче 4 букв совпадают только целиком, `слово*` — префикс для короткой основы, `=слово` — только целиком.
- Вес триггера — число слов в нём. Побеждает пресет с наибольшей суммой, второй добавляется, если сочетается с первым (`combine`).
- После правки: `node scripts/test-route.mjs` и `node scripts/catalog.mjs` — проверка каталога и пересчёт стоимости модулей в токенах.

## Структура

```text
skills/
  web/                 оркестратор: SKILL.md, catalog.json, templates/ (PROJECT.md, DESIGN.md, AUDIT.md)
    modules/           модули по этапам, грузятся через Read по подсказке маршрутизатора
  kit-status/          проверка сборки через MCP agent-kit
scripts/               install, route, catalog, тесты
mcp/agent-kit/         служебный MCP-сервер
kit.json               манифест: версия, MCP-серверы, хуки, цели установки
```

Модули и шаблоны написаны по-английски: так они занимают меньше токенов. Отвечает модель всё равно на языке пользователя, а триггеры маршрутизатора — на русском и английском.

## Цели

| Цель | Скилы | MCP | Хуки | Статус |
|---|---|---|---|---|
| Claude Code | `~/.claude/skills`, `.claude/skills` | `claude mcp add --scope user`, `.mcp.json` | `settings.json`, `.claude/settings.local.json` | этап 1 |
| Codex (CLI, ChatGPT desktop) | `~/.agents/skills`, `.agents/skills` | `~/.codex/config.toml` → `[mcp_servers.*]` | — | план |
| OpenCode | `~/.config/opencode/skills` (читает и `~/.claude/skills`, `~/.agents/skills`) | `opencode.json` → `mcp` | — | план |
| Antigravity (App 2.0, IDE, CLI) | `~/.gemini/config/skills`, `.agents/skills` | `~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json` | — | план |
| Claude Desktop / claude.ai | ZIP: Customize → Skills | `claude_desktop_config.json` | — | план |
| ChatGPT | Plugins → Skills (Business/Enterprise/Edu) | приложения / плагины | — | план |

Windows: установщик рассчитан и на Windows (junction, `claude.cmd`), но пока проверен только на macOS.
