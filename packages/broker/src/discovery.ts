import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SocketRegistration } from "@browser-bridge/shared";

export function getBridgeHomeDir(): string {
  return process.env.BROWSER_BRIDGE_HOME || path.join(os.homedir(), ".browser-bridge");
}

export function getSocketsDir(): string {
  return path.join(getBridgeHomeDir(), "sockets");
}

export function ensureSocketsDir(): string {
  const dir = getSocketsDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export function listActiveSockets(socketsDir = getSocketsDir()): SocketRegistration[] {
  if (!fs.existsSync(socketsDir)) return [];
  const files = fs.readdirSync(socketsDir).filter((f) => f.endsWith(".json"));
  const active: SocketRegistration[] = [];

  for (const file of files) {
    const metaPath = path.join(socketsDir, file);
    try {
      const reg = JSON.parse(fs.readFileSync(metaPath, "utf8")) as SocketRegistration;
      if (isProcessAlive(reg.pid) && fs.existsSync(reg.socketPath)) {
        active.push(reg);
      } else {
        // Reap stale registration + socket
        try {
          fs.unlinkSync(metaPath);
        } catch {
          // Ignore
        }
        try {
          if (reg.socketPath && fs.existsSync(reg.socketPath)) {
            fs.unlinkSync(reg.socketPath);
          }
        } catch {
          // Ignore
        }
      }
    } catch {
      try {
        fs.unlinkSync(metaPath);
      } catch {
        // Ignore
      }
    }
  }

  // Newest started first
  active.sort((a, b) => b.startedAt - a.startedAt);
  return active;
}

export function pickBrowserSocket(options: {
  browser?: string;
  socketPath?: string;
  socketsDir?: string;
} = {}): SocketRegistration | null {
  if (options.socketPath) {
    return {
      id: "explicit",
      pid: process.pid,
      socketPath: options.socketPath,
      browser: options.browser ?? "custom",
      startedAt: Date.now(),
    };
  }

  const active = listActiveSockets(options.socketsDir);
  if (active.length === 0) return null;

  const preferredBrowser = (options.browser || process.env.BROWSER_BRIDGE_BROWSER || "")
    .trim()
    .toLowerCase();
  if (preferredBrowser) {
    const match = active.find((s) => s.browser.toLowerCase() === preferredBrowser);
    if (match) return match;
  }
  return active[0];
}
