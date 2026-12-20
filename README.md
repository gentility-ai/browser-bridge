# Browser Bridge

Control your live Chrome / Chromium browser from **any MCP-compatible AI agent** (Claude Code, Codex, Antigravity, Gemini CLI, Cursor, Windsurf, etc.) with the architecture and ergonomics of `claude-in-chrome`.

## Why Browser Bridge?

- **Uses your real, authenticated browser**: Works inside your normal Chrome, Brave, Arc, Edge, Vivaldi, or Chromium profile — active logins, SSO, cookies, and extensions are already there.
- **Multi-agent session isolation**: Every connecting agent gets its own color-coded Chrome Tab Group, isolated tab scope, element `ref` table, and per-tab CDP attachment. Run Claude, Codex, and Gemini against the same Chrome window in parallel without colliding.
- **High-signal, low-token tools**:
  - `read_page`: Pruned CDP accessibility tree with stable `[ref_N]` handles (`filter="interactive"`, `depth`, `ref_id` drill-down) that never mutates the page DOM.
  - `find`: Fast local fuzzy + synonym element search across the accessibility tree.
  - `computer`: DPR-accurate screenshots, native Retina `zoom` crops, and real trusted CDP mouse/keyboard events (`isTrusted: true`).
  - `form_input`: React/Vue-safe input, textarea, select, checkbox, radio, and `contenteditable` filling.
  - `read_console` & `read_network`: 500-entry ring buffers with regex filtering and response body inspection.
- **Zero background daemon, zero open TCP ports**: Uses Chrome Native Messaging + a `0600` local Unix domain socket (`~/.browser-bridge/sockets/*.sock`). Chrome starts the host when the extension loads and stops it when Chrome closes.
- **Built-in safety controls**: Extension popup with live session list, **Pause All** kill switch, **Detach All**, toggleable existing-tab adoption, wildcard domain blocklist (`*.bank.com`), and an unobtrusive active-tab border + Pause pill.

---

## Requirements

- **macOS or Linux**
- **Node.js >= 20** and **pnpm**
- **Chrome** (or Brave, Arc, Microsoft Edge, Vivaldi, Chromium)

---

## Installation

### 1. Clone, build, and register the Native Messaging host

```bash
git clone https://github.com/gentility-ai/browser-bridge.git
cd browser-bridge
pnpm install
pnpm build
pnpm install-host
```

`pnpm install-host`:
- Creates a launcher at `~/.browser-bridge/bin/browser-bridge-host` pinned to your Node binary path (so Chrome's minimal `PATH` on macOS always launches cleanly).
- Registers `com.browser_bridge.host.json` in `NativeMessagingHosts/` for every Chromium browser detected on your machine (pass `--all` to register all supported browsers unconditionally).
- Prints the exact MCP config snippet with your local paths.

### 2. Load the Chrome extension

1. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`, etc.)
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked** and select `packages/extension/dist` inside your cloned repo
4. Click the **Browser Bridge** toolbar icon and confirm the status badge says **Connected**

> **Note:** `packages/extension/static/extension-public-key.txt` contains only a public RSA key so unpacked installs always receive the same deterministic Extension ID (`akmhekabdoppchmghhokmboibbgcdbhi`) matching the Native Messaging manifest.

---

## Connect Your Agents

Replace `/path/to/browser-bridge` with the absolute path where you cloned the repo (or copy the exact command printed by `pnpm install-host`).

### Claude Code

```bash
claude mcp add --scope user browser-bridge -- \
  node /path/to/browser-bridge/packages/mcp/dist/cli.js \
  --agent-name Claude
```

### Antigravity (`agy`)

Add to `~/.gemini/config/mcp_config.json`:

```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "node",
      "args": [
        "/path/to/browser-bridge/packages/mcp/dist/cli.js",
        "--agent-name",
        "Antigravity"
      ]
    }
  }
}
```

### Codex

```bash
codex mcp add browser-bridge -- \
  node /path/to/browser-bridge/packages/mcp/dist/cli.js \
  --agent-name Codex
```

### Gemini CLI

```bash
gemini mcp add --scope user \
  -e BROWSER_BRIDGE_AGENT_NAME=Gemini \
  browser-bridge node /path/to/browser-bridge/packages/mcp/dist/cli.js
