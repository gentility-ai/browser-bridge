import {
  NATIVE_HOST_NAME,
  PROTOCOL_VERSION,
  type BridgeRequest,
  type BridgeResponse,
  type NativeMessage,
} from "@browser-bridge/shared";
import { CdpManager } from "./cdp.js";
import { SessionManager } from "./sessions.js";
import { getCachedSettings, loadSettings, updateSettings } from "./settings.js";

const KEEPALIVE_ALARM = "browser_bridge_keepalive";

const cdp = new CdpManager();
const sessions = new SessionManager(cdp);

let port: chrome.runtime.Port | null = null;
let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let lastDisconnectError: string | null = null;

function detectBrowserName(): string {
  const ua = navigator.userAgent;
  if (ua.includes("Edg/")) return "edge";
  if (ua.includes("Vivaldi/")) return "vivaldi";
  if (ua.includes("OPR/")) return "opera";
  if ((navigator as unknown as { brave?: unknown }).brave) return "brave";
  return "chrome";
}

function connectNative(): void {
  if (port) return;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  try {
    const p = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    port = p;
    lastDisconnectError = null;

    p.onMessage.addListener((raw: unknown) => {
      reconnectAttempt = 0;
      handleNativeMessage(raw as NativeMessage).catch((err) => {
        console.error("[Browser Bridge] unhandled message error:", err);
      });
    });

    p.onDisconnect.addListener(() => {
      const errMsg = chrome.runtime.lastError?.message ?? "Native host disconnected";
      lastDisconnectError = errMsg;
      port = null;
      scheduleReconnect();
    });

    const manifest = chrome.runtime.getManifest();
    p.postMessage({
      type: "hello",
      protocolVersion: PROTOCOL_VERSION,
      browser: detectBrowserName(),
      extensionVersion: manifest.version,
      extensionId: chrome.runtime.id,
    });
  } catch (err) {
    lastDisconnectError = err instanceof Error ? err.message : String(err);
    port = null;
    scheduleReconnect();
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer || port) return;
  const delayMs = Math.min(30_000, 1000 * Math.pow(1.8, Math.min(reconnectAttempt, 6)));
  reconnectAttempt++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectNative();
  }, delayMs);
}

function postResponse(resp: BridgeResponse): void {
  if (!port) return;
  try {
    port.postMessage(resp);
  } catch (err) {
    console.error("[Browser Bridge] postMessage failed:", err);
  }
}

