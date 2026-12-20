export interface CDPAXValue {
  type: string;
  value?: unknown;
}

export interface CDPAXProperty {
  name: string;
  value: CDPAXValue;
}

export interface CDPAXNode {
  nodeId: string;
  ignored?: boolean;
  role?: CDPAXValue;
  name?: CDPAXValue;
  description?: CDPAXValue;
  value?: CDPAXValue;
  properties?: CDPAXProperty[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
  frameId?: string;
}

export interface ElementRefEntry {
  ref: string;
  backendDOMNodeId: number;
  frameId?: string;
  role: string;
  name: string;
}

export interface BuildAxTreeOptions {
  filter?: "interactive" | "all";
  maxDepth?: number;
  maxChars?: number;
  rootRef?: string;
  existingRefs?: Map<string, ElementRefEntry>;
  refStartCounter?: number;
}

export interface BuildAxTreeResult {
  text: string;
  truncated: boolean;
  totalNodesRendered: number;
  refs: Map<string, ElementRefEntry>;
  nextRefCounter: number;
}

export interface FindMatch {
  ref: string;
  role: string;
  name: string;
  context?: string;
  attributes?: string;
  score: number;
}

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "slider",
  "spinbutton",
  "treeitem",
  "gridcell",
  "columnheader",
  "rowheader",
  "summary",
  "DisclosureTriangle",
  "PopUpButton",
  "MenuButton",
]);

const LANDMARK_ROLES = new Set([
  "RootWebArea",
  "main",
  "navigation",
  "banner",
  "contentinfo",
  "complementary",
  "region",
  "form",
  "search",
  "dialog",
  "alertdialog",
  "alert",
  "status",
  "tabpanel",
  "tablist",
  "menu",
  "menubar",
  "toolbar",
  "table",
  "grid",
  "list",
  "tree",
  "Iframe",
  "article",
]);

const CONTENT_ROLES = new Set([
  "heading",
  "img",
  "image",
  "StaticText",
  "paragraph",
  "listitem",
  "cell",
  "row",
  "blockquote",
  "code",
  "figure",
  "time",
  "caption",
  "term",
  "definition",
  "progressbar",
  "meter",
]);

const SKIP_ROLES = new Set([
  "InlineTextBox",
  "LineBreak",
  "LayoutTable",
  "LayoutTableRow",
  "LayoutTableCell",
]);

const PASS_THROUGH_ROLES = new Set([
  "none",
  "presentation",
  "generic",
  "GenericContainer",
  "Section",
  "Group",
  "group",
  "Div",
  "LabelText",
  "Canvas",
]);

const IMPORTANT_PROPERTIES = new Set([
  "level",
  "checked",
  "selected",
  "expanded",
  "disabled",
  "required",
  "focused",
  "readonly",
  "invalid",
  "pressed",
  "multiselectable",
  "haspopup",
  "modal",
  "url",
  "placeholder",
  "autocomplete",
  "valuetext",
  "valuemin",
  "valuemax",
]);

interface PrunedNode {
  role: string;
  name: string;
  value?: string;
  description?: string;
  attrs: Record<string, string | number | boolean>;
  backendDOMNodeId?: number;
  frameId?: string;
  isInteractive: boolean;
  isLandmark: boolean;
  ref?: string;
  children: PrunedNode[];
}

function strVal(v?: CDPAXValue): string {
  if (!v || v.value === undefined || v.value === null) return "";
  return String(v.value).replace(/\s+/g, " ").trim();
}

