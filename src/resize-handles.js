/**
 * resize-handles.js — Draggable resize handles for the two-panel splits.
 *
 * Handles:
 *   - #col-resize-handle: adjusts the prose ↔ lean column split
 *   - #row-resize-handle: adjusts the lean editor ↔ tactic state split
 *
 * Exports:
 *   initResizeHandles()
 */

const COL_MIN_PX     = 160;
const ROW_MIN_PX     = 80;
const HANDLE_SIZE_PX = 6;

// ── Public API ────────────────────────────────────────────────────────────

export function initResizeHandles() {
  initColHandle();
  initRowHandle();
}

// ── Column (prose ↔ lean) ─────────────────────────────────────────────────

function initColHandle() {
  const handle    = document.getElementById("col-resize-handle");
  const container = document.getElementById("main-columns");

  let dragging = false;
  let containerRect = null;

  handle.addEventListener("mousedown", (e) => {
    dragging = true;
    containerRect = container.getBoundingClientRect();
    handle.classList.add("resize-handle--dragging");
    e.preventDefault();
  });

  document.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const rawLeft   = e.clientX - containerRect.left;
    const max       = containerRect.width - COL_MIN_PX - HANDLE_SIZE_PX;
    const clamped   = Math.max(COL_MIN_PX, Math.min(rawLeft, max));
    document.documentElement.style.setProperty("--col-split", `${clamped}px`);
  });

  document.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    containerRect = null;
    handle.classList.remove("resize-handle--dragging");
  });

  handle.addEventListener("keydown", (e) => {
    const delta = e.key === "ArrowLeft" ? -20 : e.key === "ArrowRight" ? 20 : 0;
    if (!delta) return;
    e.preventDefault();
    const rect    = container.getBoundingClientRect();
    const current = parseFloat(getComputedStyle(document.documentElement)
      .getPropertyValue("--col-split")) || rect.width / 2;
    const next = Math.max(COL_MIN_PX, Math.min(current + delta, rect.width - COL_MIN_PX - HANDLE_SIZE_PX));
    document.documentElement.style.setProperty("--col-split", `${next}px`);
  });
}

// ── Row (lean editor ↔ tactic state) ─────────────────────────────────────

function initRowHandle() {
  const handle    = document.getElementById("row-resize-handle");
  const container = document.getElementById("lean-column");

  let dragging = false;
  let containerRect = null;

  handle.addEventListener("mousedown", (e) => {
    dragging = true;
    containerRect = container.getBoundingClientRect();
    handle.classList.add("resize-handle--dragging");
    e.preventDefault();
  });

  document.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const rawBottom = containerRect.bottom - e.clientY;
    const max       = containerRect.height - ROW_MIN_PX - HANDLE_SIZE_PX;
    const clamped   = Math.max(ROW_MIN_PX, Math.min(rawBottom, max));
    document.documentElement.style.setProperty("--tactic-h", `${clamped}px`);
  });

  document.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    containerRect = null;
    handle.classList.remove("resize-handle--dragging");
  });

  handle.addEventListener("keydown", (e) => {
    const delta = e.key === "ArrowUp" ? 20 : e.key === "ArrowDown" ? -20 : 0;
    if (!delta) return;
    e.preventDefault();
    const rect    = container.getBoundingClientRect();
    const current = parseFloat(getComputedStyle(document.documentElement)
      .getPropertyValue("--tactic-h")) || 200;
    const next = Math.max(ROW_MIN_PX, Math.min(current + delta, rect.height - ROW_MIN_PX - HANDLE_SIZE_PX));
    document.documentElement.style.setProperty("--tactic-h", `${next}px`);
  });
}
