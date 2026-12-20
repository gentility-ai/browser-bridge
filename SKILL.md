---
name: browser-bridge
description: Control the user's live Chrome/Chromium browser via the browser-bridge MCP server with session-isolated tab groups, ref-tagged accessibility trees, Retina screenshots/zoom, and console/network debugging.
---

# Browser Bridge Playbook

Follow this loop for fast, reliable, low-token browser automation:

## 1. Start with Session Context
- Always call `tabs_context(createIfEmpty=true)` first to establish your isolated Chrome tab group (or `tabs_adopt()` if the user specifically asked you to work on their currently open tab).
- Pass `tabId` explicitly when working with multiple tabs in your session.

## 2. Prefer Structure (`read_page` / `find`) Over Pixels
- Call `read_page(filter="interactive")` first on any new page to get `[ref_N]` element handles in minimal tokens.
- Use `find(query="...")` when looking for a specific button, link, or input on a dense page.
- Use `read_page(ref_id="ref_X")` to drill into a dialog, form, or section if the full tree was truncated.
- Use `get_page_text()` when you only need to read an article, docs page, or dashboard copy.

## 3. Use Vision Strategically
- Call `computer(action="screenshot")` when layout, visual verification, canvas/charts, or unlabeled icons matter.
- If a target in a screenshot is small or ambiguous, call `computer(action="zoom", region=[x0, y0, x1, y1])` for native Retina sharpness before clicking.
- Prefer `computer(action="click", ref="ref_N")` over raw coordinates whenever a `ref` exists.

## 4. Form Filling & Debugging
- Use `form_input(ref="ref_N", value=...)` for inputs, textareas, selects, checkboxes, and radios — it triggers React/Vue controlled input handlers cleanly.
- Use `read_console(only_errors=true)` and `read_network(only_failed=true)` to debug live web apps, and `read_network(request_id="...")` to inspect JSON API responses.

## 5. Respect Safety & Human-in-the-Loop
- Never attempt to bypass logins, 2FA, CAPTCHAs, or payment/destructive confirmations silently. Pause, tell the user what is on screen in your tab group, and let them complete it directly in Chrome before you continue.
- Close temporary tabs you created with `tabs_close` when finished unless the user wants to view the result.
