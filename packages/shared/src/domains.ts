const PROTECTED_SCHEMES = new Set([
  "chrome:",
  "chrome-extension:",
  "chrome-search:",
  "devtools:",
  "edge:",
  "brave:",
  "vivaldi:",
  "opera:",
  "view-source:",
  "javascript:",
]);

export function isProtectedUrl(rawUrl: string): { blocked: boolean; reason?: string } {
  if (!rawUrl) return { blocked: false };
  try {
    const parsed = new URL(rawUrl);
    if (PROTECTED_SCHEMES.has(parsed.protocol)) {
      return { blocked: true, reason: `Protected browser scheme: ${parsed.protocol}` };
    }
    return { blocked: false };
  } catch {
    return { blocked: false };
  }
}

export function isDomainBlocked(
  rawUrl: string,
  blockedPatterns: readonly string[]
): { blocked: boolean; reason?: string } {
  const schemeCheck = isProtectedUrl(rawUrl);
  if (schemeCheck.blocked) return schemeCheck;
  if (!rawUrl || blockedPatterns.length === 0) return { blocked: false };

  let host: string;
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return { blocked: false };
  }

  for (const rawPattern of blockedPatterns) {
    const pattern = rawPattern.trim().toLowerCase();
    if (!pattern) continue;

    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(2);
      if (host === suffix || host.endsWith(`.${suffix}`)) {
        return { blocked: true, reason: `Domain "${host}" matches blocklist rule "${rawPattern}"` };
      }
    } else if (host === pattern || host.endsWith(`.${pattern}`)) {
      return { blocked: true, reason: `Domain "${host}" matches blocklist rule "${rawPattern}"` };
    }
  }

  return { blocked: false };
}
