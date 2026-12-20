const HOST_ID = "__browser_bridge_indicator_host__";

const COLOR_HEX: Record<string, string> = {
  blue: "#3b82f6",
  purple: "#a855f7",
  cyan: "#06b6d4",
  green: "#22c55e",
  orange: "#f97316",
  pink: "#ec4899",
  yellow: "#eab308",
  red: "#ef4444",
  grey: "#64748b",
};

function removeIndicator(): void {
  const existing = document.getElementById(HOST_ID);
  if (existing) existing.remove();
}

function showIndicator(agentName: string, colorName: string): void {
  const hex = COLOR_HEX[colorName] ?? COLOR_HEX.blue;
  let host = document.getElementById(HOST_ID);
  if (!host) {
    host = document.createElement("div");
    host.id = HOST_ID;
    host.setAttribute("aria-hidden", "true");
    host.setAttribute("role", "presentation");
    host.style.cssText =
      "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    document.documentElement.appendChild(host);
  }
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      .frame {
        position: fixed;
        inset: 0;
        pointer-events: none;
        box-shadow: inset 0 0 0 3px ${hex}, inset 0 0 18px ${hex}44;
      }
      .pill {
        position: fixed;
        right: 12px;
        bottom: 12px;
        pointer-events: auto;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 5px 10px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.88);
        color: #f8fafc;
        font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        border: 1px solid ${hex};
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.28);
        backdrop-filter: blur(6px);
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: ${hex};
      }
      button {
        all: unset;
        cursor: pointer;
        padding: 2px 6px;
        border-radius: 4px;
        background: rgba(255, 255, 255, 0.14);
        font-size: 11px;
      }
      button:hover {
        background: rgba(255, 255, 255, 0.25);
      }
    </style>
    <div class="frame"></div>
    <div class="pill">
      <span class="dot"></span>
      <span class="label"></span>
      <button type="button" id="pause-btn">Pause</button>
    </div>
  `;
  const label = shadow.querySelector(".label");
  if (label) label.textContent = `${agentName} active`;
  const btn = shadow.querySelector("#pause-btn");
  if (btn) {
    btn.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "popup_toggle_pause" }).catch(() => {});
    });
  }
}

chrome.runtime.onMessage.addListener((msg: unknown) => {
  if (!msg || typeof msg !== "object") return;
  const data = msg as {
    type?: string;
    active?: boolean;
    agentName?: string;
    color?: string;
  };
  if (data.type !== "browser_bridge_indicator") return;
  if (data.active) {
    showIndicator(data.agentName ?? "Agent", data.color ?? "blue");
  } else {
    removeIndicator();
  }
});
