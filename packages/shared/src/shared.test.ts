import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAccessibilityTree,
  findElementsInAxTree,
  computeScaledDimensions,
  imagePointToCss,
  imageRegionToCssRect,
  isDomainBlocked,
  type CDPAXNode,
} from "./index.js";

const SAMPLE_AX_NODES: CDPAXNode[] = [
  {
    nodeId: "1",
    role: { type: "role", value: "RootWebArea" },
    name: { type: "computedString", value: "Example App" },
    childIds: ["2", "3"],
  },
  {
    nodeId: "2",
    role: { type: "role", value: "generic" },
    childIds: ["4", "5"],
  },
  {
    nodeId: "4",
    role: { type: "role", value: "navigation" },
    name: { type: "computedString", value: "Primary" },
    childIds: ["6", "7"],
  },
  {
    nodeId: "6",
    role: { type: "role", value: "link" },
    name: { type: "computedString", value: "Dashboard" },
    backendDOMNodeId: 101,
    properties: [{ name: "url", value: { type: "string", value: "https://example.com/dashboard" } }],
    childIds: ["6a"],
  },
  {
    nodeId: "6a",
    role: { type: "role", value: "StaticText" },
    name: { type: "computedString", value: "Dashboard" },
    childIds: ["6b"],
  },
  {
    nodeId: "6b",
    role: { type: "role", value: "InlineTextBox" },
    name: { type: "computedString", value: "Dashboard" },
  },
  {
    nodeId: "7",
    role: { type: "role", value: "ignoredWrapper" },
    ignored: true,
    childIds: ["8"],
  },
  {
    nodeId: "8",
    role: { type: "role", value: "button" },
    name: { type: "computedString", value: "Sign out" },
    backendDOMNodeId: 102,
  },
  {
    nodeId: "5",
    role: { type: "role", value: "main" },
    childIds: ["9", "10", "11", "12"],
  },
  {
    nodeId: "9",
    role: { type: "role", value: "heading" },
    name: { type: "computedString", value: "Search Projects" },
    backendDOMNodeId: 103,
    properties: [{ name: "level", value: { type: "integer", value: 1 } }],
  },
  {
    nodeId: "10",
    role: { type: "role", value: "StaticText" },
    name: { type: "computedString", value: "Welcome back to your workspace." },
  },
  {
    nodeId: "11",
    role: { type: "role", value: "searchbox" },
    name: { type: "computedString", value: "Filter projects" },
    backendDOMNodeId: 104,
    properties: [
      { name: "placeholder", value: { type: "string", value: "Type a project name..." } },
    ],
  },
  {
    nodeId: "12",
    role: { type: "role", value: "checkbox" },
    name: { type: "computedString", value: "Include archived" },
    backendDOMNodeId: 105,
    properties: [{ name: "checked", value: { type: "tristate", value: false } }],
  },
  {
    nodeId: "3",
    role: { type: "role", value: "generic" },
    childIds: [],
  },
];

test("buildAccessibilityTree prunes noise, flattens ignored/generic nodes, and assigns stable refs", () => {
  const res = buildAccessibilityTree(SAMPLE_AX_NODES, { filter: "all" });
  assert.equal(res.truncated, false);
  assert.match(res.text, /navigation "Primary"/);
  assert.match(res.text, /link "Dashboard" \[ref_1\]/);
  assert.match(res.text, /button "Sign out" \[ref_2\]/);
  assert.match(res.text, /searchbox "Filter projects" \[ref_4\]/);
  assert.match(res.text, /checkbox "Include archived" \[ref_5\] checked=false/);
  assert.doesNotMatch(res.text, /InlineTextBox/);
  assert.doesNotMatch(res.text, /ignoredWrapper/);

  // Re-running with existingRefs preserves the exact ref IDs for the same backendDOMNodeId
  const res2 = buildAccessibilityTree(SAMPLE_AX_NODES, {
    filter: "interactive",
    existingRefs: res.refs,
    refStartCounter: res.nextRefCounter,
  });
  assert.match(res2.text, /link "Dashboard" \[ref_1\]/);
  assert.match(res2.text, /button "Sign out" \[ref_2\]/);
  assert.doesNotMatch(res2.text, /Welcome back to your workspace/);
});

test("findElementsInAxTree ranks interactive controls with synonym matching", () => {
  const found = findElementsInAxTree(SAMPLE_AX_NODES, "search input");
  assert.ok(found.matches.length > 0);
  assert.equal(found.matches[0].role, "searchbox");
  assert.equal(found.matches[0].name, "Filter projects");
  assert.match(found.matches[0].ref, /^ref_\d+$/);
});

test("coordinate scaling maps Retina downscaled images and zoom regions accurately", () => {
  const scaled = computeScaledDimensions(1728, 1117, 1366);
  assert.equal(scaled.imageWidth, 1366);
  assert.ok(scaled.scaleX > 1.2 && scaled.scaleX < 1.3);

  const fullScale = {
    viewportWidth: 1728,
    viewportHeight: 1117,
    imageWidth: scaled.imageWidth,
    imageHeight: scaled.imageHeight,
    scaleX: scaled.scaleX,
    scaleY: scaled.scaleY,
    dpr: 2,
    originX: 0,
    originY: 0,
  };
  const center = imagePointToCss([scaled.imageWidth / 2, scaled.imageHeight / 2], fullScale);
  assert.ok(Math.abs(center.x - 864) < 2);
  assert.ok(Math.abs(center.y - 558.5) < 2);

  const region = imageRegionToCssRect([100, 100, 300, 250], fullScale);
  assert.ok(region.x > 120 && region.width > 240);
});

test("domain blocklist catches protected schemes and wildcard domains", () => {
  assert.equal(isDomainBlocked("chrome://settings", []).blocked, true);
  assert.equal(isDomainBlocked("https://login.chase.com/auth", ["*.chase.com"]).blocked, true);
  assert.equal(isDomainBlocked("https://chase.com", ["*.chase.com"]).blocked, true);
  assert.equal(isDomainBlocked("https://github.com/openai", ["*.chase.com"]).blocked, false);
});
