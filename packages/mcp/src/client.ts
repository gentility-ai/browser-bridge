import crypto from "node:crypto";
import net from "node:net";
import { pickBrowserSocket } from "@browser-bridge/broker";
import type {
  BridgeMethod,
  BridgeRequest,
  BridgeResponse,
} from "@browser-bridge/shared";

export interface BridgeClientOptions {
  sessionId?: string;
  agentName?: string;
  browser?: string;
  socketPath?: string;
  socketsDir?: string;
  requestTimeoutMs?: number;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class BridgeClient {
  readonly sessionId: string;
  private agentName: string;
  private socket: net.Socket | null = null;
  private connecting: Promise<net.Socket> | null = null;
  private buffer = "";
  private seq = 1;
  private readonly pending = new Map<string, PendingCall>();
  private readonly timeoutMs: number;

  constructor(private readonly options: BridgeClientOptions = {}) {
    this.sessionId =
      options.sessionId ||
      process.env.BROWSER_BRIDGE_SESSION_ID ||
      `sess_${crypto.randomBytes(6).toString("hex")}`;
    this.agentName =
      options.agentName || process.env.BROWSER_BRIDGE_AGENT_NAME || "Agent";
    this.timeoutMs = options.requestTimeoutMs ?? 60_000;
  }

  setAgentName(name: string): void {
    if (name.trim()) {
      this.agentName = name.trim().slice(0, 24);
    }
  }

  getAgentName(): string {
    return this.agentName;
  }

  private async ensureConnected(): Promise<net.Socket> {
    if (this.socket && !this.socket.destroyed) {
      return this.socket;
    }
    if (this.connecting) {
      return this.connecting;
    }

    this.connecting = (async () => {
      const target = pickBrowserSocket({
        browser: this.options.browser,
        socketPath: this.options.socketPath,
        socketsDir: this.options.socketsDir,
      });

      if (!target) {
        throw new Error(
          "No active Browser Bridge extension found. Make sure:\n" +
            "1. You ran `pnpm install-host` to register the Native Messaging host.\n" +
            "2. The Browser Bridge extension (packages/extension/dist) is loaded in Chrome.\n" +
            "3. Chrome is currently open (try clicking Reconnect in the Browser Bridge popup)."
        );
      }

      const sock = await new Promise<net.Socket>((resolve, reject) => {
        const s = net.createConnection(target.socketPath);
        s.setEncoding("utf8");
        const onErr = (err: Error): void => {
          s.destroy();
          reject(
            new Error(
              `Failed to connect to Browser Bridge socket (${target.socketPath}): ${err.message}`
            )
          );
        };
        s.once("error", onErr);
        s.once("connect", () => {
          s.off("error", onErr);
          resolve(s);
        });
      });

      this.socket = sock;
      this.buffer = "";

      sock.on("data", (chunk: string) => {
        this.buffer += chunk;
        let idx = this.buffer.indexOf("\n");
        while (idx !== -1) {
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          if (line) {
            this.handleLine(line);
          }
          idx = this.buffer.indexOf("\n");
        }
      });

      const onDisconnect = (): void => {
        if (this.socket === sock) {
          this.socket = null;
        }
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error("Disconnected from Browser Bridge host"));
          this.pending.delete(id);
        }
      };

      sock.on("close", onDisconnect);
      sock.on("error", onDisconnect);

      return sock;
    })();

    try {
      return await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  private handleLine(line: string): void {
    let msg: BridgeResponse;
    try {
      msg = JSON.parse(line) as BridgeResponse;
    } catch {
      return;
    }
    if (msg.type !== "response" || !msg.id) return;

    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);

    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      entry.reject(new Error(msg.error?.message || "Browser Bridge request failed"));
    }
  }

  async call<T = unknown>(
    method: BridgeMethod,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const sock = await this.ensureConnected();
    const id = `c_${this.seq++}`;

    const req: BridgeRequest = {
      type: "request",
      id,
      sessionId: this.sessionId,
      agentName: this.agentName,
      method,
      params,
    };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for "${method}" after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      sock.write(`${JSON.stringify(req)}\n`, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  async close(): Promise<void> {
    if (this.socket && !this.socket.destroyed) {
      try {
        await Promise.race([
          this.call("session.close"),
          new Promise((r) => setTimeout(r, 400)),
        ]);
      } catch {
        // Best-effort cleanup
      }
      this.socket.destroy();
      this.socket = null;
    }
  }
}
