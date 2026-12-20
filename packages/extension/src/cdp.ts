import {
  buildAccessibilityTree,
  computeScaledDimensions,
  findElementsInAxTree,
  imagePointToCss,
  imageRegionToCssRect,
  type CDPAXNode,
  type ConsoleEntry,
  type DialogInfo,
  type ElementRefEntry,
  type FindMatch,
  type ImageContentResult,
  type NetworkEntry,
  type ScreenshotScale,
} from "@browser-bridge/shared";
import { parseKeyChord } from "./keys.js";
import { getCachedSettings } from "./settings.js";

const CDP_PROTOCOL_VERSION = "1.3";
const MAX_CONSOLE_ENTRIES = 500;
const MAX_NETWORK_ENTRIES = 500;
const MAX_DIALOG_ENTRIES = 50;

interface TabCdpState {
  attached: boolean;
  attaching?: Promise<void>;
  mainFrameId?: string;
  refs: Map<string, ElementRefEntry>;
  nextRefCounter: number;
  lastScreenshot?: ScreenshotScale;
  consoleEntries: ConsoleEntry[];
  consoleSeq: number;
  networkEntries: NetworkEntry[];
  networkById: Map<string, NetworkEntry>;
  dialogs: DialogInfo[];
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function formatRemoteObject(arg: Record<string, unknown>): string {
  if (arg.type === "string" && typeof arg.value === "string") return arg.value;
  if (arg.value !== undefined) {
    return typeof arg.value === "object" ? JSON.stringify(arg.value) : String(arg.value);
  }
  if (typeof arg.description === "string") return arg.description;
  if (typeof arg.unserializableValue === "string") return arg.unserializableValue;
  return `[${String(arg.type ?? "unknown")}]`;
}

export class CdpManager {
  private readonly states = new Map<number, TabCdpState>();

  constructor() {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (source.tabId !== undefined) {
        this.handleEvent(source.tabId, method, (params ?? {}) as Record<string, unknown>);
      }
    });

