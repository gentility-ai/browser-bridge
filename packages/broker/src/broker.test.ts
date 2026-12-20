import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { BridgeRequest, BridgeResponse, NativeMessage } from "@browser-bridge/shared";
import {
  NativeHostBroker,
  NativeMessageReader,
  encodeNativeMessage,
  pickBrowserSocket,
} from "./index.js";

function sendNdjsonRequest(
  socket: net.Socket,
  req: BridgeRequest
): Promise<BridgeResponse> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const onData = (chunk: string): void => {
      buf += chunk;
      const idx = buf.indexOf("\n");
      if (idx !== -1) {
        const line = buf.slice(0, idx);
        socket.off("data", onData);
        resolve(JSON.parse(line) as BridgeResponse);
      }
    };
    socket.on("data", onData);
    socket.once("error", reject);
    socket.write(`${JSON.stringify(req)}\n`);
  });
}

test("NativeHostBroker multiplexes concurrent agent sessions and cleans up on disconnect", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bb-broker-test-"));
  const nativeIn = new PassThrough();
  const nativeOut = new PassThrough();

  const receivedByExtension: NativeMessage[] = [];
  const extReader = new NativeMessageReader((raw) => {
    const msg = raw as NativeMessage;
    receivedByExtension.push(msg);
    if (msg.type === "request") {
      // Simulate out-of-order response from Chrome extension
      const delay = msg.sessionId === "session-a" ? 40 : 5;
      setTimeout(() => {
        const resp: BridgeResponse = {
          type: "response",
          id: msg.id,
          ok: true,
          result: { echoedSession: msg.sessionId, method: msg.method },
        };
        nativeIn.write(encodeNativeMessage(resp));
      }, delay);
    }
  });
  extReader.attach(nativeOut);

  const broker = new NativeHostBroker({
    nativeIn,
    nativeOut,
    socketsDir: tmpDir,
    requestTimeoutMs: 5000,
  });

  await broker.start();
  try {
    // Extension says hello
    nativeIn.write(
      encodeNativeMessage({
        type: "hello",
        protocolVersion: 1,
        browser: "brave",
        extensionId: "abcdefghijklmnopabcdefghijklmnop",
      })
    );
    await new Promise((r) => setTimeout(r, 20));

    const discovered = pickBrowserSocket({ socketsDir: tmpDir, browser: "brave" });
    assert.ok(discovered);
    assert.equal(discovered.browser, "brave");
    assert.equal(discovered.socketPath, broker.socketPath);

    // Connect two separate agent clients simultaneously using the SAME client-local request id "1"
    const clientA = net.createConnection(broker.socketPath);
    clientA.setEncoding("utf8");
    const clientB = net.createConnection(broker.socketPath);
    clientB.setEncoding("utf8");

    await Promise.all([
      new Promise<void>((r) => clientA.once("connect", r)),
      new Promise<void>((r) => clientB.once("connect", r)),
    ]);

    const [respA, respB] = await Promise.all([
      sendNdjsonRequest(clientA, {
        type: "request",
        id: "1",
        sessionId: "session-a",
        agentName: "Claude",
        method: "ping",
        params: {},
      }),
      sendNdjsonRequest(clientB, {
        type: "request",
        id: "1",
        sessionId: "session-b",
        agentName: "Gemini",
        method: "ping",
        params: {},
      }),
    ]);

    assert.equal(respA.ok, true);
    assert.equal(respA.id, "1");
    assert.deepEqual(respA.result, { echoedSession: "session-a", method: "ping" });

    assert.equal(respB.ok, true);
    assert.equal(respB.id, "1");
    assert.deepEqual(respB.result, { echoedSession: "session-b", method: "ping" });

    // Disconnect clientA and verify extension receives session_disconnected for session-a
    clientA.end();
    await new Promise((r) => setTimeout(r, 40));

    const disconnectMsg = receivedByExtension.find(
      (m) => m.type === "session_disconnected" && m.sessionId === "session-a"
    );
    assert.ok(disconnectMsg, "Expected session_disconnected notification for session-a");

    clientB.end();
  } finally {
    await broker.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
