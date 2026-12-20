export interface KeyDescriptor {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
}

const SPECIAL_KEYS: Record<string, KeyDescriptor> = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  esc: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  " ": { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  up: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  down: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  left: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  right: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  end: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  insert: { key: "Insert", code: "Insert", windowsVirtualKeyCode: 45 },
};

for (let i = 1; i <= 12; i++) {
  SPECIAL_KEYS[`f${i}`] = {
    key: `F${i}`,
    code: `F${i}`,
    windowsVirtualKeyCode: 111 + i,
  };
}

// CDP modifier bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8
export function modifierMaskFromNames(mods: readonly string[]): number {
  let mask = 0;
  for (const raw of mods) {
    const m = raw.toLowerCase();
    if (m === "alt" || m === "option") mask |= 1;
    else if (m === "ctrl" || m === "control") mask |= 2;
    else if (m === "meta" || m === "cmd" || m === "command" || m === "super") mask |= 4;
    else if (m === "shift") mask |= 8;
  }
  return mask;
}

export interface ParsedKeyChord {
  key: KeyDescriptor;
  modifiers: number;
}

export function parseKeyChord(chord: string): ParsedKeyChord {
  const parts = chord
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error(`Invalid key chord: "${chord}"`);
  }

  const keyToken = parts[parts.length - 1];
  const modTokens = parts.slice(0, -1);
  const modifiers = modifierMaskFromNames(modTokens);

  const lower = keyToken.toLowerCase();
  const special = SPECIAL_KEYS[lower];
  if (special) {
    return { key: special, modifiers };
  }

  if (keyToken.length === 1) {
    const upper = keyToken.toUpperCase();
    const charCode = upper.charCodeAt(0);
    const isLetter = charCode >= 65 && charCode <= 90;
    const isDigit = charCode >= 48 && charCode <= 57;
    const code = isLetter
      ? `Key${upper}`
      : isDigit
        ? `Digit${upper}`
        : `Key${upper}`;
    const hasCommandModifier = (modifiers & (1 | 2 | 4)) !== 0;
    return {
      key: {
        key: keyToken,
        code,
        windowsVirtualKeyCode: charCode,
        text: hasCommandModifier ? undefined : keyToken,
      },
      modifiers,
    };
  }

  return {
    key: {
      key: keyToken,
      code: keyToken,
      windowsVirtualKeyCode: 0,
    },
    modifiers,
  };
}