    chrome.debugger.onDetach.addListener((source) => {
      if (source.tabId !== undefined) {
        const st = this.states.get(source.tabId);
        if (st) {
          st.attached = false;
          st.attaching = undefined;
        }
      }
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
      this.states.delete(tabId);
    });
  }

  private getOrCreateState(tabId: number): TabCdpState {
    let st = this.states.get(tabId);
    if (!st) {
      st = {
        attached: false,
        refs: new Map(),
        nextRefCounter: 1,
        consoleEntries: [],
        consoleSeq: 1,
        networkEntries: [],
        networkById: new Map(),
        dialogs: [],
      };
      this.states.set(tabId, st);
    }
    return st;
  }

  isAttached(tabId: number): boolean {
    return this.states.get(tabId)?.attached === true;
  }

  getAttachedTabIds(): number[] {
    const ids: number[] = [];
    for (const [tabId, st] of this.states.entries()) {
      if (st.attached) ids.push(tabId);
    }
    return ids;
  }

  async attach(tabId: number): Promise<void> {
    const st = this.getOrCreateState(tabId);
    if (st.attached) return;
    if (st.attaching) return st.attaching;

    st.attaching = (async () => {
      try {
        await chrome.debugger.attach({ tabId }, CDP_PROTOCOL_VERSION);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Already attached by this extension
        if (!msg.includes("Another debugger is already attached") && !msg.includes("Already attached")) {
          st.attaching = undefined;
          throw err;
        }
        if (msg.includes("Another debugger is already attached")) {
          st.attaching = undefined;
          throw new Error(
            "Another debugger (such as Chrome DevTools) is attached to this tab. Close DevTools on this tab or open a new tab."
          );
        }
      }

      st.attached = true;
      // Prevent Chrome from discarding agent tabs in the background
      chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});

      await Promise.all([
        this.send(tabId, "Page.enable"),
        this.send(tabId, "DOM.enable"),
        this.send(tabId, "Runtime.enable"),
        this.send(tabId, "Log.enable"),
        this.send(tabId, "Network.enable", { maxPostDataSize: 65536 }),
        this.send(tabId, "Accessibility.enable"),
      ]);

      try {
        const frameTree = (await this.send(tabId, "Page.getFrameTree")) as {
          frameTree?: { frame?: { id?: string } };
        };
        st.mainFrameId = frameTree?.frameTree?.frame?.id;
      } catch {
        // Ignore if unavailable
      }
    })();

    try {
      await st.attaching;
    } finally {
      st.attaching = undefined;
    }
  }

  async detach(tabId: number): Promise<void> {
    const st = this.states.get(tabId);
    if (!st || !st.attached) return;
    st.attached = false;
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // Tab may already be closed or detached
    }
  }

  async detachAll(): Promise<void> {
    const ids = this.getAttachedTabIds();
    await Promise.all(ids.map((id) => this.detach(id)));
  }

  async send<T = Record<string, unknown>>(
    tabId: number,
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    await this.attach(tabId);
    try {
      return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("Debugger is not attached")) {
        const st = this.states.get(tabId);
        if (st) st.attached = false;
        await this.attach(tabId);
        return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
      }
      throw err;
    }
  }

  private handleEvent(tabId: number, method: string, params: Record<string, unknown>): void {
    const st = this.getOrCreateState(tabId);

    if (method === "Page.frameNavigated") {
      const frame = params.frame as { id?: string; parentId?: string } | undefined;
      if (frame && !frame.parentId) {
        st.mainFrameId = frame.id;
        st.refs.clear();
        st.nextRefCounter = 1;
        st.lastScreenshot = undefined;
      }
      return;
    }

    if (method === "Runtime.consoleAPICalled") {
      const args = Array.isArray(params.args)
        ? (params.args as Record<string, unknown>[]).map(formatRemoteObject).join(" ")
        : "";
      const stackTrace = params.stackTrace as
        | { callFrames?: Array<{ url?: string; lineNumber?: number }> }
        | undefined;
      const topFrame = stackTrace?.callFrames?.[0];
      this.pushConsole(st, {
        id: st.consoleSeq++,
        ts: Date.now(),
        level: String(params.type ?? "log"),
        text: args,
        url: topFrame?.url,
        line: topFrame?.lineNumber !== undefined ? topFrame.lineNumber + 1 : undefined,
      });
      return;
    }

    if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails as
        | {
            text?: string;
            url?: string;
            lineNumber?: number;
            exception?: Record<string, unknown>;
          }
        | undefined;
      const msg =
        (details?.exception ? formatRemoteObject(details.exception) : undefined) ||
        details?.text ||
        "Uncaught exception";
      this.pushConsole(st, {
        id: st.consoleSeq++,
        ts: Date.now(),
        level: "error",
        text: msg,
        url: details?.url,
        line: details?.lineNumber !== undefined ? details.lineNumber + 1 : undefined,
      });
      return;
    }

    if (method === "Log.entryAdded") {
      const entry = params.entry as
        | { level?: string; text?: string; url?: string; lineNumber?: number }
        | undefined;
      if (entry) {
        this.pushConsole(st, {
          id: st.consoleSeq++,
          ts: Date.now(),
          level: entry.level ?? "info",
          text: entry.text ?? "",
          url: entry.url,
          line: entry.lineNumber !== undefined ? entry.lineNumber + 1 : undefined,
        });
      }
      return;
    }

    if (method === "Network.requestWillBeSent") {
      const requestId = String(params.requestId ?? "");
      const req = params.request as { url?: string; method?: string } | undefined;
      if (!requestId || !req?.url) return;
      const entry: NetworkEntry = {
        requestId,
        ts: Date.now(),
        method: req.method ?? "GET",
        url: req.url,
        resourceType: typeof params.type === "string" ? params.type : undefined,
      };
      st.networkById.set(requestId, entry);
      st.networkEntries.push(entry);
      if (st.networkEntries.length > MAX_NETWORK_ENTRIES) {
        const dropped = st.networkEntries.shift();
        if (dropped) st.networkById.delete(dropped.requestId);
      }
      return;
    }

    if (method === "Network.responseReceived") {
      const requestId = String(params.requestId ?? "");
      const resp = params.response as
        | { status?: number; statusText?: string; mimeType?: string }
        | undefined;
      const entry = st.networkById.get(requestId);
      if (entry && resp) {
        entry.status = resp.status;
        entry.statusText = resp.statusText;
        entry.mimeType = resp.mimeType;
        entry.durationMs = Date.now() - entry.ts;
      }
      return;
    }

    if (method === "Network.loadingFinished") {
      const requestId = String(params.requestId ?? "");
      const entry = st.networkById.get(requestId);
      if (entry) {
        entry.durationMs = Date.now() - entry.ts;
      }
      return;
    }

    if (method === "Network.loadingFailed") {
      const requestId = String(params.requestId ?? "");
      const entry = st.networkById.get(requestId);
      if (entry) {
        entry.failed = true;
        entry.errorText = typeof params.errorText === "string" ? params.errorText : "Failed";
        entry.durationMs = Date.now() - entry.ts;
      }
      return;
    }

    if (method === "Page.javascriptDialogOpening") {
      const dialog: DialogInfo = {
        type: (params.type as DialogInfo["type"]) ?? "alert",
        message: String(params.message ?? ""),
        defaultPrompt:
          typeof params.defaultPrompt === "string" ? params.defaultPrompt : undefined,
        url: typeof params.url === "string" ? params.url : undefined,
        ts: Date.now(),
        handled: false,
      };
      st.dialogs.push(dialog);
      if (st.dialogs.length > MAX_DIALOG_ENTRIES) {
        st.dialogs.shift();
      }
      // Prevent JS alert/confirm/prompt from deadlocking subsequent CDP commands
      if (getCachedSettings().autoDismissDialogs) {
        const accept = dialog.type === "alert";
        dialog.handled = true;
        dialog.action = accept ? "accept" : "dismiss";
        chrome.debugger
          .sendCommand({ tabId }, "Page.handleJavaScriptDialog", { accept })
          .catch(() => {});
      }
    }
  }

  private pushConsole(st: TabCdpState, entry: ConsoleEntry): void {
    st.consoleEntries.push(entry);
    if (st.consoleEntries.length > MAX_CONSOLE_ENTRIES) {
      st.consoleEntries.shift();
    }
  }

  private async collectAllAxNodes(tabId: number): Promise<CDPAXNode[]> {
    const st = this.getOrCreateState(tabId);
    const mainRes = await this.send<{ nodes?: CDPAXNode[] }>(
      tabId,
      "Accessibility.getFullAXTree"
    );
    const nodes: CDPAXNode[] = (mainRes.nodes ?? []).map((n) => ({
      ...n,
      frameId: n.frameId ?? st.mainFrameId,
    }));

    // Also inspect child same-process frames if present and attach their roots under matching Iframe nodes
    try {
      interface FrameTreeNode {
        frame: { id: string; parentId?: string };
        childFrames?: FrameTreeNode[];
      }
      const treeRes = await this.send<{ frameTree?: FrameTreeNode }>(tabId, "Page.getFrameTree");
      const childFrameIds: string[] = [];
      const walkFrames = (ft?: FrameTreeNode): void => {
        if (!ft) return;
        if (ft.frame.parentId) childFrameIds.push(ft.frame.id);
        for (const c of ft.childFrames ?? []) walkFrames(c);
      };
      walkFrames(treeRes.frameTree);

      if (childFrameIds.length > 0) {
        const rootNode = nodes.find((n) => n.role?.value === "RootWebArea") ?? nodes[0];
        for (const fid of childFrameIds.slice(0, 8)) {
          try {
            const sub = await this.send<{ nodes?: CDPAXNode[] }>(
              tabId,
              "Accessibility.getFullAXTree",
              { frameId: fid }
            );
            const subNodes = (sub.nodes ?? []).map((n) => ({
              ...n,
              nodeId: `${fid}:${n.nodeId}`,
              parentId: n.parentId ? `${fid}:${n.parentId}` : undefined,
              childIds: n.childIds?.map((cid) => `${fid}:${cid}`),
              frameId: fid,
            }));
            if (subNodes.length > 0 && rootNode) {
              const subRoot = subNodes[0];
              subRoot.parentId = rootNode.nodeId;
              rootNode.childIds = [...(rootNode.childIds ?? []), subRoot.nodeId];
              nodes.push(...subNodes);
            }
          } catch {
            // Cross-origin OOPIF frames may reject getFullAXTree on parent target; skip safely
          }
        }
      }
    } catch {
      // Ignore frame enumeration errors
    }

    return nodes;
  }

  async readPage(
    tabId: number,
    options: {
      filter?: "interactive" | "all";
      depth?: number;
      refId?: string;
      maxChars?: number;
    } = {}
  ): Promise<{
    url: string;
    title: string;
    tree: string;
    truncated: boolean;
    nodesRendered: number;
    recentDialogs?: DialogInfo[];
  }> {
    const st = this.getOrCreateState(tabId);
    const nodes = await this.collectAllAxNodes(tabId);
    const built = buildAccessibilityTree(nodes, {
      filter: options.filter ?? "all",
      maxDepth: options.depth ?? 15,
      maxChars: options.maxChars ?? 40_000,
      rootRef: options.refId,
      existingRefs: st.refs,
      refStartCounter: st.nextRefCounter,
    });
    st.refs = built.refs;
    st.nextRefCounter = built.nextRefCounter;

    const tab = await chrome.tabs.get(tabId);
    const recentDialogs = st.dialogs.slice(-3);
    return {
      url: tab.url ?? "",
      title: tab.title ?? "",
      tree: built.text,
      truncated: built.truncated,
      nodesRendered: built.totalNodesRendered,
      ...(recentDialogs.length > 0 ? { recentDialogs } : {}),
    };
  }

  async findElements(
    tabId: number,
    query: string,
    maxResults = 20
  ): Promise<{ query: string; matches: FindMatch[] }> {
    const st = this.getOrCreateState(tabId);
    const nodes = await this.collectAllAxNodes(tabId);
    const res = findElementsInAxTree(nodes, query, {
      existingRefs: st.refs,
      refStartCounter: st.nextRefCounter,
      maxResults,
    });
    st.refs = res.refs;
    st.nextRefCounter = res.nextRefCounter;
    return { query, matches: res.matches };
  }

  async getPageText(tabId: number, maxChars = 40_000): Promise<{
    url: string;
    title: string;
    text: string;
    truncated: boolean;
  }> {
    const expr = `(() => {
      const root = document.querySelector("article") || document.querySelector("main") || document.body;
      if (!root) return "";
      const clone = root.cloneNode(true);
      clone.querySelectorAll("script, style, noscript, svg, template, [aria-hidden='true']").forEach(el => el.remove());
      const raw = (clone.innerText || clone.textContent || "").replace(/\\r/g, "");
      return raw.replace(/[ \\t]+\\n/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
    })()`;
    const evalRes = await this.send<{
      result?: { value?: string };
      exceptionDetails?: { text?: string };
    }>(tabId, "Runtime.evaluate", {
      expression: expr,
      returnByValue: true,
    });
    const full = String(evalRes.result?.value ?? "");
    const truncated = full.length > maxChars;
    const text = truncated ? `${full.slice(0, maxChars)}\n... [truncated at ${maxChars} chars]` : full;
    const tab = await chrome.tabs.get(tabId);
    return {
      url: tab.url ?? "",
      title: tab.title ?? "",
      text,
      truncated,
    };
  }

  async captureScreenshot(
    tabId: number,
    options: {
      region?: [number, number, number, number];
      fullPage?: boolean;
      format?: "jpeg" | "png";
      quality?: number;
      maxDimension?: number;
    } = {}
  ): Promise<ImageContentResult> {
    const st = this.getOrCreateState(tabId);
    const metrics = await this.send<{
      cssVisualViewport?: { clientWidth: number; clientHeight: number; pageX: number; pageY: number };
      cssLayoutViewport?: { clientWidth: number; clientHeight: number };
      cssContentSize?: { width: number; height: number };
    }>(tabId, "Page.getLayoutMetrics");

    const dprEval = await this.send<{ result?: { value?: number } }>(
      tabId,
      "Runtime.evaluate",
      { expression: "window.devicePixelRatio || 1", returnByValue: true }
    );
    const dpr = Number(dprEval.result?.value) || 1;

    const viewportWidth = Math.max(
      1,
      Math.round(
        metrics.cssVisualViewport?.clientWidth ??
          metrics.cssLayoutViewport?.clientWidth ??
          1280
      )
    );
    const viewportHeight = Math.max(
      1,
      Math.round(
        metrics.cssVisualViewport?.clientHeight ??
          metrics.cssLayoutViewport?.clientHeight ??
          800
      )
    );

    const fmt = options.format ?? (options.region ? "png" : "jpeg");
    const quality = options.quality ?? 82;

    if (options.region) {
      const baseScale: ScreenshotScale = st.lastScreenshot ?? {
        viewportWidth,
        viewportHeight,
        imageWidth: viewportWidth,
        imageHeight: viewportHeight,
        scaleX: 1,
        scaleY: 1,
        dpr,
        originX: 0,
        originY: 0,
      };
      const rect = imageRegionToCssRect(options.region, baseScale);
      const scrollX = metrics.cssVisualViewport?.pageX ?? 0;
      const scrollY = metrics.cssVisualViewport?.pageY ?? 0;
      const zoomScale = Math.min(dpr, 2);

      const shot = await this.send<{ data: string }>(tabId, "Page.captureScreenshot", {
        format: fmt,
        ...(fmt === "jpeg" ? { quality } : {}),
        clip: {
          x: scrollX + rect.x,
          y: scrollY + rect.y,
          width: rect.width,
          height: rect.height,
          scale: zoomScale,
        },
      });

      const imageWidth = Math.max(1, Math.round(rect.width * zoomScale));
      const imageHeight = Math.max(1, Math.round(rect.height * zoomScale));
      const nextScale: ScreenshotScale = {
        viewportWidth,
        viewportHeight,
        imageWidth,
        imageHeight,
        scaleX: rect.width / imageWidth,
        scaleY: rect.height / imageHeight,
        dpr,
        originX: rect.x,
        originY: rect.y,
      };
      st.lastScreenshot = nextScale;

      return {
        mimeType: fmt === "png" ? "image/png" : "image/jpeg",
        base64: shot.data,
        imageWidth,
        imageHeight,
        viewportWidth,
        viewportHeight,
        scaleX: nextScale.scaleX,
        scaleY: nextScale.scaleY,
        note: `Zoomed region (${rect.x},${rect.y}) ${rect.width}x${rect.height} CSS px. Coordinates passed to subsequent click/hover calls map automatically to this zoomed image until the next full screenshot.`,
      };
    }

    const captureParams: Record<string, unknown> = {
      format: "png",
    };
    if (options.fullPage) {
      captureParams.captureBeyondViewport = true;
    }

    const shot = await this.send<{ data: string }>(
      tabId,
      "Page.captureScreenshot",
      captureParams
    );

    const maxDim = options.maxDimension ?? 1366;
    const rawBytes = base64ToUint8Array(shot.data);
    const rawBlob = new Blob([rawBytes.buffer as ArrayBuffer], { type: "image/png" });
    const bitmap = await createImageBitmap(rawBlob);

    const target = options.fullPage
      ? computeScaledDimensions(
          metrics.cssContentSize?.width ?? viewportWidth,
          metrics.cssContentSize?.height ?? viewportHeight,
          maxDim
        )
      : computeScaledDimensions(viewportWidth, viewportHeight, maxDim);

    const canvas = new OffscreenCanvas(target.imageWidth, target.imageHeight);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      throw new Error("Failed to acquire 2D OffscreenCanvas context");
    }
    ctx.drawImage(bitmap, 0, 0, target.imageWidth, target.imageHeight);
    bitmap.close();

    const outMime = fmt === "png" ? "image/png" : "image/jpeg";
    const outBlob = await canvas.convertToBlob({
      type: outMime,
      quality: fmt === "jpeg" ? quality / 100 : undefined,
    });
    const outBytes = new Uint8Array(await outBlob.arrayBuffer());
    const outBase64 = uint8ArrayToBase64(outBytes);

    const nextScale: ScreenshotScale = {
      viewportWidth,
      viewportHeight,
      imageWidth: target.imageWidth,
      imageHeight: target.imageHeight,
      scaleX: target.scaleX,
      scaleY: target.scaleY,
      dpr,
      originX: 0,
      originY: 0,
    };
    if (!options.fullPage) {
      st.lastScreenshot = nextScale;
    }

    return {
      mimeType: outMime,
      base64: outBase64,
      imageWidth: target.imageWidth,
      imageHeight: target.imageHeight,
      viewportWidth,
      viewportHeight,
      scaleX: nextScale.scaleX,
      scaleY: nextScale.scaleY,
    };
  }

  private async resolveRefCenter(tabId: number, ref: string): Promise<{ x: number; y: number }> {
    const st = this.getOrCreateState(tabId);
    const entry = st.refs.get(ref);
    if (!entry) {
      throw new Error(
        `Unknown element ref "${ref}". Call read_page or find first to get current refs for this page.`
      );
    }

    try {
      await this.send(tabId, "DOM.scrollIntoViewIfNeeded", {
        backendNodeId: entry.backendDOMNodeId,
      });
    } catch {
      // Fallback below
    }

    try {
      const quadsRes = await this.send<{ quads?: number[][] }>(tabId, "DOM.getContentQuads", {
        backendNodeId: entry.backendDOMNodeId,
      });
      const quad = quadsRes.quads?.find((q) => q.length === 8);
      if (quad) {
        const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
        const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
        if (Number.isFinite(x) && Number.isFinite(y)) {
          return { x, y };
        }
      }
    } catch {
      // Try getBoxModel fallback
    }

    try {
      const boxRes = await this.send<{ model?: { content?: number[] } }>(
        tabId,
        "DOM.getBoxModel",
        { backendNodeId: entry.backendDOMNodeId }
      );
      const c = boxRes.model?.content;
      if (c && c.length === 8) {
        return {
          x: (c[0] + c[2] + c[4] + c[6]) / 4,
          y: (c[1] + c[3] + c[5] + c[7]) / 4,
        };
      }
    } catch {
      // Try Runtime.callFunctionOn fallback
    }

    const resolved = await this.send<{ object?: { objectId?: string } }>(
      tabId,
      "DOM.resolveNode",
      { backendNodeId: entry.backendDOMNodeId }
    );
    const objectId = resolved.object?.objectId;
    if (!objectId) {
      throw new Error(`Element "${ref}" is no longer attached to the DOM. Call read_page again.`);
    }

    const rectRes = await this.send<{
      result?: { value?: { x: number; y: number; width: number; height: number } };
    }>(tabId, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: `function() {
        this.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        const r = this.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
      }`,
      returnByValue: true,
    });
    const pt = rectRes.result?.value;
    if (!pt || (pt.width === 0 && pt.height === 0)) {
      throw new Error(`Element "${ref}" has zero visible bounding box.`);
    }
    return { x: pt.x, y: pt.y };
  }

  private async resolveTargetPoint(
    tabId: number,
    ref?: string,
    coordinate?: [number, number]
  ): Promise<{ x: number; y: number }> {
    if (ref) {
      return this.resolveRefCenter(tabId, ref);
    }
    if (coordinate) {
      const st = this.getOrCreateState(tabId);
      return imagePointToCss(coordinate, st.lastScreenshot);
    }
    throw new Error("Either ref or coordinate [x, y] must be provided.");
  }

  async performComputerAction(
    tabId: number,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const action = String(params.action ?? "");
    const ref = typeof params.ref === "string" ? params.ref : undefined;
    const coordinate =
      Array.isArray(params.coordinate) && params.coordinate.length === 2
        ? ([Number(params.coordinate[0]), Number(params.coordinate[1])] as [number, number])
        : undefined;
    const modifiers = Array.isArray(params.modifiers)
      ? params.modifiers.map(String)
      : [];
    const modMask = modifiers.reduce((acc, m) => {
      const low = m.toLowerCase();
      if (low === "alt" || low === "option") return acc | 1;
      if (low === "ctrl" || low === "control") return acc | 2;
      if (low === "meta" || low === "cmd" || low === "command") return acc | 4;
      if (low === "shift") return acc | 8;
      return acc;
    }, 0);

    switch (action) {
      case "screenshot": {
        return this.captureScreenshot(tabId, {
          fullPage: Boolean(params.fullPage),
          format: params.format === "png" ? "png" : "jpeg",
          quality: typeof params.quality === "number" ? params.quality : 82,
        });
      }
      case "zoom": {
        if (!Array.isArray(params.region) || params.region.length !== 4) {
          throw new Error("zoom requires region: [x0, y0, x1, y1]");
        }
        const region = params.region.map(Number) as [number, number, number, number];
        return this.captureScreenshot(tabId, { region, format: "png" });
      }
      case "click":
      case "left_click":
      case "double_click":
      case "triple_click":
      case "right_click":
      case "middle_click": {
        const pt = await this.resolveTargetPoint(tabId, ref, coordinate);
        const button =
          action === "right_click"
            ? "right"
            : action === "middle_click"
              ? "middle"
              : "left";
        const clicks =
          action === "triple_click" ? 3 : action === "double_click" ? 2 : 1;

        await this.send(tabId, "Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: pt.x,
          y: pt.y,
          modifiers: modMask,
        });
        for (let i = 1; i <= clicks; i++) {
          await this.send(tabId, "Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: pt.x,
            y: pt.y,
            button,
            clickCount: i,
            modifiers: modMask,
          });
          await this.send(tabId, "Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: pt.x,
            y: pt.y,
            button,
            clickCount: i,
            modifiers: modMask,
          });
        }
        return { ok: true, action, x: Math.round(pt.x), y: Math.round(pt.y), ref };
      }
      case "hover": {
        const pt = await this.resolveTargetPoint(tabId, ref, coordinate);
        await this.send(tabId, "Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: pt.x,
          y: pt.y,
          modifiers: modMask,
        });
        return { ok: true, action, x: Math.round(pt.x), y: Math.round(pt.y), ref };
      }
      case "mouse_down": {
        const pt = await this.resolveTargetPoint(tabId, ref, coordinate);
        await this.send(tabId, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: pt.x,
          y: pt.y,
          button: "left",
          clickCount: 1,
          modifiers: modMask,
        });
        return { ok: true, action, x: Math.round(pt.x), y: Math.round(pt.y) };
      }
      case "mouse_up": {
        const pt = await this.resolveTargetPoint(tabId, ref, coordinate);
        await this.send(tabId, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: pt.x,
          y: pt.y,
          button: "left",
          clickCount: 1,
          modifiers: modMask,
        });
        return { ok: true, action, x: Math.round(pt.x), y: Math.round(pt.y) };
      }
      case "drag": {
        const startCoord =
          Array.isArray(params.startCoordinate) && params.startCoordinate.length === 2
            ? ([Number(params.startCoordinate[0]), Number(params.startCoordinate[1])] as [
                number,
                number,
              ])
            : undefined;
        const startPt = await this.resolveTargetPoint(
          tabId,
          typeof params.startRef === "string" ? params.startRef : undefined,
          startCoord
        );
        const endPt = await this.resolveTargetPoint(tabId, ref, coordinate);
        const steps = 10;
        await this.send(tabId, "Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: startPt.x,
          y: startPt.y,
        });
        await this.send(tabId, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: startPt.x,
          y: startPt.y,
          button: "left",
          clickCount: 1,
        });
        for (let i = 1; i <= steps; i++) {
          const x = startPt.x + ((endPt.x - startPt.x) * i) / steps;
          const y = startPt.y + ((endPt.y - startPt.y) * i) / steps;
          await this.send(tabId, "Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x,
            y,
            buttons: 1,
          });
        }
        await this.send(tabId, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: endPt.x,
          y: endPt.y,
          button: "left",
          clickCount: 1,
        });
        return {
          ok: true,
          action,
          from: { x: Math.round(startPt.x), y: Math.round(startPt.y) },
          to: { x: Math.round(endPt.x), y: Math.round(endPt.y) },
        };
      }
      case "type": {
        const text = String(params.text ?? "");
        if (!text) throw new Error("type requires non-empty text");
        if (ref || coordinate) {
          const pt = await this.resolveTargetPoint(tabId, ref, coordinate);
          await this.send(tabId, "Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: pt.x,
            y: pt.y,
            button: "left",
            clickCount: 1,
          });
          await this.send(tabId, "Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: pt.x,
            y: pt.y,
            button: "left",
            clickCount: 1,
          });
        }
        await this.send(tabId, "Input.insertText", { text });
        return { ok: true, action, length: text.length };
      }
      case "key": {
        const raw = String(params.text ?? params.key ?? "").trim();
        if (!raw) throw new Error("key requires text (e.g. 'Enter', 'Meta+a', 'ArrowDown')");
        const repeat = Math.min(50, Math.max(1, Number(params.repeat ?? 1)));
        const chords = raw.split(/\s+/).filter(Boolean);
        for (let r = 0; r < repeat; r++) {
          for (const chord of chords) {
            const parsed = parseKeyChord(chord);
            await this.send(tabId, "Input.dispatchKeyEvent", {
              type: parsed.key.text ? "keyDown" : "rawKeyDown",
              key: parsed.key.key,
              code: parsed.key.code,
              windowsVirtualKeyCode: parsed.key.windowsVirtualKeyCode,
              nativeVirtualKeyCode: parsed.key.windowsVirtualKeyCode,
              modifiers: parsed.modifiers,
              text: parsed.key.text,
              unmodifiedText: parsed.key.text,
            });
            await this.send(tabId, "Input.dispatchKeyEvent", {
              type: "keyUp",
              key: parsed.key.key,
              code: parsed.key.code,
              windowsVirtualKeyCode: parsed.key.windowsVirtualKeyCode,
              nativeVirtualKeyCode: parsed.key.windowsVirtualKeyCode,
              modifiers: parsed.modifiers,
            });
          }
        }
        return { ok: true, action, keys: raw, repeat };
      }
      case "scroll": {
        const direction = String(params.scrollDirection ?? "down").toLowerCase();
        const amount = Math.min(20, Math.max(1, Number(params.scrollAmount ?? 3)));
        const pxPerTick = 140;
        let deltaX = 0;
        let deltaY = 0;
        if (direction === "down") deltaY = amount * pxPerTick;
        else if (direction === "up") deltaY = -amount * pxPerTick;
        else if (direction === "right") deltaX = amount * pxPerTick;
        else if (direction === "left") deltaX = -amount * pxPerTick;
        else throw new Error(`Invalid scrollDirection: ${direction}`);

        const st = this.getOrCreateState(tabId);
        let pt: { x: number; y: number };
        if (ref || coordinate) {
          pt = await this.resolveTargetPoint(tabId, ref, coordinate);
        } else {
          pt = {
            x: (st.lastScreenshot?.viewportWidth ?? 1280) / 2,
            y: (st.lastScreenshot?.viewportHeight ?? 800) / 2,
          };
        }

        await this.send(tabId, "Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: pt.x,
          y: pt.y,
          deltaX,
          deltaY,
        });
        return { ok: true, action, direction, deltaX, deltaY };
      }
      case "wait": {
        const seconds = Math.min(30, Math.max(0.1, Number(params.duration ?? 1)));
        await new Promise((resolve) => setTimeout(resolve, Math.round(seconds * 1000)));
        return { ok: true, action, seconds };
      }
      default:
        throw new Error(`Unsupported computer action: "${action}"`);
    }
  }

  async setFormInput(
    tabId: number,
    ref: string,
    value: string | boolean | number
  ): Promise<Record<string, unknown>> {
    const st = this.getOrCreateState(tabId);
    const entry = st.refs.get(ref);
    if (!entry) {
      throw new Error(`Unknown element ref "${ref}". Call read_page or find first.`);
    }

    const resolved = await this.send<{ object?: { objectId?: string } }>(
      tabId,
      "DOM.resolveNode",
      { backendNodeId: entry.backendDOMNodeId }
    );
    const objectId = resolved.object?.objectId;
    if (!objectId) {
      throw new Error(`Element "${ref}" is no longer in the DOM.`);
    }

    const res = await this.send<{
      result?: { value?: Record<string, unknown> };
      exceptionDetails?: { text?: string };
    }>(tabId, "Runtime.callFunctionOn", {
      objectId,
      arguments: [{ value }],
      functionDeclaration: `function(val) {
        const el = this;
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        if (typeof el.focus === "function") el.focus();
        const tag = (el.tagName || "").toLowerCase();
        const type = (el.getAttribute && (el.getAttribute("type") || "").toLowerCase()) || "";

        if (tag === "input" && (type === "checkbox" || type === "radio")) {
          const desired = Boolean(val);
          if (el.checked !== desired) {
            el.click();
          }
          if (el.checked !== desired) {
            el.checked = desired;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
          return { ok: true, tag, type, checked: el.checked };
        }

        if (tag === "select") {
          const strVal = String(val);
          let matched = false;
          for (const opt of Array.from(el.options)) {
            if (opt.value === strVal || (opt.textContent || "").trim() === strVal) {
              el.value = opt.value;
              matched = true;
              break;
            }
          }
          if (!matched) {
            return {
              ok: false,
              error: "No matching option found",
              availableOptions: Array.from(el.options).slice(0, 30).map(o => ({ value: o.value, label: (o.textContent || "").trim() }))
            };
          }
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return { ok: true, tag, value: el.value };
        }

        if (tag === "input" || tag === "textarea") {
          const strVal = String(val);
          const proto = tag === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, "value");
          if (desc && typeof desc.set === "function") {
            desc.set.call(el, strVal);
          } else {
            el.value = strVal;
          }
          el.dispatchEvent(new InputEvent("input", { bubbles: true, data: strVal, inputType: "insertText" }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return { ok: true, tag, value: el.value };
        }

        if (el.isContentEditable) {
          const strVal = String(val);
          el.textContent = strVal;
          el.dispatchEvent(new InputEvent("input", { bubbles: true, data: strVal, inputType: "insertText" }));
          return { ok: true, contentEditable: true, text: el.textContent };
        }

        return { ok: false, error: "Element is not a supported form input (tag=" + tag + ")" };
      }`,
      returnByValue: true,
    });

    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text ?? "form_input failed");
    }
    const out = res.result?.value ?? { ok: false, error: "No result" };
    if (out.ok === false) {
      throw new Error(JSON.stringify(out));
    }
    return { ref, ...out };
  }

  async evaluateJavascript(
    tabId: number,
    code: string,
    maxChars = 100_000
  ): Promise<{ value: unknown; truncated?: boolean }> {
    const wrapped = `(async () => {
      ${code}
    })()`;
    // Try as expression first if it has no explicit return/semicolon statements; otherwise run as async function body
    const looksLikeStatements = /\breturn\b|;|\bconst\b|\blet\b|\bvar\b|\bfor\b|\bwhile\b|\bif\b/.test(
      code
    );
    const expression = looksLikeStatements ? wrapped : `Promise.resolve(${code})`;

    const evalRes = await this.send<{
      result?: { type?: string; value?: unknown; description?: string; unserializableValue?: string };
      exceptionDetails?: { text?: string; exception?: Record<string, unknown> };
    }>(tabId, "Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });

    if (evalRes.exceptionDetails) {
      const exMsg = evalRes.exceptionDetails.exception
        ? formatRemoteObject(evalRes.exceptionDetails.exception)
        : evalRes.exceptionDetails.text ?? "JavaScript execution error";
      throw new Error(exMsg);
    }

    const val =
      evalRes.result?.value !== undefined
        ? evalRes.result.value
        : evalRes.result?.unserializableValue ?? evalRes.result?.description ?? null;

    const serialized = typeof val === "string" ? val : JSON.stringify(val);
    if (serialized && serialized.length > maxChars) {
      return {
        value: `${serialized.slice(0, maxChars)}... [truncated at ${maxChars} chars]`,
        truncated: true,
      };
    }
    return { value: val };
  }

  readConsole(
    tabId: number,
    options: { pattern?: string; onlyErrors?: boolean; limit?: number; clear?: boolean } = {}
  ): { entries: ConsoleEntry[]; totalBuffered: number } {
    const st = this.getOrCreateState(tabId);
    const regex = options.pattern ? new RegExp(options.pattern, "i") : null;
    const limit = Math.min(200, Math.max(1, options.limit ?? 100));

    let items = st.consoleEntries;
    if (options.onlyErrors) {
      items = items.filter((e) => e.level === "error" || e.level === "assert");
    }
    if (regex) {
      items = items.filter((e) => regex.test(e.text) || (e.url && regex.test(e.url)));
    }
    const result = items.slice(-limit);
    const totalBuffered = st.consoleEntries.length;
    if (options.clear) {
      st.consoleEntries = [];
    }
    return { entries: result, totalBuffered };
  }

  readNetwork(
    tabId: number,
    options: {
      urlPattern?: string;
      method?: string;
      statusMin?: number;
      onlyFailed?: boolean;
      limit?: number;
      clear?: boolean;
    } = {}
  ): { requests: NetworkEntry[]; totalBuffered: number } {
    const st = this.getOrCreateState(tabId);
    const regex = options.urlPattern ? new RegExp(options.urlPattern, "i") : null;
    const limit = Math.min(200, Math.max(1, options.limit ?? 100));

    let items = st.networkEntries;
    if (regex) {
      items = items.filter((r) => regex.test(r.url));
    }
    if (options.method) {
      const m = options.method.toUpperCase();
      items = items.filter((r) => r.method.toUpperCase() === m);
    }
    if (options.statusMin !== undefined) {
      items = items.filter((r) => (r.status ?? 0) >= options.statusMin!);
    }
    if (options.onlyFailed) {
      items = items.filter((r) => r.failed || (r.status !== undefined && r.status >= 400));
    }

    const result = items.slice(-limit);
    const totalBuffered = st.networkEntries.length;
    if (options.clear) {
      st.networkEntries = [];
      st.networkById.clear();
    }
    return { requests: result, totalBuffered };
  }

  async getNetworkBody(
    tabId: number,
    requestId: string,
    maxChars = 100_000
  ): Promise<{ requestId: string; body: string; base64Encoded: boolean; truncated: boolean }> {
    const res = await this.send<{ body: string; base64Encoded: boolean }>(
      tabId,
      "Network.getResponseBody",
      { requestId }
    );
    const truncated = res.body.length > maxChars;
    return {
      requestId,
      body: truncated ? `${res.body.slice(0, maxChars)}... [truncated]` : res.body,
      base64Encoded: res.base64Encoded,
      truncated,
    };
  }

  async handleDialog(
    tabId: number,
    action: "accept" | "dismiss",
    promptText?: string
  ): Promise<{ ok: boolean; dialogs: DialogInfo[] }> {
    const st = this.getOrCreateState(tabId);
    try {
      await this.send(tabId, "Page.handleJavaScriptDialog", {
        accept: action === "accept",
        ...(promptText !== undefined ? { promptText } : {}),
      });
    } catch {
      // May already have been auto-handled
    }
    const last = st.dialogs[st.dialogs.length - 1];
    if (last && !last.handled) {
      last.handled = true;
      last.action = action;
    }
    return { ok: true, dialogs: st.dialogs.slice(-10) };
  }
}