async function handleNativeMessage(msg: NativeMessage): Promise<void> {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "session_disconnected") {
    await sessions.closeSession(msg.sessionId);
    return;
  }

  if (msg.type !== "request") return;

  try {
    const result = await dispatchRequest(msg);
    postResponse({
      type: "response",
      id: msg.id,
      ok: true,
      result,
    });
  } catch (err) {
    postResponse({
      type: "response",
      id: msg.id,
      ok: false,
      error: {
        code: "EXECUTION_ERROR",
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}

async function dispatchRequest(req: BridgeRequest): Promise<unknown> {
  await loadSettings();
  const settings = getCachedSettings();

  if (req.method === "ping") {
    return {
      ok: true,
      browser: detectBrowserName(),
      extensionId: chrome.runtime.id,
      paused: settings.paused,
      activeSessions: sessions.listSessions().length,
    };
  }

  if (req.method === "session.register") {
    const s = sessions.getOrCreateSession(req.sessionId, req.agentName);
    return {
      sessionId: s.sessionId,
      agentName: s.agentName,
      color: s.color,
      groupId: s.groupId,
    };
  }

  if (req.method === "session.close") {
    await sessions.closeSession(req.sessionId);
    return { closed: true };
  }

  if (settings.paused) {
    throw new Error(
      "Browser Bridge is currently PAUSED by the user. Resume it from the Browser Bridge extension popup."
    );
  }

  const p = req.params ?? {};
  const reqTabId = typeof p.tabId === "number" ? p.tabId : undefined;

  switch (req.method) {
    case "tabs.context":
      return sessions.getContext(req.sessionId, {
        createIfEmpty: Boolean(p.createIfEmpty),
        includeAllTabs: Boolean(p.includeAllTabs),
        agentName: req.agentName,
      });

    case "tabs.create":
      return sessions.createTab(
        req.sessionId,
        typeof p.url === "string" ? p.url : undefined,
        req.agentName
      );

    case "tabs.close":
      if (reqTabId === undefined) throw new Error("tabs.close requires tabId");
      return sessions.closeTab(req.sessionId, reqTabId);

    case "tabs.adopt":
      return sessions.adoptTab(req.sessionId, reqTabId, req.agentName);

    case "page.navigate":
      if (typeof p.url !== "string" || !p.url.trim()) {
        throw new Error("page.navigate requires url (or 'back', 'forward', 'reload')");
      }
      return sessions.navigateTab(req.sessionId, reqTabId, p.url, req.agentName);

    case "page.read": {
      const tabId = await sessions.resolveTab(req.sessionId, reqTabId, req.agentName);
      return cdp.readPage(tabId, {
        filter: p.filter === "interactive" ? "interactive" : "all",
        depth: typeof p.depth === "number" ? p.depth : undefined,
        refId: typeof p.refId === "string" ? p.refId : undefined,
        maxChars: typeof p.maxChars === "number" ? p.maxChars : undefined,
      });
    }

    case "page.text": {
      const tabId = await sessions.resolveTab(req.sessionId, reqTabId, req.agentName);
      return cdp.getPageText(
        tabId,
        typeof p.maxChars === "number" ? p.maxChars : undefined
      );
    }

    case "page.find": {
      const tabId = await sessions.resolveTab(req.sessionId, reqTabId, req.agentName);
      if (typeof p.query !== "string" || !p.query.trim()) {
        throw new Error("page.find requires a non-empty query");
      }
      return cdp.findElements(
        tabId,
        p.query,
        typeof p.maxResults === "number" ? p.maxResults : 20
      );
    }

    case "page.computer": {
      const tabId = await sessions.resolveTab(req.sessionId, reqTabId, req.agentName);
      return cdp.performComputerAction(tabId, p);
    }

    case "page.form_input": {
      const tabId = await sessions.resolveTab(req.sessionId, reqTabId, req.agentName);
      if (typeof p.ref !== "string" || !p.ref) {
        throw new Error("page.form_input requires ref");
      }
      return cdp.setFormInput(
        tabId,
        p.ref,
        p.value as string | boolean | number
      );
    }

    case "page.javascript": {
      const tabId = await sessions.resolveTab(req.sessionId, reqTabId, req.agentName);
      if (typeof p.code !== "string" || !p.code.trim()) {
        throw new Error("page.javascript requires code");
      }
      return cdp.evaluateJavascript(
        tabId,
        p.code,
        typeof p.maxChars === "number" ? p.maxChars : undefined
      );
    }

    case "page.console": {
      const tabId = await sessions.resolveTab(req.sessionId, reqTabId, req.agentName);
      await cdp.attach(tabId);
      return cdp.readConsole(tabId, {
        pattern: typeof p.pattern === "string" ? p.pattern : undefined,
        onlyErrors: Boolean(p.onlyErrors),
        limit: typeof p.limit === "number" ? p.limit : undefined,
        clear: Boolean(p.clear),
      });
    }

    case "page.network": {
      const tabId = await sessions.resolveTab(req.sessionId, reqTabId, req.agentName);
      await cdp.attach(tabId);
      return cdp.readNetwork(tabId, {
        urlPattern: typeof p.urlPattern === "string" ? p.urlPattern : undefined,
        method: typeof p.method === "string" ? p.method : undefined,
        statusMin: typeof p.statusMin === "number" ? p.statusMin : undefined,
        onlyFailed: Boolean(p.onlyFailed),
        limit: typeof p.limit === "number" ? p.limit : undefined,
        clear: Boolean(p.clear),
      });
    }

    case "page.network_body": {
      const tabId = await sessions.resolveTab(req.sessionId, reqTabId, req.agentName);
      if (typeof p.requestId !== "string" || !p.requestId) {
        throw new Error("page.network_body requires requestId");
      }
      return cdp.getNetworkBody(tabId, p.requestId);
    }

    case "page.resize": {
      const width = Number(p.width);
      const height = Number(p.height);
      if (!Number.isFinite(width) || !Number.isFinite(height) || width < 200 || height < 200) {
        throw new Error("page.resize requires valid width and height (>= 200)");
      }
      return sessions.resizeWindow(req.sessionId, reqTabId, width, height);
    }

    case "page.dialog": {
      const tabId = await sessions.resolveTab(req.sessionId, reqTabId, req.agentName);
      const action = p.action === "accept" ? "accept" : "dismiss";
      return cdp.handleDialog(
        tabId,
        action,
        typeof p.promptText === "string" ? p.promptText : undefined
      );
    }

    default:
      throw new Error(`Unknown bridge method: ${String(req.method)}`);
  }
}

// Popup and content-script UI messages
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    const m = message as Record<string, unknown>;
    if (m.type === "popup_get_status") {
      const settings = await loadSettings();
      sendResponse({
        connected: port !== null,
        lastDisconnectError,
        extensionId: chrome.runtime.id,
        browser: detectBrowserName(),
        sessions: sessions.listSessions(),
        attachedTabs: cdp.getAttachedTabIds().length,
        settings,
      });
      return;
    }

    if (m.type === "popup_toggle_pause") {
      const current = await loadSettings();
      const next = await updateSettings({ paused: !current.paused });
      sendResponse({ ok: true, settings: next });
      return;
    }

    if (m.type === "popup_update_settings") {
      const next = await updateSettings(m.patch as Record<string, unknown>);
      sendResponse({ ok: true, settings: next });
      return;
    }

    if (m.type === "popup_detach_all") {
      await cdp.detachAll();
      await sessions.clearAllIndicators();
      sendResponse({ ok: true });
      return;
    }

    if (m.type === "popup_reconnect") {
      if (port) {
        try {
          port.disconnect();
        } catch {
          // Ignore
        }
        port = null;
      }
      reconnectAttempt = 0;
      connectNative();
      sendResponse({ ok: true, connected: port !== null });
      return;
    }

    sendResponse({ ok: false, error: "Unknown message type" });
  })().catch((err) => {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });
  return true;
});

chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM && !port) {
    connectNative();
  }
});

chrome.runtime.onStartup.addListener(() => {
  loadSettings().then(connectNative);
});

chrome.runtime.onInstalled.addListener(() => {
  loadSettings().then(connectNative);
});

loadSettings().then(connectNative);