function extractAttrs(node: CDPAXNode): Record<string, string | number | boolean> {
  const attrs: Record<string, string | number | boolean> = {};
  if (node.properties) {
    for (const prop of node.properties) {
      if (!IMPORTANT_PROPERTIES.has(prop.name)) continue;
      const val = prop.value?.value;
      if (val === undefined || val === null || val === "" || val === false) {
        // Keep checked=false explicitly for checkboxes/switches/radios so state is unambiguous
        if (prop.name === "checked" && val === false) {
          attrs[prop.name] = false;
        }
        continue;
      }
      if (typeof val === "string") {
        const clean = val.replace(/\s+/g, " ").trim();
        if (!clean) continue;
        if (
          (prop.name === "invalid" && clean === "false") ||
          (prop.name === "haspopup" && clean === "false") ||
          (prop.name === "autocomplete" && clean === "none")
        ) {
          continue;
        }
        attrs[prop.name] = clean;
      } else if (typeof val === "number" || typeof val === "boolean") {
        attrs[prop.name] = val;
      }
    }
  }
  return attrs;
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function formatAttrs(node: PrunedNode): string {
  const parts: string[] = [];
  if (node.value !== undefined && node.value !== "" && node.value !== node.name) {
    parts.push(`value=${JSON.stringify(truncateText(node.value, 120))}`);
  }
  if (node.description && node.description !== node.name) {
    parts.push(`desc=${JSON.stringify(truncateText(node.description, 100))}`);
  }
  for (const [k, v] of Object.entries(node.attrs)) {
    if (k === "url" && typeof v === "string") {
      parts.push(`url=${JSON.stringify(truncateText(v, 100))}`);
    } else if (typeof v === "boolean") {
      parts.push(v ? k : `${k}=false`);
    } else if (typeof v === "number") {
      parts.push(`${k}=${v}`);
    } else {
      parts.push(`${k}=${JSON.stringify(truncateText(v, 80))}`);
    }
  }
  return parts.join(" ");
}

function buildPrunedForest(
  nodes: readonly CDPAXNode[],
  filter: "interactive" | "all",
  rootBackendNodeId?: number
): PrunedNode[] {
  if (nodes.length === 0) return [];

  const byId = new Map<string, CDPAXNode>();
  for (const n of nodes) {
    byId.set(n.nodeId, n);
  }

  let rootIds: string[] = [];
  if (rootBackendNodeId !== undefined) {
    const match = nodes.find((n) => n.backendDOMNodeId === rootBackendNodeId);
    if (match) {
      rootIds = [match.nodeId];
    }
  }
  if (rootIds.length === 0) {
    const root =
      nodes.find((n) => strVal(n.role) === "RootWebArea") ??
      nodes.find((n) => !n.parentId || !byId.has(n.parentId)) ??
      nodes[0];
    if (root) rootIds = [root.nodeId];
  }

  const visited = new Set<string>();

  function visit(nodeId: string): PrunedNode[] {
    if (visited.has(nodeId)) return [];
    visited.add(nodeId);

    const raw = byId.get(nodeId);
    if (!raw) return [];

    const role = strVal(raw.role);
    if (SKIP_ROLES.has(role)) return [];

    const childNodes: PrunedNode[] = [];
    for (const cid of raw.childIds ?? []) {
      childNodes.push(...visit(cid));
    }

    if (raw.ignored) {
      return childNodes;
    }

    const name = strVal(raw.name);
    const value = strVal(raw.value);
    const description = strVal(raw.description);
    const attrs = extractAttrs(raw);

    const isInteractive =
      INTERACTIVE_ROLES.has(role) ||
      attrs.focused === true ||
      Boolean(attrs.haspopup) ||
      (role === "generic" && Boolean(attrs.editable));
    const isLandmark = LANDMARK_ROLES.has(role);
    const isContent = CONTENT_ROLES.has(role);

    // Drop empty StaticText or redundant StaticText that just duplicates parent's accessible name
    if (role === "StaticText") {
      if (!name) return [];
      if (filter === "interactive") return [];
    }

    // Flatten generic / presentation / unlabeled container wrappers
    const isPassThrough =
      PASS_THROUGH_ROLES.has(role) ||
      (!isInteractive && !isLandmark && !isContent && !name && !value);

    if (isPassThrough && !isInteractive) {
      if (name && filter === "all" && childNodes.length === 0) {
        return [
          {
            role: "text",
            name,
            attrs,
            backendDOMNodeId: raw.backendDOMNodeId,
            frameId: raw.frameId,
            isInteractive: false,
            isLandmark: false,
            children: [],
          },
        ];
      }
      return childNodes;
    }

    // Deduplicate single StaticText child whose text equals the parent's accessible name
    const dedupedChildren =
      name &&
      childNodes.length === 1 &&
      childNodes[0].role === "StaticText" &&
      childNodes[0].name === name
        ? []
        : childNodes;

    // In interactive mode, keep interactive nodes and structural landmarks/headings that contain them
    if (filter === "interactive") {
      if (!isInteractive) {
        if (dedupedChildren.length === 0) {
          return [];
        }
        // Collapse non-landmark containers that only wrap interactive children
        if (!isLandmark && role !== "heading") {
          return dedupedChildren;
        }
      }
    }

    // Drop completely empty non-interactive containers
    if (
      !isInteractive &&
      !name &&
      !value &&
      dedupedChildren.length === 0 &&
      role !== "RootWebArea"
    ) {
      return [];
    }

    return [
      {
        role: role || "node",
        name,
        value: value || undefined,
        description: description || undefined,
        attrs,
        backendDOMNodeId: raw.backendDOMNodeId,
        frameId: raw.frameId,
        isInteractive,
        isLandmark,
        children: dedupedChildren,
      },
    ];
  }

  const forest: PrunedNode[] = [];
  for (const rid of rootIds) {
    forest.push(...visit(rid));
  }
  return forest;
}

export function buildAccessibilityTree(
  nodes: readonly CDPAXNode[],
  options: BuildAxTreeOptions = {}
): BuildAxTreeResult {
  const filter = options.filter ?? "all";
  const maxDepth = options.maxDepth ?? 15;
  const maxChars = options.maxChars ?? 40_000;
  const refs = new Map<string, ElementRefEntry>(options.existingRefs ?? []);

  // Build reverse lookup so we can reuse existing ref IDs for the same backendDOMNodeId within a page
  const backendToRef = new Map<string, string>();
  for (const [ref, entry] of refs.entries()) {
    backendToRef.set(`${entry.frameId ?? ""}:${entry.backendDOMNodeId}`, ref);
  }

  let refCounter = options.refStartCounter ?? refs.size + 1;
  let rootBackendNodeId: number | undefined;
  if (options.rootRef) {
    const existing = refs.get(options.rootRef);
    if (existing) {
      rootBackendNodeId = existing.backendDOMNodeId;
    }
  }

  const forest = buildPrunedForest(nodes, filter, rootBackendNodeId);

  function assignRef(node: PrunedNode): string | undefined {
    if (node.backendDOMNodeId === undefined) return undefined;
    const shouldHaveRef =
      node.isInteractive ||
      node.role === "heading" ||
      node.role === "img" ||
      node.role === "image" ||
      node.role === "Iframe" ||
      node.role === "dialog" ||
      node.role === "alertdialog" ||
      (node.isLandmark && Boolean(node.name));
    if (!shouldHaveRef) return undefined;

    const key = `${node.frameId ?? ""}:${node.backendDOMNodeId}`;
    let ref = backendToRef.get(key);
    if (!ref) {
      ref = `ref_${refCounter++}`;
      backendToRef.set(key, ref);
    }
    refs.set(ref, {
      ref,
      backendDOMNodeId: node.backendDOMNodeId,
      frameId: node.frameId,
      role: node.role,
      name: truncateText(node.name, 120),
    });
    return ref;
  }

  const lines: string[] = [];
  let charCount = 0;
  let truncated = false;
  let totalNodesRendered = 0;

  function render(node: PrunedNode, depth: number): void {
    if (truncated) return;
    if (depth > maxDepth) return;

    const ref = assignRef(node);
    const indent = "  ".repeat(depth);
    const displayRole = node.role === "StaticText" ? "text" : node.role;
    const namePart = node.name ? ` ${JSON.stringify(truncateText(node.name, 160))}` : "";
    const refPart = ref ? ` [${ref}]` : "";
    const attrStr = formatAttrs(node);
    const attrPart = attrStr ? ` ${attrStr}` : "";

    const line = `${indent}${displayRole}${namePart}${refPart}${attrPart}`;
    if (charCount + line.length + 1 > maxChars) {
      truncated = true;
      return;
    }

    lines.push(line);
    charCount += line.length + 1;
    totalNodesRendered++;

    for (const child of node.children) {
      render(child, depth + 1);
      if (truncated) return;
    }
  }

  for (const root of forest) {
    render(root, 0);
  }

  if (truncated) {
    lines.push(
      `... [truncated at ${maxChars} chars; use filter="interactive", a smaller depth, or ref_id to inspect a specific subtree]`
    );
  }

  return {
    text: lines.join("\n"),
    truncated,
    totalNodesRendered,
    refs,
    nextRefCounter: refCounter,
  };
}

const QUERY_SYNONYMS: Record<string, readonly string[]> = {
  btn: ["button"],
  button: ["btn", "submit"],
  input: ["textbox", "searchbox", "combobox", "field"],
  field: ["textbox", "searchbox", "input"],
  search: ["searchbox", "textbox", "find", "filter"],
  dropdown: ["combobox", "listbox", "select", "menu"],
  select: ["combobox", "listbox", "dropdown", "option"],
  close: ["dismiss", "cancel", "x", "×"],
  login: ["signin", "sign", "log"],
  signin: ["login", "log"],
  signup: ["register", "create", "join"],
  nav: ["navigation", "menu"],
  checkbox: ["check", "toggle", "switch"],
  toggle: ["switch", "checkbox"],
  link: ["anchor", "href"],
  img: ["image", "icon", "logo", "avatar"],
};

function tokenize(input: string): string[] {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function findElementsInAxTree(
  nodes: readonly CDPAXNode[],
  query: string,
  options: {
    existingRefs?: Map<string, ElementRefEntry>;
    refStartCounter?: number;
    maxResults?: number;
  } = {}
): {
  matches: FindMatch[];
  refs: Map<string, ElementRefEntry>;
  nextRefCounter: number;
} {
  const maxResults = options.maxResults ?? 20;
  const refs = new Map<string, ElementRefEntry>(options.existingRefs ?? []);
  const backendToRef = new Map<string, string>();
  for (const [ref, entry] of refs.entries()) {
    backendToRef.set(`${entry.frameId ?? ""}:${entry.backendDOMNodeId}`, ref);
  }
  let refCounter = options.refStartCounter ?? refs.size + 1;

  const forest = buildPrunedForest(nodes, "all");
  const rawQuery = query.trim().toLowerCase();
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) {
    return { matches: [], refs, nextRefCounter: refCounter };
  }

  const expandedTokens = queryTokens.map((tok) => {
    const syns = QUERY_SYNONYMS[tok] ?? [];
    return [tok, ...syns];
  });

  interface Candidate {
    node: PrunedNode;
    context: string;
    score: number;
  }

  const candidates: Candidate[] = [];

  function walk(node: PrunedNode, contextStack: string[]): void {
    const nextContext =
      node.isLandmark && node.role !== "RootWebArea"
        ? [...contextStack, node.name ? `${node.role} "${truncateText(node.name, 40)}"` : node.role]
        : contextStack;

    if (node.backendDOMNodeId !== undefined && node.role !== "RootWebArea") {
      const nameLower = node.name.toLowerCase();
      const roleLower = node.role.toLowerCase();
      const descLower = (node.description ?? "").toLowerCase();
      const valueLower = (node.value ?? "").toLowerCase();
      const placeholderLower = String(node.attrs.placeholder ?? "").toLowerCase();
      const urlLower = String(node.attrs.url ?? "").toLowerCase();
      const haystack = `${roleLower} ${nameLower} ${placeholderLower} ${descLower} ${valueLower} ${urlLower}`;

      let score = 0;

      // Exact phrase boosts
      if (nameLower === rawQuery) score += 120;
      else if (nameLower.includes(rawQuery)) score += 70;
      else if (placeholderLower.includes(rawQuery)) score += 55;
      else if (haystack.includes(rawQuery)) score += 35;

      // Token-level scoring with synonym fallback
      let matchedGroups = 0;
      for (const group of expandedTokens) {
        const primary = group[0];
        if (nameLower.includes(primary)) {
          score += 30;
          matchedGroups++;
        } else if (roleLower === primary || roleLower.includes(primary)) {
          score += 22;
          matchedGroups++;
        } else if (placeholderLower.includes(primary) || descLower.includes(primary)) {
          score += 20;
          matchedGroups++;
        } else if (valueLower.includes(primary) || urlLower.includes(primary)) {
          score += 12;
          matchedGroups++;
        } else if (group.slice(1).some((syn) => roleLower.includes(syn) || nameLower.includes(syn))) {
          score += 14;
          matchedGroups++;
        }
      }

      if (matchedGroups === expandedTokens.length && expandedTokens.length > 1) {
        score += 35;
      }

      if (score > 0) {
        // Favor interactive controls when scores are close
        if (node.isInteractive) score += 18;
        if (node.role === "StaticText" || node.role === "text") score -= 12;
        if (score > 0) {
          candidates.push({
            node,
            context: contextStack.slice(-2).join(" > "),
            score,
          });
        }
      }
    }

    for (const child of node.children) {
      walk(child, nextContext);
    }
  }

  for (const root of forest) {
    walk(root, []);
  }

  candidates.sort((a, b) => b.score - a.score);

  const matches: FindMatch[] = [];
  const seenBackend = new Set<string>();

  for (const cand of candidates) {
    if (matches.length >= maxResults) break;
    const bId = cand.node.backendDOMNodeId!;
    const key = `${cand.node.frameId ?? ""}:${bId}`;
    if (seenBackend.has(key)) continue;
    seenBackend.add(key);

    let ref = backendToRef.get(key);
    if (!ref) {
      ref = `ref_${refCounter++}`;
      backendToRef.set(key, ref);
    }
    refs.set(ref, {
      ref,
      backendDOMNodeId: bId,
      frameId: cand.node.frameId,
      role: cand.node.role,
      name: truncateText(cand.node.name, 120),
    });

    const attrs = formatAttrs(cand.node);
    matches.push({
      ref,
      role: cand.node.role,
      name: truncateText(cand.node.name, 140),
      context: cand.context || undefined,
      attributes: attrs || undefined,
      score: cand.score,
    });
  }

  return { matches, refs, nextRefCounter: refCounter };
}
