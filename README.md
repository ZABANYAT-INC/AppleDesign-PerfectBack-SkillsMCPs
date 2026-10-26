# agent-kit

Личный набор скилов и MCP-серверов: один репозиторий → установка в Claude Code, Codex, OpenCode, Antigravity, Claude Desktop и ChatGPT на macOS и Windows.

Сейчас — пилот для **Claude Code**: скил `kit-status` + служебный MCP-сервер `agent-kit` (инструмент `kit_status`). Скил вызывает инструмент — так проверяется связка «скил ↔ MCP».

## Быстрый старт (Claude Code)

```bash
cd ~/Projects/agent-kit
node scripts/test-mcp.mjs                              # проверить MCP-сервер
node scripts/install.mjs claude-code --scope project   # скилы → .claude/skills, MCP → .mcp.json
claude                                                 # одобрить сервер agent-kit, спросить «Проверь сборку»
```

Глобально, для всех проектов: `node scripts/install.mjs claude-code --scope user` (скилы → `~/.claude/skills`, MCP → `claude mcp add --scope user`).

- `--dry-run` — показать план без изменений
- `--uninstall` — удалить установленное набором
- `--copy` — копировать скилы вместо ссылок (если приложение не видит симлинки)

## Как устроено
- Установщик ставит на скилы символические ссылки (в Windows — junction), поэтому правки скилов в репозитории сразу видны агентам.
- Повторный запуск безопасен: своё обновляет, чужие скилы и серверы с теми же именами не трогает, ссылки на удалённые из набора скилы убирает.
- MCP-серверы описаны в `kit.json`; `${KIT_ROOT}` и `node` заменяются на абсолютные пути.

## Новый скил
1. `skills/<name>/SKILL.md` с frontmatter `name` и `description`.
2. `node scripts/test-mcp.mjs` — `kit_status` покажет ошибки.
3. Повторить установку — появится ссылка на новый скил (правки существующих скилов видны сразу).

## Цели

| Цель | Скилы | MCP | Статус |
|---|---|---|---|
| Claude Code | `~/.claude/skills`, `.claude/skills` | `claude mcp add --scope user`, `.mcp.json` | пилот |
| Codex (CLI, ChatGPT desktop) | `~/.agents/skills`, `.agents/skills` | `~/.codex/config.toml` → `[mcp_servers.*]` | план |
| OpenCode | `~/.config/opencode/skills` (читает и `~/.claude/skills`, `~/.agents/skills`) | `opencode.json` → `mcp` | план |
| Antigravity (App 2.0, IDE, CLI) | `~/.gemini/config/skills`, `.agents/skills` | `~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json` | план |
| Claude Desktop / claude.ai | ZIP: Customize → Skills | `claude_desktop_config.json` | план |
| ChatGPT | Plugins → Skills (Business/Enterprise/Edu) | приложения / плагины | план |

Windows: установщик рассчитан и на Windows (junction, `claude.cmd`), но пока проверен только на macOS.