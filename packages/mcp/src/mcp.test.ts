import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  NativeHostBroker,
  NativeMessageReader,
  encodeNativeMessage,
} from "@browser-bridge/broker";
import type { BridgeResponse, NativeMessage } from "@browser-bridge/shared";
import { createBrowserBridgeMcpServer } from "./server.js";

test("MCP server routes tools end-to-end through NativeHostBroker and returns MCP image content", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bb-mcp-test-"));
  const nativeIn = new PassThrough();
  const nativeOut = new PassThrough();

  const seenRequests: Array<{ sessionId: string; agentName?: string; method: string }> = [];

  const extReader = new NativeMessageReader((raw) => {
    const msg = raw as NativeMessage;
    if (msg.type !== "request") return;
    seenRequests.push({
      sessionId: msg.sessionId,
      agentName: msg.agentName,
      method: msg.method,
    });

    let result: unknown = { ok: true };
    if (msg.method === "tabs.context") {
      result = {
        session: {
          sessionId: msg.sessionId,
          agentName: msg.agentName,
          groupId: 10,
          color: "blue",
          tabIds: [42],
          activeTabId: 42,
        },
        tabs: [
          {
            tabId: 42,
            title: "Example",
            url: "https://example.com",
            active: true,
            windowId: 1,
            groupId: 10,
            attached: true,
          },
        ],
      };
    } else if (msg.method === "page.computer" && msg.params.action === "screenshot") {
      result = {
        mimeType: "image/jpeg",
        base64: "AQIDBA==",
        imageWidth: 1280,
        imageHeight: 800,
        viewportWidth: 1280,
        viewportHeight: 800,
        scaleX: 1,
        scaleY: 1,
      };
    }

    const resp: BridgeResponse = {
      type: "response",
      id: msg.id,
      ok: true,
      result,
    };
    nativeIn.write(encodeNativeMessage(resp));
  });
  extReader.attach(nativeOut);

  const broker = new NativeHostBroker({
    nativeIn,
    nativeOut,
    socketsDir: tmpDir,
  });
  await broker.start();

  const { server, client: bridgeClient } = createBrowserBridgeMcpServer({
    socketsDir: tmpDir,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client(
    { name: "test-agent-codex", version: "1.0.0" },
    { capabilities: {} }
  );

  try {
    await Promise.all([
      server.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    const tools = await mcpClient.listTools();
    assert.ok(tools.tools.length >= 14, `Expected >=14 tools, got ${tools.tools.length}`);

    const ctxRes = await mcpClient.callTool({
      name: "tabs_context",
      arguments: { createIfEmpty: true },
    });
    assert.equal(ctxRes.isError, undefined);
    // Verify clientInfo.name from MCP initialize handshake was automatically used as agentName!
    assert.equal(seenRequests[0].agentName, "test-agent-codex");
    assert.equal(seenRequests[0].method, "tabs.context");

    const shotRes = await mcpClient.callTool({
      name: "computer",
      arguments: { action: "screenshot", tabId: 42 },
    });
    const content = shotRes.content as Array<{ type: string; data?: string; mimeType?: string }>;
    assert.equal(content[0].type, "image");
    assert.equal(content[0].mimeType, "image/jpeg");
    assert.equal(content[0].data, "AQIDBA==");
  } finally {
    await mcpClient.close();
    await bridgeClient.close();
    await broker.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
