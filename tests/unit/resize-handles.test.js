import { describe, it, expect, beforeEach } from "vitest";
import { JSDOM } from "jsdom";

function createDOM() {
  const dom = new JSDOM(`<!DOCTYPE html>
<html><body>
  <div id="main-columns">
    <section id="prose-column"></section>
    <div id="col-resize-handle" class="resize-handle resize-handle--col" tabindex="0"></div>
    <section id="lean-column">
      <div id="lean-editor"></div>
      <div id="row-resize-handle" class="resize-handle resize-handle--row" tabindex="0"></div>
      <div id="tactic-state-panel"></div>
    </section>
  </div>
</body></html>`);
  global.window   = dom.window;
  global.document = dom.window.document;
  // Provide getComputedStyle — JSDOM doesn't evaluate CSS, so stub the CSS variable reads.
  global.getComputedStyle = (el) => ({
    getPropertyValue: (prop) => {
      if (prop === "--col-split") return "300";
      if (prop === "--tactic-h") return "200";
      return "";
    },
  });
  return dom;
}

/** Fire a mouse event on target with given clientX/clientY. */
function fire(target, type, coords = {}) {
  const evt = new window.MouseEvent(type, {
    bubbles: true, cancelable: true,
    clientX: coords.clientX ?? 0,
    clientY: coords.clientY ?? 0,
  });
  target.dispatchEvent(evt);
  return evt;
}

/** Fire a keyboard event on target. */
function fireKey(target, key) {
  const evt = new window.KeyboardEvent("keydown", {
    bubbles: true, cancelable: true, key,
  });
  target.dispatchEvent(evt);
}

describe("resize-handles", () => {
  let initResizeHandles;

  beforeEach(async () => {
    const dom = createDOM();

    // Give #main-columns a mock bounding rect
    dom.window.document.getElementById("main-columns").getBoundingClientRect = () => ({
      left: 0, right: 800, width: 800, top: 0, bottom: 600,
    });

    // Give #lean-column a mock bounding rect
    dom.window.document.getElementById("lean-column").getBoundingClientRect = () => ({
      left: 400, right: 800, width: 400, top: 0, bottom: 600, height: 600,
    });

    const mod = await import("../../src/resize-handles.js?t=" + Date.now());
    initResizeHandles = mod.initResizeHandles;
    initResizeHandles();
  });

  // ── Column handle ─────────────────────────────────────────────────────

  it("col handle sets --col-split on drag", () => {
    const handle = document.getElementById("col-resize-handle");
    fire(handle, "mousedown", { clientX: 300 });
    fire(document, "mousemove", { clientX: 350 });
    fire(document, "mouseup");
    const val = document.documentElement.style.getPropertyValue("--col-split");
    expect(val).toBe("350px");
  });

  it("col handle clamps to COL_MIN_PX on left", () => {
    const handle = document.getElementById("col-resize-handle");
    fire(handle, "mousedown", { clientX: 300 });
    fire(document, "mousemove", { clientX: 10 }); // below 160px min
    fire(document, "mouseup");
    const val = document.documentElement.style.getPropertyValue("--col-split");
    expect(val).toBe("160px");
  });

  it("col handle clamps to max on right", () => {
    const handle = document.getElementById("col-resize-handle");
    fire(handle, "mousedown", { clientX: 300 });
    fire(document, "mousemove", { clientX: 790 }); // above 800-160-6 = 634px max
    fire(document, "mouseup");
    const val = document.documentElement.style.getPropertyValue("--col-split");
    expect(val).toBe("634px");
  });

  it("col handle does not drag after mouseup", () => {
    const handle = document.getElementById("col-resize-handle");
    fire(handle, "mousedown", { clientX: 300 });
    fire(document, "mouseup");
    fire(document, "mousemove", { clientX: 500 });
    // Should not have been updated
    const val = document.documentElement.style.getPropertyValue("--col-split");
    expect(val).toBe("");
  });

  it("col handle responds to ArrowRight key", () => {
    const handle = document.getElementById("col-resize-handle");
    fireKey(handle, "ArrowRight");
    const val = document.documentElement.style.getPropertyValue("--col-split");
    // 300 (stub) + 20 = 320
    expect(val).toBe("320px");
  });

  it("col handle responds to ArrowLeft key", () => {
    const handle = document.getElementById("col-resize-handle");
    fireKey(handle, "ArrowLeft");
    const val = document.documentElement.style.getPropertyValue("--col-split");
    // 300 (stub) - 20 = 280
    expect(val).toBe("280px");
  });

  // ── Row handle ────────────────────────────────────────────────────────

  it("row handle sets --tactic-h on drag", () => {
    const handle = document.getElementById("row-resize-handle");
    // lean-column bottom = 600, clientY = 400 → rawBottom = 200
    fire(handle, "mousedown", { clientY: 400 });
    fire(document, "mousemove", { clientY: 400 });
    fire(document, "mouseup");
    const val = document.documentElement.style.getPropertyValue("--tactic-h");
    expect(val).toBe("200px");
  });

  it("row handle clamps to ROW_MIN_PX at bottom", () => {
    const handle = document.getElementById("row-resize-handle");
    fire(handle, "mousedown", { clientY: 400 });
    fire(document, "mousemove", { clientY: 590 }); // rawBottom = 10, below 80px min
    fire(document, "mouseup");
    const val = document.documentElement.style.getPropertyValue("--tactic-h");
    expect(val).toBe("80px");
  });

  it("row handle responds to ArrowUp key", () => {
    const handle = document.getElementById("row-resize-handle");
    fireKey(handle, "ArrowUp");
    // 200 (stub) + 20 = 220
    const val = document.documentElement.style.getPropertyValue("--tactic-h");
    expect(val).toBe("220px");
  });

  it("row handle responds to ArrowDown key", () => {
    const handle = document.getElementById("row-resize-handle");
    fireKey(handle, "ArrowDown");
    // 200 (stub) - 20 = 180
    const val = document.documentElement.style.getPropertyValue("--tactic-h");
    expect(val).toBe("180px");
  });
});