```

### Cursor / Windsurf / Generic MCP Client

```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "node",
      "args": ["/path/to/browser-bridge/packages/mcp/dist/cli.js"]
    }
  }
}
```

> **Tip:** On macOS with Homebrew, using `/opt/homebrew/bin/node` instead of bare `node` avoids `PATH` issues in GUI apps.

#### Optional CLI Flags & Environment Variables

| Flag | Environment Variable | Purpose |
| :--- | :--- | :--- |
| `--agent-name <name>` | `BROWSER_BRIDGE_AGENT_NAME` | Chrome tab group title (defaults to MCP `clientInfo.name`). |
| `--browser <name>` | `BROWSER_BRIDGE_BROWSER` | Prefer a specific browser (`chrome`, `brave`, `edge`, `vivaldi`, `opera`) when multiple browsers are open. |
| `--socket <path>` | — | Connect to an explicit Unix socket path. |

### Optional: Install the Agent Playbook Skill

[`SKILL.md`](./SKILL.md) teaches agents the high-signal loop (`tabs_context` → `read_page(filter="interactive")` → `ref`-targeted clicks / `zoom` / human handoff for 2FA & CAPTCHAs):

```bash
# Antigravity
mkdir -p ~/.gemini/config/skills/browser-bridge
ln -sf /path/to/browser-bridge/SKILL.md ~/.gemini/config/skills/browser-bridge/SKILL.md

# Claude Code
mkdir -p ~/.claude/skills/browser-bridge
ln -sf /path/to/browser-bridge/SKILL.md ~/.claude/skills/browser-bridge/SKILL.md

# Codex
mkdir -p ~/.codex/skills/browser-bridge
ln -sf /path/to/browser-bridge/SKILL.md ~/.codex/skills/browser-bridge/SKILL.md
```

---

## MCP Tools (15)

| Tool | Description |
| :--- | :--- |
| `tabs_context` | List this session's Chrome tab group & tabs (`createIfEmpty`, `includeAllTabs`). |
| `tabs_create` | Open a new tab inside this session's tab group. |
| `tabs_close` | Close a tab in this session. |
| `tabs_adopt` | Attach the user's active tab (or a specified `tabId`) into this session. |
| `navigate` | Navigate to a URL, or `'back'`, `'forward'`, `'reload'`. |
| `read_page` | Pruned accessibility tree with `[ref_N]` handles (`filter`, `depth`, `ref_id`, `max_chars`). |
| `get_page_text` | Clean readable page text (`<article>` / `<main>` prioritized). |
| `find` | Fuzzy + synonym search over page elements returning `[ref_N]` matches. |
| `computer` | `screenshot`, Retina `zoom`, `click`, `double_click`, `triple_click`, `right_click`, `hover`, `drag`, `type`, `key`, `scroll`, `wait`. |
| `form_input` | React/Vue-safe value setting for inputs, textareas, selects, checkboxes, radios, contenteditable. |
| `javascript_exec` | Run JavaScript (including `async`/`await`) in the page's main world. |
| `read_console` | Read/filter buffered console logs and uncaught exceptions (`pattern`, `only_errors`, `clear`). |
| `read_network` | Read/filter buffered HTTP/fetch/XHR requests, or fetch response bodies by `request_id`. |
| `resize_window` | Resize the browser window for responsive testing. |
| `handle_dialog` | Accept or dismiss JS `alert` / `confirm` / `prompt` dialogs. |

---

## Architecture

```
Any MCP Agent (Claude Code, Codex, Antigravity, Gemini CLI, Cursor, ...)
   │  MCP over stdio
   ▼
packages/mcp         (15-tool MCP server, auto-discovers browser sockets)
   │  NDJSON over ~/.browser-bridge/sockets/*.sock (mode 0600)
   ▼
packages/broker      (Chrome Native Messaging host, multiplexes N sessions)
   │  4-byte length-prefixed Native Messaging stdio
   ▼
packages/extension   (MV3 extension: chrome.debugger CDP, chrome.tabGroups, popup UI)
```

---

## Troubleshooting

- **Extension popup says "Disconnected"**: Run `pnpm build && pnpm install-host`, then click **Reconnect** in the Browser Bridge popup (or reload the extension in `chrome://extensions`). Check `~/.browser-bridge/logs/native-host.log` for details.
- **"Another debugger is already attached"**: Chrome allows only one debugger per tab. Close Chrome DevTools on that tab, or let the agent open a new tab with `tabs_create`.
- **After pulling updates**: Run `pnpm build`, then click the reload icon (**↻**) on **Browser Bridge** in `chrome://extensions`.
- **Uninstall**: Run `pnpm uninstall-host` and remove the unpacked extension from `chrome://extensions`.

---

## Development

```bash
pnpm build
pnpm typecheck
pnpm test
```

## License

[MIT](./LICENSE)
