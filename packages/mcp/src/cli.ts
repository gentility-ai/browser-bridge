#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createBrowserBridgeMcpServer } from "./server.js";

function parseArgs(argv: string[]): {
  agentName?: string;
  browser?: string;
  socketPath?: string;
} {
  const out: { agentName?: string; browser?: string; socketPath?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === "--agent-name" || arg === "-n") && argv[i + 1]) {
      out.agentName = argv[++i];
    } else if ((arg === "--browser" || arg === "-b") && argv[i + 1]) {
      out.browser = argv[++i];
    } else if ((arg === "--socket" || arg === "-s") && argv[i + 1]) {
      out.socketPath = argv[++i];
    }
  }
  return out;
}

const cliOpts = parseArgs(process.argv.slice(2));
const { server, client } = createBrowserBridgeMcpServer(cliOpts);
const transport = new StdioServerTransport();

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  await client.close();
  process.exit(0);
}

process.on("SIGINT", () => {
  shutdown().catch(() => process.exit(0));
});
process.on("SIGTERM", () => {
  shutdown().catch(() => process.exit(0));
});
process.stdin.on("end", () => {
  shutdown().catch(() => process.exit(0));
});

await server.connect(transport);
