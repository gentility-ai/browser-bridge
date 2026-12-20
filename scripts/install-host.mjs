#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOST_NAME = "com.browser_bridge.host";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const extDistDir = path.join(repoRoot, "packages/extension/dist");
const extIdFile = path.join(extDistDir, "extension-id.txt");
const nativeHostJs = path.join(repoRoot, "packages/broker/dist/native-host.js");
const mcpCliJs = path.join(repoRoot, "packages/mcp/dist/cli.js");

const bridgeHome = process.env.BROWSER_BRIDGE_HOME || path.join(os.homedir(), ".browser-bridge");
const binDir = path.join(bridgeHome, "bin");
const launcherPath = path.join(binDir, "browser-bridge-host");

function resolveStableNodePath() {
  for (const candidate of ["/opt/homebrew/bin/node", "/usr/local/bin/node"]) {
    try {
      if (fs.existsSync(candidate) && fs.realpathSync(candidate) === fs.realpathSync(process.execPath)) {
        return candidate;
      }
    } catch {
      // Ignore
    }
  }
  return process.execPath;
}

const nodeBin = resolveStableNodePath();

const uninstall = process.argv.includes("--uninstall");
const installAll = process.argv.includes("--all");

function getBrowserTargets() {
  const home = os.homedir();
  if (process.platform === "darwin") {
    const appSupport = path.join(home, "Library/Application Support");
    return [
      { name: "Google Chrome", base: path.join(appSupport, "Google/Chrome") },
      { name: "Google Chrome Beta", base: path.join(appSupport, "Google/Chrome Beta") },
      { name: "Google Chrome Canary", base: path.join(appSupport, "Google/Chrome Canary") },
      { name: "Brave", base: path.join(appSupport, "BraveSoftware/Brave-Browser") },
      { name: "Arc", base: path.join(appSupport, "Arc/User Data") },
      { name: "Microsoft Edge", base: path.join(appSupport, "Microsoft Edge") },
      { name: "Vivaldi", base: path.join(appSupport, "Vivaldi") },
      { name: "Chromium", base: path.join(appSupport, "Chromium") },
    ].map((b) => ({
      ...b,
      hostsDir: path.join(b.base, "NativeMessagingHosts"),
    }));
  }

  if (process.platform === "linux") {
    const cfg = path.join(home, ".config");
    return [
      { name: "Google Chrome", base: path.join(cfg, "google-chrome") },
      { name: "Chromium", base: path.join(cfg, "chromium") },
      { name: "Brave", base: path.join(cfg, "BraveSoftware/Brave-Browser") },
      { name: "Microsoft Edge", base: path.join(cfg, "microsoft-edge") },
      { name: "Vivaldi", base: path.join(cfg, "vivaldi") },
    ].map((b) => ({
      ...b,
      hostsDir: path.join(b.base, "NativeMessagingHosts"),
    }));
  }

  throw new Error(`Unsupported platform: ${process.platform} (supported: macOS, Linux)`);
}

if (uninstall) {
  let removed = 0;
  for (const target of getBrowserTargets()) {
    const manifestPath = path.join(target.hostsDir, `${HOST_NAME}.json`);
    if (fs.existsSync(manifestPath)) {
      fs.unlinkSync(manifestPath);
      console.log(`Removed ${target.name} manifest: ${manifestPath}`);
      removed++;
    }
  }
  if (fs.existsSync(launcherPath)) {
    fs.unlinkSync(launcherPath);
    console.log(`Removed launcher: ${launcherPath}`);
  }
  if (removed === 0) {
    console.log("No Browser Bridge Native Messaging manifests were installed.");
  }
  process.exit(0);
}

if (!fs.existsSync(extIdFile) || !fs.existsSync(nativeHostJs)) {
  console.error("Build outputs not found. Run `pnpm build` first.");
  process.exit(1);
}

const extensionId = fs.readFileSync(extIdFile, "utf8").trim();
if (!/^[a-p]{32}$/.test(extensionId)) {
  console.error(`Invalid extension ID in ${extIdFile}: "${extensionId}"`);
  process.exit(1);
}

fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });

// Use stable absolute Node path so Chrome's minimal PATH on macOS always launches cleanly
const launcherScript = `#!/bin/sh
exec "${nodeBin}" "${nativeHostJs}" "$@"
`;
fs.writeFileSync(launcherPath, launcherScript, { mode: 0o755 });

const manifest = {
  name: HOST_NAME,
  description: "Browser Bridge Native Messaging Broker",
  path: launcherPath,
  type: "stdio",
  allowed_origins: [`chrome-extension://${extensionId}/`],
};

const targets = getBrowserTargets();
const installed = [];

for (const target of targets) {
  if (installAll || fs.existsSync(target.base)) {
    fs.mkdirSync(target.hostsDir, { recursive: true });
    const manifestPath = path.join(target.hostsDir, `${HOST_NAME}.json`);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    installed.push({ name: target.name, manifestPath });
  }
}

if (installed.length === 0) {
  // Always install Google Chrome as fallback
  const chrome = targets[0];
  fs.mkdirSync(chrome.hostsDir, { recursive: true });
  const manifestPath = path.join(chrome.hostsDir, `${HOST_NAME}.json`);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  installed.push({ name: chrome.name, manifestPath });
}

console.log("Browser Bridge Native Messaging host installed!\n");
console.log(`Extension ID: ${extensionId}`);
console.log(`Launcher:     ${launcherPath}`);
console.log("\nRegistered browsers:");
for (const item of installed) {
  console.log(`  - ${item.name}: ${item.manifestPath}`);
}

console.log("\nNext steps:");
console.log("  1. Open chrome://extensions (or brave://extensions, etc.)");
console.log("  2. Enable 'Developer mode' -> 'Load unpacked'");
console.log(`  3. Select: ${extDistDir}`);
console.log("  4. Click the Browser Bridge extension icon and verify it says 'Connected'.");
console.log("\nAdd this MCP server to any agent (Claude Code, Codex, Cursor, Gemini, T3 Code):");
console.log(
  JSON.stringify(
    {
      mcpServers: {
        "browser-bridge": {
          command: nodeBin,
          args: [mcpCliJs],
        },
      },
    },
    null,
    2
  )
);
