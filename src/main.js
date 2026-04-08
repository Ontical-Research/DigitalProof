/**
 * main.js — Application entry point and orchestrator.
 *
 * Responsibilities:
 *   1. Show/hide setup overlay vs main app
 *   2. Run Lean/Mathlib setup if needed
 *   3. Create the CodeMirror editor
 *   4. Wire LSP events
 *   5. Start LSP connection
 *   6. Initialize prose panel, cross-highlight, popover
 *   7. Handle Sync Folds button
 *   8. Handle tactic cursor callbacks
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { foldEffect, unfoldEffect, foldable } from "@codemirror/language";
import { createEditor, setTacticCursorChangeCallback, setSelectionChangeCallback } from "./editor.js";
import { initLspEvents } from "./lsp-events.js";
import { initCrossHighlight, syncFoldsToLean } from "./cross-highlight.js";
import { initPopover } from "./popover.js";
import { initResizeHandles } from "./resize-handles.js";
import {
  setInScope,
  proseMap,
  toggleProseBlockFold,
  getCollapsedLeanRanges,
} from "./prose.js";
import { initTacticPanel, fetchTacticState, clearTacticState } from "./tactic-state.js";

// ── State ─────────────────────────────────────────────────────────────────

let editorView = null;
let debounceTimer = null;
const DEBOUNCE_MS = 300;

// ── Setup overlay ─────────────────────────────────────────────────────────

function showApp() {
  document.getElementById("setup-overlay").style.display = "none";
  document.getElementById("app").style.display = "";
}

function showSetupOverlay() {
  document.getElementById("setup-overlay").style.display = "";
  document.getElementById("app").style.display = "none";
}

function updateSetupUI(message, progress_pct) {
  const label = document.getElementById("setup-phase-label");
  const fill  = document.getElementById("setup-progress-fill");
  const log   = document.getElementById("setup-log");

  label.textContent  = message;
  fill.style.width   = `${progress_pct}%`;

  const lines = log.textContent.split("\n");
  lines.push(message);
  if (lines.length > 200) lines.splice(0, lines.length - 200);
  log.textContent = lines.join("\n");
  log.scrollTop = log.scrollHeight;
}

function showSetupError(message) {
  const label = document.getElementById("setup-phase-label");
  label.textContent = `Error: ${message}`;
  label.classList.add("setup-error");
}

// ── Editor + app init ─────────────────────────────────────────────────────

function initApp() {
  // Create the CodeMirror editor
  const editorEl = document.getElementById("lean-editor");
  editorView = createEditor(
    editorEl,
    onDocChanged,
    onCursorPos,
  );

  // Tactic cursor: update scope brackets and fetch tactic state
  setTacticCursorChangeCallback((lineOrNull) => {
    setInScope(lineOrNull);
    fetchTacticState(lineOrNull);
    if (lineOrNull === null) {
      clearTacticState();
    }
  });

  // Selection layer: could drive prose highlight in future
  setSelectionChangeCallback((_range) => { /* extensible */ });

  // Cross-highlight: bidirectional lean ↔ prose
  initCrossHighlight(editorView);

  // Popover
  initPopover();
  initTacticPanel();

  // Resize handles
  initResizeHandles();

  // Sync Folds button
  document.getElementById("sync-folds-btn").addEventListener("click", () => {
    try {
      syncFoldsToLean(proseMap, { foldEffect, unfoldEffect, foldable });
    } catch (e) {
      console.error("Sync Folds failed:", e);
    }
  });
}

// ── Document change → Rust backend ───────────────────────────────────────

function onDocChanged(content) {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(async () => {
    try {
      await invoke("document_changed", { content });
    } catch (e) {
      console.error("IPC document_changed failed:", e);
    }
  }, DEBOUNCE_MS);
}

// ── Cursor position (informational only — no status bar in new UI) ────────

function onCursorPos({ line, col }) {
  // Can expose this in the header or a tooltip in future iterations
}

// ── LSP init ──────────────────────────────────────────────────────────────

async function initLsp() {
  const badge = document.getElementById("lsp-badge");
  if (badge) {
    badge.className = "lsp-badge lsp-badge--checking";
    badge.textContent = "Checking";
  }

  try {
    await invoke("start_lsp");
  } catch (e) {
    console.error("Failed to start LSP:", e);
    if (badge) {
      badge.className = "lsp-badge lsp-badge--disconnected";
      badge.textContent = "Disconnected";
    }
  }
}

// ── Setup event listener ──────────────────────────────────────────────────

async function listenSetup() {
  await listen("setup-progress", (event) => {
    const { phase, message, progress_pct } = event.payload;
    updateSetupUI(message, progress_pct);
    if (phase === "ready") {
      showApp();
      initApp();
      initLspEvents(editorView).then(() => initLsp());
    } else if (phase === "error") {
      showSetupError(message);
    }
  });
}

// ── Startup ───────────────────────────────────────────────────────────────

async function startup() {
  await listenSetup();

  try {
    const status = await invoke("get_setup_status");
    if (status.complete) {
      showApp();
      initApp();
      await initLspEvents(editorView);
      await initLsp();
    } else {
      showSetupOverlay();
      await invoke("start_setup");
    }
  } catch (e) {
    console.error("Startup failed:", e);
    showSetupError(String(e));
  }
}

startup();
