export interface BridgeSettings {
  paused: boolean;
  allowAdoptExistingTabs: boolean;
  autoDismissDialogs: boolean;
  blockedDomains: string[];
}

export const DEFAULT_SETTINGS: BridgeSettings = {
  paused: false,
  allowAdoptExistingTabs: true,
  autoDismissDialogs: true,
  blockedDomains: [],
};

const STORAGE_KEY = "browser_bridge_settings";

let cachedSettings: BridgeSettings = { ...DEFAULT_SETTINGS };

export async function loadSettings(): Promise<BridgeSettings> {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const stored = result[STORAGE_KEY] as Partial<BridgeSettings> | undefined;
  cachedSettings = {
    paused: stored?.paused ?? DEFAULT_SETTINGS.paused,
    allowAdoptExistingTabs:
      stored?.allowAdoptExistingTabs ?? DEFAULT_SETTINGS.allowAdoptExistingTabs,
    autoDismissDialogs: stored?.autoDismissDialogs ?? DEFAULT_SETTINGS.autoDismissDialogs,
    blockedDomains: Array.isArray(stored?.blockedDomains)
      ? stored.blockedDomains.map((d) => String(d).trim()).filter(Boolean)
      : [...DEFAULT_SETTINGS.blockedDomains],
  };
  return cachedSettings;
}

export function getCachedSettings(): BridgeSettings {
  return cachedSettings;
}

export async function updateSettings(
  patch: Partial<BridgeSettings>
): Promise<BridgeSettings> {
  const current = await loadSettings();
  const next: BridgeSettings = {
    paused: patch.paused ?? current.paused,
    allowAdoptExistingTabs: patch.allowAdoptExistingTabs ?? current.allowAdoptExistingTabs,
    autoDismissDialogs: patch.autoDismissDialogs ?? current.autoDismissDialogs,
    blockedDomains:
      patch.blockedDomains !== undefined
        ? patch.blockedDomains.map((d) => d.trim()).filter(Boolean)
        : current.blockedDomains,
  };
  cachedSettings = next;
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}
