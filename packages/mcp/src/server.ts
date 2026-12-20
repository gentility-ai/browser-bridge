import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ImageContentResult } from "@browser-bridge/shared";
import { BridgeClient, type BridgeClientOptions } from "./client.js";

function jsonText(data: unknown): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [
      {
        type: "text",
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown): {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
} {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: err instanceof Error ? err.message : String(err),
      },
    ],
  };
}

function isImageResult(val: unknown): val is ImageContentResult {
  return (
    Boolean(val) &&
    typeof val === "object" &&
    typeof (val as ImageContentResult).base64 === "string" &&
    typeof (val as ImageContentResult).mimeType === "string"
  );
}

export function createBrowserBridgeMcpServer(options: BridgeClientOptions = {}): {
  server: McpServer;
  client: BridgeClient;
} {
  const client = new BridgeClient(options);

  const server = new McpServer(
    {
      name: "browser-bridge",
      version: "0.1.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // Adopt the connecting MCP client's name automatically for the Chrome Tab Group label
  server.server.oninitialized = () => {
    if (!options.agentName && !process.env.BROWSER_BRIDGE_AGENT_NAME) {
      const clientVersion = server.server.getClientVersion();
      if (clientVersion?.name) {
        client.setAgentName(clientVersion.name);
      }
    }
  };

  server.tool(
    "tabs_context",
    "Get the tabs in this agent session's Chrome tab group. Call this first at the start of a browser task. Set createIfEmpty=true to open an initial tab if your session has none, or includeAllTabs=true to inspect existing user tabs before calling tabs_adopt.",
    {
      createIfEmpty: z
        .boolean()
        .optional()
        .describe("Create a new tab in this session's tab group if none exist yet."),
      includeAllTabs: z
        .boolean()
        .optional()
        .describe("Also list all tabs in the current Chrome window (useful to find a tabId to adopt)."),
    },
    async ({ createIfEmpty, includeAllTabs }) => {
      try {
        const res = await client.call("tabs.context", {
          createIfEmpty: Boolean(createIfEmpty),
          includeAllTabs: Boolean(includeAllTabs),
        });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "tabs_create",
    "Create a new tab inside this agent session's Chrome tab group.",
    {
      url: z
        .string()
        .optional()
        .describe("Optional URL to open immediately (defaults to about:blank)."),
    },
    async ({ url }) => {
      try {
        const res = await client.call("tabs.create", { url });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "tabs_close",
    "Close a tab belonging to this agent session.",
    {
      tabId: z.number().int().describe("Tab ID to close."),
    },
    async ({ tabId }) => {
      try {
        const res = await client.call("tabs.close", { tabId });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "tabs_adopt",
    "Attach an existing Chrome tab (default: the user's currently active tab) into this agent session's tab group so you can inspect and interact with it.",
    {
      tabId: z
        .number()
        .int()
        .optional()
        .describe("Specific tab ID to adopt; omit to adopt the currently active Chrome tab."),
    },
    async ({ tabId }) => {
      try {
        const res = await client.call("tabs.adopt", { tabId });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "navigate",
    "Navigate a session tab to a URL, or go 'back', 'forward', or 'reload'.",
    {
      url: z
        .string()
        .describe("Full URL (e.g. 'https://example.com'), or 'back', 'forward', or 'reload'."),
      tabId: z
        .number()
        .int()
        .optional()
        .describe("Target tab ID (defaults to this session's active tab)."),
    },
    async ({ url, tabId }) => {
      try {
        const res = await client.call("page.navigate", { url, tabId });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "read_page",
    "Get a compact, pruned accessibility tree of the page with stable [ref_N] element IDs for clicking, typing, and form_input. Prefer filter='interactive' on large pages to save tokens.",
    {
      tabId: z.number().int().optional().describe("Target tab ID (defaults to session active tab)."),
      filter: z
        .enum(["interactive", "all"])
        .optional()
        .describe("'interactive' returns buttons/links/inputs with minimal landmark context; 'all' includes headings and text."),
      depth: z
        .number()
        .int()
        .min(1)
        .max(30)
        .optional()
        .describe("Maximum tree depth to render (default 15)."),
      ref_id: z
        .string()
        .optional()
        .describe("Optional ref (e.g. 'ref_12') to inspect only that subtree."),
      max_chars: z
        .number()
        .int()
        .min(1000)
        .max(150000)
        .optional()
        .describe("Maximum characters to return (default 40000)."),
    },
    async ({ tabId, filter, depth, ref_id, max_chars }) => {
      try {
        const res = (await client.call("page.read", {
          tabId,
          filter: filter ?? "all",
          depth,
          refId: ref_id,
          maxChars: max_chars,
        })) as {
          url: string;
          title: string;
          tree: string;
          nodesRendered: number;
          truncated: boolean;
          recentDialogs?: unknown[];
        };
        const header = [
          `URL: ${res.url}`,
          `Title: ${res.title}`,
          `Nodes: ${res.nodesRendered}${res.truncated ? " (truncated)" : ""}`,
          ...(res.recentDialogs?.length
            ? [`Recent dialogs: ${JSON.stringify(res.recentDialogs)}`]
            : []),
          "---",
          res.tree,
        ].join("\n");
        return jsonText(header);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "get_page_text",
    "Extract clean readable text content from the page (prioritizing <article>/<main>, stripping scripts and styles).",
    {
      tabId: z.number().int().optional().describe("Target tab ID (defaults to session active tab)."),
      max_chars: z.number().int().min(500).max(150000).optional().describe("Maximum characters (default 40000)."),
    },
    async ({ tabId, max_chars }) => {
      try {
        const res = (await client.call("page.text", {
          tabId,
          maxChars: max_chars,
        })) as { url: string; title: string; text: string };
        return jsonText(`URL: ${res.url}\nTitle: ${res.title}\n---\n${res.text}`);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "find",
    "Search the page's accessibility tree for elements matching a natural query (e.g. 'search input', 'submit button', 'settings link') and return their [ref_N] handles.",
    {
      query: z.string().describe("What element you are looking for."),
      tabId: z.number().int().optional().describe("Target tab ID (defaults to session active tab)."),
      max_results: z.number().int().min(1).max(40).optional().describe("Max matches to return (default 20)."),
    },
    async ({ query, tabId, max_results }) => {
      try {
        const res = await client.call("page.find", {
          query,
          tabId,
          maxResults: max_results,
        });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "computer",
    "Perform visual inspection (screenshot, zoom) and real trusted mouse/keyboard actions (click, double_click, triple_click, right_click, hover, drag, type, key, scroll, wait). Prefer ref from read_page/find over raw coordinates whenever available.",
    {
      action: z.enum([
        "screenshot",
        "zoom",
        "click",
        "left_click",
        "double_click",
        "triple_click",
        "right_click",
        "middle_click",
        "hover",
        "mouse_down",
        "mouse_up",
        "drag",
        "type",
        "key",
        "scroll",
        "wait",
      ]),
      tabId: z.number().int().optional().describe("Target tab ID (defaults to session active tab)."),
      ref: z
        .string()
        .optional()
        .describe("Element ref (e.g. 'ref_7') from read_page/find for click/hover/drag/type/scroll."),
      coordinate: z
        .tuple([z.number(), z.number()])
        .optional()
        .describe("[x, y] pixel coordinate in the most recent screenshot (automatically scaled to CSS viewport pixels)."),
      startRef: z.string().optional().describe("Start element ref for drag."),
      startCoordinate: z
        .tuple([z.number(), z.number()])
        .optional()
        .describe("[x, y] start coordinate for drag."),
      region: z
        .tuple([z.number(), z.number(), z.number(), z.number()])
        .optional()
        .describe("[x0, y0, x1, y1] bounding box in the last screenshot to capture at native Retina sharpness (zoom action)."),
      text: z
        .string()
        .optional()
        .describe("Text to insert (for type) or space-separated key chords like 'Meta+a Backspace Enter' (for key)."),
      modifiers: z
        .array(z.enum(["Alt", "Control", "Meta", "Shift"]))
        .optional()
        .describe("Modifier keys held during click/hover."),
      repeat: z.number().int().min(1).max(50).optional().describe("Repeat count for key action."),
      scrollDirection: z
        .enum(["up", "down", "left", "right"])
        .optional()
        .describe("Direction for scroll action."),
      scrollAmount: z
        .number()
        .min(1)
        .max(20)
        .optional()
        .describe("Scroll ticks (1-20, default 3)."),
      duration: z
        .number()
        .min(0.1)
        .max(30)
        .optional()
        .describe("Wait duration in seconds (for wait action)."),
      fullPage: z
        .boolean()
        .optional()
        .describe("Capture entire scrollable page (for screenshot action)."),
      format: z.enum(["jpeg", "png"]).optional().describe("Screenshot format."),
    },
    async (args) => {
      try {
        const res = await client.call("page.computer", args);
        if (isImageResult(res)) {
          const meta = `Captured ${res.imageWidth}x${res.imageHeight} image (viewport ${res.viewportWidth}x${res.viewportHeight} CSS px)${
            res.note ? `\n${res.note}` : ""
          }`;
          return {
            content: [
              {
                type: "image",
                data: res.base64,
                mimeType: res.mimeType,
              },
              {
                type: "text",
                text: meta,
              },
            ],
          };
        }
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "form_input",
    "Set the value of a form control (input, textarea, select, checkbox, radio, contenteditable) by ref in a React/Vue-compatible way.",
    {
      ref: z.string().describe("Element ref from read_page or find."),
      value: z
        .union([z.string(), z.boolean(), z.number()])
        .describe("Value to set (boolean for checkbox/radio, option value or visible label for select, string for text inputs)."),
      tabId: z.number().int().optional().describe("Target tab ID (defaults to session active tab)."),
    },
    async ({ ref, value, tabId }) => {
      try {
        const res = await client.call("page.form_input", { ref, value, tabId });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "javascript_exec",
    "Execute JavaScript in the page's main world and return the serialized result (supports async/await).",
    {
      code: z.string().describe("JavaScript expression or statements to execute."),
      tabId: z.number().int().optional().describe("Target tab ID (defaults to session active tab)."),
    },
    async ({ code, tabId }) => {
      try {
        const res = await client.call("page.javascript", { code, tabId });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "read_console",
    "Read buffered browser console logs and uncaught exceptions for a tab, with regex filtering.",
    {
      tabId: z.number().int().optional().describe("Target tab ID (defaults to session active tab)."),
      pattern: z.string().optional().describe("Optional case-insensitive regex to filter messages."),
      only_errors: z.boolean().optional().describe("Only return console errors and uncaught exceptions."),
      limit: z.number().int().min(1).max(200).optional().describe("Max entries to return (default 100)."),
      clear: z.boolean().optional().describe("Clear buffered entries after reading."),
    },
    async ({ tabId, pattern, only_errors, limit, clear }) => {
      try {
        const res = await client.call("page.console", {
          tabId,
          pattern,
          onlyErrors: only_errors,
          limit,
          clear,
        });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "read_network",
    "Read buffered HTTP/fetch/XHR network requests for a tab, or pass request_id to inspect a specific response body.",
    {
      tabId: z.number().int().optional().describe("Target tab ID (defaults to session active tab)."),
      url_pattern: z.string().optional().describe("Optional regex to filter request URLs."),
      method: z.string().optional().describe("Filter by HTTP method (e.g. 'POST', 'GET')."),
      status_min: z.number().int().optional().describe("Only return responses with status >= this value."),
      only_failed: z.boolean().optional().describe("Only return failed requests or 4xx/5xx responses."),
      limit: z.number().int().min(1).max(200).optional().describe("Max requests to return (default 100)."),
      clear: z.boolean().optional().describe("Clear buffered requests after reading."),
      request_id: z
        .string()
        .optional()
        .describe("If provided, fetch the response body for this specific requestId instead of listing requests."),
    },
    async ({
      tabId,
      url_pattern,
      method,
      status_min,
      only_failed,
      limit,
      clear,
      request_id,
    }) => {
      try {
        if (request_id) {
          const body = await client.call("page.network_body", {
            tabId,
            requestId: request_id,
          });
          return jsonText(body);
        }
        const res = await client.call("page.network", {
          tabId,
          urlPattern: url_pattern,
          method,
          statusMin: status_min,
          onlyFailed: only_failed,
          limit,
          clear,
        });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "resize_window",
    "Resize the browser window containing this tab (useful for responsive testing).",
    {
      width: z.number().int().min(200).max(4096).describe("Target window width in pixels."),
      height: z.number().int().min(200).max(4096).describe("Target window height in pixels."),
      tabId: z.number().int().optional().describe("Target tab ID (defaults to session active tab)."),
    },
    async ({ width, height, tabId }) => {
      try {
        const res = await client.call("page.resize", { width, height, tabId });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    "handle_dialog",
    "Accept or dismiss an active JavaScript alert/confirm/prompt dialog (or view recent auto-handled dialogs).",
    {
      action: z.enum(["accept", "dismiss"]).describe("Whether to accept or dismiss the dialog."),
      promptText: z.string().optional().describe("Text to enter when accepting a prompt() dialog."),
      tabId: z.number().int().optional().describe("Target tab ID (defaults to session active tab)."),
    },
    async ({ action, promptText, tabId }) => {
      try {
        const res = await client.call("page.dialog", { action, promptText, tabId });
        return jsonText(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return { server, client };
}
