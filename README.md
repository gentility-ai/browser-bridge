# Browser Bridge

Agent-agnostic Chrome/Chromium browser automation with the architecture and ergonomics of `claude-in-chrome`:

- **Live authenticated browser**: Runs inside your real Chrome/Brave/Arc/Edge/Vivaldi profile (existing cookies, SSO, extensions).
- **Multi-agent session isolation**: Each connecting MCP agent automatically gets its own color-coded Chrome Tab Group, per-tab CDP attachment, and element `ref` registry — multiple agents can run in parallel without colliding.
- **High-signal, low-token tools**: Pruned accessibility trees with stable `[ref_N]` handles (`read_page`), fuzzy element search (`find`), DPR-accurate screenshots + native Retina `zoom` (`computer`), React/Vue-safe `form_input`, and ring-buffered `read_console` / `read_network`.
- **Safety controls**: Extension popup with live session list, Pause All kill switch, Detach All debuggers, per-domain blocklist, and an active-tab perimeter indicator.

## Architecture

```
Any MCP Agent (Claude Code, Codex, Gemini, Cursor, T3 Code, ...)
   │  MCP over stdio
   ▼
packages/mcp         (15-tool MCP server, auto-discovers browser sockets)
   │  NDJSON over ~/.browser-bridge/sockets/*.sock (chmod 0600)
   ▼
packages/broker      (Chrome Native Messaging host, multiplexes N sessions)
   │  4-byte length-prefixed Native Messaging stdio
   ▼
packages/extension   (MV3 extension: chrome.debugger CDP, chrome.tabGroups, popup UI)
```

## Setup

```bash
pnpm install
pnpm build
pnpm install-host
```

Then load the extension in Chrome (or Brave, Arc, Edge, Vivaldi):

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select `packages/extension/dist`
4. Click the **Browser Bridge** toolbar icon and confirm it shows **Connected**

## Connect Any Agent

`pnpm install-host` prints the exact MCP snippet for your machine. Example:

```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/abs/path/to/packages/mcp/dist/cli.js"]
    }
  }
}
```

Optional flags / env vars:
- `--agent-name "Claude"` / `BROWSER_BRIDGE_AGENT_NAME`: Custom Chrome tab group label (defaults to the MCP client's `clientInfo.name`).
- `--browser brave` / `BROWSER_BRIDGE_BROWSER`: Pick a specific Chromium browser when multiple browsers are open.

## Optional: Agent Skill

Copy or reference [`SKILL.md`](./SKILL.md) in your agent's skills/instructions so it follows the optimal `tabs_context` → `read_page(filter="interactive")` → `ref`-targeted interaction loop.

## Development & Tests

```bash
pnpm typecheck
pnpm test
```
