# agent-kit — правила для агентов

Личный набор скилов, субагентов, MCP-серверов и хуков. Источник правды — этот репозиторий; в приложения и CLI набор ставится скриптом `scripts/install.mjs`.

## Структура
- `kit.json` — манифест: версия, MCP-серверы, хуки, цели установки, папки скилов, агентов и замка внешних скилов.
- `skills/<name>/SKILL.md` — скилы в формате Agent Skills: frontmatter (`name`, `description`) + инструкции. Доп. файлы скила лежат рядом.
- `skills/web/` — оркестратор сайтов: `catalog.json` (пресеты задач, модули и их внешние скилы, проверки), `templates/`, `modules/<area>/<name>.md`.
- `agents/<name>.md` — субагенты (только чтение). Установщик копирует их в `.claude/agents/` (Claude Code) или конвертирует под `plugins/agent-kit/agents/` (Antigravity), `.codex/agents/*.toml` (Codex) и `.opencode/agents/*.md` (OpenCode), подставляя `{kit}` → путь к набору.
- `vendor/vendor.lock.json` — внешние скилы: `repo`, полный SHA `commit`, лицензия, `skills[]` с `name`, `path`, `when`. Скачанное (`vendor/skills/`) не коммитится.
- `scripts/route.mjs` — маршрутизатор (`UserPromptSubmit`, `SessionStart`); `scripts/rails.mjs` — рельсы (`PostToolUse`, `Stop`); `scripts/catalog.mjs` — проверка каталога и пересчёт токенов.
- `scripts/scaffold.mjs`, `check-all.mjs`, `slop-lint.mjs`, `click-audit.mjs`, `lighthouse.mjs`, `optimize-3d.mjs` — инструменты для проектов; `scripts/lib/` — общие функции; `scripts/templates/` — файлы рельс для scaffold.
- `scripts/vendor.mjs` — скачать внешние скилы; `scripts/pilot.mjs` + `pilot/briefs/` — пилот «кит против базового Claude Code».
- `mcp/<server>/` — MCP-серверы набора. `mcp/agent-kit/server.mjs` — служебный сервер без зависимостей (`kit_status`).
- `scripts/install.mjs` — установка, обновление, удаление; `scripts/test-*.mjs` — тесты.

## Правила
- Скил: `name` = имя папки (строчные латинские буквы, цифры, дефисы; до 64 символов); `description` до 1024 символов — что делает и когда применять. Значения с «: » — в кавычках.
- Скилы переносимые: без привязки к одному приложению. Если скилу нужен MCP-инструмент — назвать сервер и инструмент и описать запасной путь без него.
- Модули `skills/web/modules/**` — по-английски, 100–250 строк, детали выносить в соседние файлы. Новый модуль описать в `catalog.json → modules` (с `skills`, если нужны внешние).
- Субагент: имя = имя файла, в frontmatter `name`, `description` (когда звать), `disallowedTools: Write, Edit, NotebookEdit`; пути к набору — через `{kit}`. Новую проверку-субагента описать в `catalog.json → checks` (`agent`).
- Внешний скил: только на полном SHA и с понятной лицензией; без скачиваемых бинарников. Добавить в замок → `node scripts/vendor.mjs` → `node scripts/catalog.mjs`.
- Скрипты: только встроенные модули Node; внешние инструменты — через `npx` с закреплённой версией или из `node_modules` проекта. У каждого `--help`; коды выхода 0 — зелёное, 1 — красное, 2 — не запустилось. Сообщения пользователю — по-русски, подсказки модели — коротко.
- Маршрутизатор и хуки не должны блокировать работу: ошибка — тихий выход с кодом 0; маршрутизатор быстрее 200 мс.
- MCP-сервер: папка `mcp/<server>/` или пакет с закреплённой версией + запись в `kit.json → mcpServers`. Пути внутри набора — через `${KIT_ROOT}`; `node`/`npx` установщик заменит на абсолютные пути.
- Секреты не коммитить — только переменные окружения.
- После изменений: `node scripts/test-scripts.mjs`, `node scripts/test-route.mjs`, `node scripts/catalog.mjs`, `node scripts/test-mcp.mjs`, `node scripts/vendor.mjs --check`, затем переустановить активные цели (`claude-code`, `antigravity`, при использовании — `codex`, `opencode`, повторный запуск безопасен); поднять `version` в `kit.json`.
- Глобальные настройки приложений (`~/.claude`, `~/.codex`, `~/.gemini`, …) руками не править — только через установщик.
