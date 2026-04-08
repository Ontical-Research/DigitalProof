import { describe, it, expect, beforeEach } from "vitest";
import { JSDOM } from "jsdom";

// Set up a minimal DOM before importing the module under test.
function createDOM() {
  const dom = new JSDOM(`<!DOCTYPE html>
<html><body>
  <div id="popover" hidden>
    <div id="popover-header">
      <button id="popover-close"></button>
    </div>
    <div id="popover-body"></div>
    <textarea id="popover-input"></textarea>
    <button id="popover-send"></button>
  </div>
</body></html>`);
  global.window   = dom.window;
  global.document = dom.window.document;
  return dom;
}

describe("popover", () => {
  let initPopover, openPopover, closePopover;

  beforeEach(async () => {
    createDOM();
    // Re-import fresh module per test (vitest isolates modules between files, but
    // we use dynamic import with cache-busting to get a clean module instance).
    const mod = await import("../../src/popover.js?t=" + Date.now());
    initPopover  = mod.initPopover;
    openPopover  = mod.openPopover;
    closePopover = mod.closePopover;
    initPopover();
  });

  it("popover is hidden initially", () => {
    const el = document.getElementById("popover");
    expect(el.hidden).toBe(true);
  });

  it("openPopover makes the popover visible", () => {
    openPopover();
    const el = document.getElementById("popover");
    expect(el.hidden).toBe(false);
  });

  it("closePopover hides the popover", () => {
    openPopover();
    closePopover();
    const el = document.getElementById("popover");
    expect(el.hidden).toBe(true);
  });

  it("clicking the close button hides the popover", () => {
    openPopover();
    const closeBtn = document.getElementById("popover-close");
    closeBtn.click();
    const el = document.getElementById("popover");
    expect(el.hidden).toBe(true);
  });

  it("right-click anywhere opens the popover", () => {
    const evt = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(evt);
    const el = document.getElementById("popover");
    expect(el.hidden).toBe(false);
  });

  it("right-click when already open does not close the popover", () => {
    openPopover();
    const evt = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(evt);
    const el = document.getElementById("popover");
    expect(el.hidden).toBe(false);
  });
});
