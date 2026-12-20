import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import type {
  BridgeRequest,
  BridgeResponse,
  NativeMessage,
  SocketRegistration,
} from "@browser-bridge/shared";
import { ensureSocketsDir } from "./discovery.js";
import { NativeMessageReader, writeNativeMessage } from "./framing.js";

export interface BrokerOptions {
  nativeIn: Readable;
  nativeOut: Writable;
  socketsDir?: string;
  requestTimeoutMs?: number;
  log?: (msg: string) => void;
}

interface ConnectedClient {
  socket: net.Socket;
  sessionIds: Set<string>;
  buffer: string;
}

interface PendingRequest {
  client: ConnectedClient;
  originalId: string;
  timer: ReturnType<typeof setTimeout>;
}

export class NativeHostBroker {
  readonly instanceId: string;
  readonly socketPath: string;
  readonly metaPath: string;

  private readonly server: net.Server;
  private readonly clients = new Set<ConnectedClient>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private readonly log: (msg: string) => void;

  private browser = "chrome";
  private extensionId?: string;
  private startedAt = Date.now();
  private closed = false;
  private seq = 1;

  constructor(private readonly options: BrokerOptions) {
    this.instanceId = `host-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
    const dir = options.socketsDir ?? ensureSocketsDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.socketPath = path.join(dir, `${this.instanceId}.sock`);
    this.metaPath = path.join(dir, `${this.instanceId}.json`);
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60_000;
    this.log = options.log ?? (() => {});

    this.server = net.createServer((socket) => this.handleClientConnection(socket));
  }

  async start(): Promise<void> {
    if (fs.existsSync(this.socketPath)) {
      fs.unlinkSync(this.socketPath);
    }

    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.socketPath, () => {
        this.server.off("error", reject);
        resolve();
      });
    });

    try {
      fs.chmodSync(this.socketPath, 0o600);
    } catch {
      // Ignore on platforms where chmod on sockets is unsupported
    }

    this.writeMetadata();

    const reader = new NativeMessageReader(
      (msg) => this.handleNativeMessage(msg as NativeMessage),
      (err) => this.log(`Native reader error: ${err.message}`)
    );
    reader.attach(this.options.nativeIn);

    this.options.nativeIn.on("end", () => {
      this.log("Native stdin closed; shutting down broker");
      this.close().catch(() => {});
    });
    this.options.nativeIn.on("error", (err) => {
      this.log(`Native stdin error: ${err.message}`);
      this.close().catch(() => {});
    });
  }

  private writeMetadata(): void {
    const reg: SocketRegistration = {
      id: this.instanceId,
      pid: process.pid,
      socketPath: this.socketPath,
      browser: this.browser,
      extensionId: this.extensionId,
      startedAt: this.startedAt,
    };
    fs.writeFileSync(this.metaPath, JSON.stringify(reg, null, 2), { mode: 0o600 });
  }

  private handleNativeMessage(msg: NativeMessage): void {
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "hello") {
      if (msg.browser) this.browser = msg.browser;
      if (msg.extensionId) this.extensionId = msg.extensionId;
      this.writeMetadata();
      this.log(`Extension connected: browser=${this.browser} id=${this.extensionId ?? "?"}`);
      return;
    }

    if (msg.type === "response") {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);

      const outgoing: BridgeResponse = {
        ...msg,
        id: entry.originalId,
      };
      this.sendToClient(entry.client, outgoing);
    }
  }

  private handleClientConnection(socket: net.Socket): void {
    const client: ConnectedClient = {
      socket,
      sessionIds: new Set(),
      buffer: "",
    };
    this.clients.add(client);
    socket.setEncoding("utf8");

    socket.on("data", (chunk: string) => {
      client.buffer += chunk;
      let idx = client.buffer.indexOf("\n");
      while (idx !== -1) {
        const line = client.buffer.slice(0, idx).trim();
        client.buffer = client.buffer.slice(idx + 1);
        if (line) {
          this.handleClientLine(client, line);
        }
        idx = client.buffer.indexOf("\n");
      }
    });

    const cleanup = (): void => {
      if (!this.clients.delete(client)) return;

      for (const [brokerId, req] of Array.from(this.pending.entries())) {
        if (req.client === client) {
          clearTimeout(req.timer);
          this.pending.delete(brokerId);
        }
      }

      if (!this.closed) {
        for (const sessionId of client.sessionIds) {
          writeNativeMessage(this.options.nativeOut, {
            type: "session_disconnected",
            sessionId,
          });
        }
      }
    };

    socket.on("close", cleanup);
    socket.on("error", cleanup);
  }

  private handleClientLine(client: ConnectedClient, line: string): void {
    let parsed: BridgeRequest;
    try {
      parsed = JSON.parse(line) as BridgeRequest;
    } catch {
      return;
    }

    if (!parsed || parsed.type !== "request" || !parsed.id || !parsed.method) {
      return;
    }

    if (parsed.sessionId) {
      client.sessionIds.add(parsed.sessionId);
    }

    const brokerReqId = `req_${this.seq++}`;
    const timer = setTimeout(() => {
      const entry = this.pending.get(brokerReqId);
      if (!entry) return;
      this.pending.delete(brokerReqId);
      this.sendToClient(entry.client, {
        type: "response",
        id: entry.originalId,
        ok: false,
        error: {
          code: "TIMEOUT",
          message: `Timed out after ${this.requestTimeoutMs}ms waiting for browser extension response to "${parsed.method}"`,
        },
      });
    }, this.requestTimeoutMs);

    this.pending.set(brokerReqId, {
      client,
      originalId: parsed.id,
      timer,
    });

    const forwarded: BridgeRequest = {
      ...parsed,
      id: brokerReqId,
    };

    try {
      writeNativeMessage(this.options.nativeOut, forwarded);
    } catch (err) {
      clearTimeout(timer);
      this.pending.delete(brokerReqId);
      this.sendToClient(client, {
        type: "response",
        id: parsed.id,
        ok: false,
        error: {
          code: "NATIVE_WRITE_ERROR",
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  private sendToClient(client: ConnectedClient, msg: BridgeResponse): void {
    if (client.socket.destroyed) return;
    try {
      client.socket.write(`${JSON.stringify(msg)}\n`);
    } catch {
      // Client disconnected mid-write
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;

    for (const [brokerId, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.sendToClient(entry.client, {
        type: "response",
        id: entry.originalId,
        ok: false,
        error: {
          code: "BROKER_CLOSED",
          message: "Browser extension disconnected",
        },
      });
      this.pending.delete(brokerId);
    }

    for (const client of this.clients) {
      client.socket.destroy();
    }
    this.clients.clear();

    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });

    for (const f of [this.socketPath, this.metaPath]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // Ignore
      }
    }
  }
}
