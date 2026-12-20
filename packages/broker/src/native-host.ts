#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { NativeHostBroker } from "./broker.js";
import { getBridgeHomeDir } from "./discovery.js";

const logDir = path.join(getBridgeHomeDir(), "logs");
fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
const logFile = path.join(logDir, "native-host.log");

function log(message: string): void {
  const line = `[${new Date().toISOString()}] [pid=${process.pid}] ${message}\n`;
  try {
    fs.appendFileSync(logFile, line, { mode: 0o600 });
  } catch {
    // Ignore log errors; NEVER write to stdout (reserved for Native Messaging)
  }
}

const broker = new NativeHostBroker({
  nativeIn: process.stdin,
  nativeOut: process.stdout,
  log,
});

const shutdown = (): void => {
  broker.close().finally(() => process.exit(0));
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("uncaughtException", (err) => {
  log(`Uncaught exception: ${err.stack ?? err.message}`);
  shutdown();
});

broker
  .start()
  .then(() => {
    log(`Broker listening on ${broker.socketPath}`);
  })
  .catch((err) => {
    log(`Failed to start broker: ${err instanceof Error ? err.stack : String(err)}`);
    process.exit(1);
  });
