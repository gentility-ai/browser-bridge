interface PopupStatus {
  connected: boolean;
  lastDisconnectError: string | null;
  extensionId: string;
  browser: string;
  sessions: Array<{
    sessionId: string;
    agentName: string;
    color: string;
    tabIds: number[];
  }>;
  attachedTabs: number;
  settings: {
    paused: boolean;
    allowAdoptExistingTabs: boolean;
    autoDismissDialogs: boolean;
    blockedDomains: string[];
  };
}

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
};

async function refresh(): Promise<void> {
  const status = (await chrome.runtime.sendMessage({
    type: "popup_get_status",
  })) as PopupStatus;

  const badge = el<HTMLSpanElement>("conn-badge");
  badge.textContent = status.connected ? "Connected" : "Disconnected";
  badge.className = `badge ${status.connected ? "ok" : "err"}`;

  const errBox = el<HTMLDivElement>("conn-error");
  if (!status.connected && status.lastDisconnectError) {
    errBox.textContent = status.lastDisconnectError;
    errBox.hidden = false;
  } else {
    errBox.hidden = true;
  }

  el<HTMLSpanElement>("ext-meta").textContent =
    `${status.browser} · ${status.attachedTabs} attached · ID ${status.extensionId.slice(0, 8)}…`;

  const pauseBtn = el<HTMLButtonElement>("pause-btn");
  pauseBtn.textContent = status.settings.paused ? "Resume Agents" : "Pause All Agents";
  pauseBtn.className = status.settings.paused ? "btn primary" : "btn warn";

  const sessionsList = el<HTMLUListElement>("sessions-list");
  sessionsList.innerHTML = "";
  if (status.sessions.length === 0) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "No active agent sessions";
    sessionsList.appendChild(li);
  } else {
    for (const s of status.sessions) {
      const li = document.createElement("li");
      li.innerHTML = `<span class="dot ${s.color}"></span><strong></strong><span class="meta"></span>`;
      li.querySelector("strong")!.textContent = s.agentName;
      li.querySelector(".meta")!.textContent =
        `${s.tabIds.length} tab${s.tabIds.length === 1 ? "" : "s"}`;
      sessionsList.appendChild(li);
    }
  }

  el<HTMLInputElement>("adopt-toggle").checked = status.settings.allowAdoptExistingTabs;
  el<HTMLInputElement>("dialog-toggle").checked = status.settings.autoDismissDialogs;
  el<HTMLTextAreaElement>("blocklist-input").value = status.settings.blockedDomains.join("\n");
}

el<HTMLButtonElement>("pause-btn").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "popup_toggle_pause" });
  await refresh();
});

el<HTMLButtonElement>("detach-btn").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "popup_detach_all" });
  await refresh();
});

el<HTMLButtonElement>("reconnect-btn").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "popup_reconnect" });
  setTimeout(refresh, 400);
});

el<HTMLInputElement>("adopt-toggle").addEventListener("change", async (e) => {
  const checked = (e.target as HTMLInputElement).checked;
  await chrome.runtime.sendMessage({
    type: "popup_update_settings",
    patch: { allowAdoptExistingTabs: checked },
  });
});

el<HTMLInputElement>("dialog-toggle").addEventListener("change", async (e) => {
  const checked = (e.target as HTMLInputElement).checked;
  await chrome.runtime.sendMessage({
    type: "popup_update_settings",
    patch: { autoDismissDialogs: checked },
  });
});

el<HTMLButtonElement>("save-blocklist-btn").addEventListener("click", async () => {
  const lines = el<HTMLTextAreaElement>("blocklist-input")
    .value.split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  await chrome.runtime.sendMessage({
    type: "popup_update_settings",
    patch: { blockedDomains: lines },
  });
  const saved = el<HTMLSpanElement>("save-status");
  saved.textContent = "Saved";
  setTimeout(() => {
    saved.textContent = "";
  }, 1500);
});

refresh().catch(console.error);
