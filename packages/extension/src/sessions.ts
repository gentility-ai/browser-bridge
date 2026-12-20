import {
  SESSION_GROUP_COLORS,
  isDomainBlocked,
  type SessionInfo,
  type TabGroupColor,
  type TabSummary,
} from "@browser-bridge/shared";
import { CdpManager } from "./cdp.js";
import { getCachedSettings } from "./settings.js";

interface SessionState {
  sessionId: string;
  agentName: string;
  color: TabGroupColor;
  groupId: number | null;
  tabIds: Set<number>;
  activeTabId: number | null;
}

export class SessionManager {
  private readonly sessions = new Map<string, SessionState>();
  private colorCursor = 0;

  constructor(private readonly cdp: CdpManager) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      for (const s of this.sessions.values()) {
        if (s.tabIds.delete(tabId)) {
          if (s.activeTabId === tabId) {
            s.activeTabId = s.tabIds.values().next().value ?? null;
          }
          if (s.tabIds.size === 0) {
            s.groupId = null;
          }
        }
      }
    });

    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (changeInfo.status === "complete") {
        const owner = this.findOwnerSession(tabId);
        if (owner) {
          this.notifyTabIndicator(tabId, owner, true);
        }
      }
    });
  }

  private findOwnerSession(tabId: number): SessionState | undefined {
    for (const s of this.sessions.values()) {
      if (s.tabIds.has(tabId)) return s;
    }
    return undefined;
  }

  getOrCreateSession(sessionId: string, agentName?: string): SessionState {
    let s = this.sessions.get(sessionId);
    if (!s) {
      const color = SESSION_GROUP_COLORS[this.colorCursor % SESSION_GROUP_COLORS.length];
      this.colorCursor++;
      s = {
        sessionId,
        agentName: (agentName?.trim() || "Agent").slice(0, 24),
        color,
        groupId: null,
        tabIds: new Set(),
        activeTabId: null,
      };
      this.sessions.set(sessionId, s);
    } else if (agentName?.trim() && s.agentName === "Agent") {
      s.agentName = agentName.trim().slice(0, 24);
    }
    return s;
  }

  listSessions(): SessionInfo[] {
    return Array.from(this.sessions.values()).map((s) => ({
      sessionId: s.sessionId,
      agentName: s.agentName,
      groupId: s.groupId,
      color: s.color,
      tabIds: Array.from(s.tabIds),
      activeTabId: s.activeTabId,
    }));
  }

  async closeSession(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    const tabs = Array.from(s.tabIds);
    this.sessions.delete(sessionId);
    await Promise.all(
      tabs.map(async (tabId) => {
        await this.cdp.detach(tabId);
        this.notifyTabIndicator(tabId, s, false);
      })
    );
  }

  async clearAllIndicators(): Promise<void> {
    for (const s of this.sessions.values()) {
      for (const tabId of s.tabIds) {
        this.notifyTabIndicator(tabId, s, false);
      }
    }
  }

  private notifyTabIndicator(tabId: number, session: SessionState, active: boolean): void {
    chrome.tabs
      .sendMessage(tabId, {
        type: "browser_bridge_indicator",
        active,
        agentName: session.agentName,
        color: session.color,
      })
      .catch(() => {
        // Content script may not be loaded on about:blank or restricted pages
      });
  }

  private async ensureTabInGroup(session: SessionState, tabId: number): Promise<void> {
    session.tabIds.add(tabId);
    session.activeTabId = tabId;

    try {
      let groupId = session.groupId;
      if (groupId !== null) {
        try {
          await chrome.tabGroups.get(groupId);
        } catch {
          groupId = null;
          session.groupId = null;
        }
      }

      if (groupId !== null) {
        await chrome.tabs.group({ groupId, tabIds: [tabId] });
      } else {
        const newGroupId = await chrome.tabs.group({ tabIds: [tabId] });
        session.groupId = newGroupId;
        await chrome.tabGroups.update(newGroupId, {
          title: session.agentName,
          color: session.color,
        });
      }
    } catch {
      // Some Chromium forks (e.g. Arc) may limit tabGroups; session still isolates tabs logically
    }

    this.notifyTabIndicator(tabId, session, true);
  }

  private async pruneStaleTabs(session: SessionState): Promise<chrome.tabs.Tab[]> {
    const liveTabs: chrome.tabs.Tab[] = [];
    for (const tabId of Array.from(session.tabIds)) {
      try {
        const tab = await chrome.tabs.get(tabId);
        liveTabs.push(tab);
      } catch {
        session.tabIds.delete(tabId);
      }
    }
    if (session.activeTabId !== null && !session.tabIds.has(session.activeTabId)) {
      session.activeTabId = liveTabs[0]?.id ?? null;
    }
    return liveTabs;
  }

  private toTabSummary(tab: chrome.tabs.Tab): TabSummary {
    const id = tab.id ?? -1;
    return {
      tabId: id,
      title: tab.title ?? "",
      url: tab.url ?? "",
      active: Boolean(tab.active),
      status: tab.status,
      windowId: tab.windowId,
      groupId: tab.groupId,
      attached: id >= 0 && this.cdp.isAttached(id),
    };
  }

  assertNotBlockedUrl(url: string): void {
    const settings = getCachedSettings();
    const check = isDomainBlocked(url, settings.blockedDomains);
    if (check.blocked) {
      throw new Error(`Blocked URL: ${check.reason}`);
    }
  }

  async resolveTab(sessionId: string, requestedTabId?: number, agentName?: string): Promise<number> {
    const session = this.getOrCreateSession(sessionId, agentName);
    await this.pruneStaleTabs(session);

    const tabId = requestedTabId ?? session.activeTabId;
    if (tabId === null || tabId === undefined) {
      throw new Error(
        "No tab in this session yet. Call tabs_context(createIfEmpty=true), tabs_create, or tabs_adopt first."
      );
    }

    if (!session.tabIds.has(tabId)) {
      throw new Error(
        `Tab ${tabId} does not belong to your session (${session.agentName}). Use tabs_context to see your tabs or tabs_adopt to attach an existing tab.`
      );
    }

    const tab = await chrome.tabs.get(tabId);
    if (tab.url) {
      this.assertNotBlockedUrl(tab.url);
    }
    session.activeTabId = tabId;
    return tabId;
  }

  async getContext(
    sessionId: string,
    options: { createIfEmpty?: boolean; includeAllTabs?: boolean; agentName?: string } = {}
  ): Promise<{
    session: SessionInfo;
    tabs: TabSummary[];
    allWindowTabs?: TabSummary[];
  }> {
    const session = this.getOrCreateSession(sessionId, options.agentName);
    let tabs = await this.pruneStaleTabs(session);

    if (tabs.length === 0 && options.createIfEmpty) {
      const created = await this.createTab(sessionId, "about:blank", options.agentName);
      tabs = [await chrome.tabs.get(created.tabId)];
    }

    let allWindowTabs: TabSummary[] | undefined;
    if (options.includeAllTabs) {
      const all = await chrome.tabs.query({ currentWindow: true });
      allWindowTabs = all
        .filter((t) => t.id !== undefined)
        .map((t) => this.toTabSummary(t));
    }

    return {
      session: {
        sessionId: session.sessionId,
        agentName: session.agentName,
        groupId: session.groupId,
        color: session.color,
        tabIds: Array.from(session.tabIds),
        activeTabId: session.activeTabId,
      },
      tabs: tabs.map((t) => this.toTabSummary(t)),
      ...(allWindowTabs ? { allWindowTabs } : {}),
    };
  }

  async createTab(
    sessionId: string,
    url?: string,
    agentName?: string
  ): Promise<TabSummary> {
    const session = this.getOrCreateSession(sessionId, agentName);
    const targetUrl = url?.trim() || "about:blank";
    if (targetUrl !== "about:blank") {
      this.assertNotBlockedUrl(targetUrl);
    }

    // Create tab in the same window as existing session tabs if any, without stealing focus unnecessarily
    let windowId: number | undefined;
    if (session.activeTabId !== null) {
      try {
        const existing = await chrome.tabs.get(session.activeTabId);
        windowId = existing.windowId;
      } catch {
        // Ignore
      }
    }

    const tab = await chrome.tabs.create({
      url: "about:blank",
      active: session.tabIds.size === 0,
      ...(windowId !== undefined ? { windowId } : {}),
    });
    if (tab.id === undefined) {
      throw new Error("Chrome did not return a tab ID for the created tab");
    }

    await this.ensureTabInGroup(session, tab.id);
    await this.cdp.attach(tab.id).catch(() => {});
    if (targetUrl !== "about:blank") {
      await chrome.tabs.update(tab.id, { url: targetUrl });
      await this.waitForTabComplete(tab.id, 15_000);
    }
    const fresh = await chrome.tabs.get(tab.id);
    return this.toTabSummary(fresh);
  }

  async closeTab(sessionId: string, tabId: number): Promise<{ closed: boolean; tabId: number }> {
    const resolved = await this.resolveTab(sessionId, tabId);
    const session = this.sessions.get(sessionId);
    await this.cdp.detach(resolved);
    if (session) {
      session.tabIds.delete(resolved);
      if (session.activeTabId === resolved) {
        session.activeTabId = session.tabIds.values().next().value ?? null;
      }
    }
    await chrome.tabs.remove(resolved);
    return { closed: true, tabId: resolved };
  }

  async adoptTab(
    sessionId: string,
    requestedTabId?: number,
    agentName?: string
  ): Promise<TabSummary> {
    const settings = getCachedSettings();
    if (!settings.allowAdoptExistingTabs) {
      throw new Error(
        "Adopting existing user tabs is disabled in Browser Bridge settings. Enable it in the extension popup or use tabs_create."
      );
    }

    const session = this.getOrCreateSession(sessionId, agentName);
    let tab: chrome.tabs.Tab | undefined;
    if (requestedTabId !== undefined) {
      tab = await chrome.tabs.get(requestedTabId);
    } else {
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      tab = active;
    }

    if (!tab || tab.id === undefined) {
      throw new Error("Could not find a tab to adopt.");
    }
    if (tab.url) {
      this.assertNotBlockedUrl(tab.url);
    }

    const existingOwner = this.findOwnerSession(tab.id);
    if (existingOwner && existingOwner.sessionId !== sessionId) {
      throw new Error(
        `Tab ${tab.id} is already controlled by another active agent session (${existingOwner.agentName}).`
      );
    }

    await this.ensureTabInGroup(session, tab.id);
    await this.cdp.attach(tab.id);
    const fresh = await chrome.tabs.get(tab.id);
    return this.toTabSummary(fresh);
  }

  async navigateTab(
    sessionId: string,
    tabId: number | undefined,
    url: string,
    agentName?: string
  ): Promise<TabSummary> {
    const resolved = await this.resolveTab(sessionId, tabId, agentName);
    const trimmed = url.trim();

    // Attach CDP before navigating so initial page-load network & console events are captured
    await this.cdp.attach(resolved).catch(() => {});

    if (trimmed === "back") {
      await chrome.tabs.goBack(resolved);
      await this.waitForTabComplete(resolved, 15_000);
    } else if (trimmed === "forward") {
      await chrome.tabs.goForward(resolved);
      await this.waitForTabComplete(resolved, 15_000);
    } else if (trimmed === "reload") {
      await chrome.tabs.reload(resolved);
      await this.waitForTabComplete(resolved, 15_000);
    } else {
      const normalized = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)
        ? trimmed
        : `https://${trimmed}`;
      this.assertNotBlockedUrl(normalized);
      await chrome.tabs.update(resolved, { url: normalized });
      await this.waitForTabComplete(resolved, 20_000);
    }

    const fresh = await chrome.tabs.get(resolved);
    if (fresh.url) {
      this.assertNotBlockedUrl(fresh.url);
    }
    await this.cdp.attach(resolved);
    const owner = this.sessions.get(sessionId);
    if (owner) {
      this.notifyTabIndicator(resolved, owner, true);
    }
    return this.toTabSummary(fresh);
  }

  async resizeWindow(
    sessionId: number | string,
    tabId: number | undefined,
    width: number,
    height: number
  ): Promise<{ windowId: number; width: number; height: number }> {
    const resolved = await this.resolveTab(String(sessionId), tabId);
    const tab = await chrome.tabs.get(resolved);
    const updated = await chrome.windows.update(tab.windowId, {
      state: "normal",
      width: Math.round(width),
      height: Math.round(height),
    });
    return {
      windowId: tab.windowId,
      width: updated.width ?? width,
      height: updated.height ?? height,
    };
  }

  private waitForTabComplete(tabId: number, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      };

      const onUpdated = (
        updatedTabId: number,
        changeInfo: { status?: string }
      ): void => {
        if (updatedTabId === tabId && changeInfo.status === "complete") {
          done();
        }
      };

      const timer = setTimeout(done, timeoutMs);
      chrome.tabs.onUpdated.addListener(onUpdated);

      chrome.tabs
        .get(tabId)
        .then((t) => {
          if (t.status === "complete" && t.url && t.url !== "about:blank") {
            done();
          }
        })
        .catch(done);
    });
  }
}
