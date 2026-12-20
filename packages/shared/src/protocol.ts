export const NATIVE_HOST_NAME = "com.browser_bridge.host";
export const PROTOCOL_VERSION = 1;

export type TabGroupColor =
  | "blue"
  | "purple"
  | "cyan"
  | "green"
  | "orange"
  | "pink"
  | "yellow"
  | "red"
  | "grey";

export const SESSION_GROUP_COLORS: readonly TabGroupColor[] = [
  "blue",
  "purple",
  "cyan",
  "green",
  "orange",
  "pink",
  "yellow",
  "red",
];

export interface SessionInfo {
  sessionId: string;
  agentName: string;
  groupId: number | null;
  color: TabGroupColor;
  tabIds: number[];
  activeTabId: number | null;
}

export interface TabSummary {
  tabId: number;
  title: string;
  url: string;
  active: boolean;
  status?: string;
  windowId: number;
  groupId: number;
  attached: boolean;
}

export type BridgeMethod =
  | "session.register"
  | "session.close"
  | "ping"
  | "tabs.context"
  | "tabs.create"
  | "tabs.close"
  | "tabs.adopt"
  | "page.navigate"
  | "page.read"
  | "page.text"
  | "page.find"
  | "page.computer"
  | "page.form_input"
  | "page.javascript"
  | "page.console"
  | "page.network"
  | "page.network_body"
  | "page.resize"
  | "page.dialog";

export interface BridgeRequest {
  type: "request";
  id: string;
  sessionId: string;
  agentName?: string;
  method: BridgeMethod;
  params: Record<string, unknown>;
}

export interface BridgeErrorPayload {
  code: string;
  message: string;
  details?: unknown;
}

export interface BridgeResponse {
  type: "response";
  id: string;
  ok: boolean;
  result?: unknown;
  error?: BridgeErrorPayload;
}

export interface BridgeHello {
  type: "hello";
  protocolVersion: number;
  browser?: string;
  extensionVersion?: string;
  extensionId?: string;
}

export interface BridgeSessionDisconnected {
  type: "session_disconnected";
  sessionId: string;
}

export type NativeMessage =
  | BridgeRequest
  | BridgeResponse
  | BridgeHello
  | BridgeSessionDisconnected;

export interface SocketRegistration {
  id: string;
  pid: number;
  socketPath: string;
  browser: string;
  extensionId?: string;
  startedAt: number;
}

export interface ImageContentResult {
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  base64: string;
  imageWidth: number;
  imageHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  scaleX: number;
  scaleY: number;
  note?: string;
}

export interface ConsoleEntry {
  id: number;
  ts: number;
  level: string;
  text: string;
  url?: string;
  line?: number;
}

export interface NetworkEntry {
  requestId: string;
  ts: number;
  method: string;
  url: string;
  resourceType?: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  durationMs?: number;
  failed?: boolean;
  errorText?: string;
}

export interface DialogInfo {
  type: "alert" | "confirm" | "prompt" | "beforeunload";
  message: string;
  defaultPrompt?: string;
  url?: string;
  ts: number;
  handled: boolean;
  action?: "accept" | "dismiss";
}
