/**
 * lsp-events.js — All Tauri event listeners for LSP state.
 *
 * Derives the LSP badge state from both lsp-status and lsp-diagnostics events,
 * dispatches diagnostic/semantic-token decorations to the editor, and updates
 * the tactic state panel on cursor changes.
 *
 * Exports:
 *   initLspEvents(view)
 */

import { listen } from "@tauri-apps/api/event";
import {
  setDiagnostics,
  setSemanticTokens,
  buildDiagnosticDecorations,
  buildSemanticTokenDecorations,
} from "./editor.js";

// ── Badge state ───────────────────────────────────────────────────────────

let lspConnected = false;
let errorCount   = 0;

function updateBadge() {
  const badge = document.getElementById("lsp-badge");
  if (!badge) return;

  // Remove all state classes
  badge.className = "lsp-badge";

  if (!lspConnected) {
    badge.classList.add("lsp-badge--disconnected");
    badge.textContent = "Disconnected";
    badge.setAttribute("aria-label", "LSP status: Disconnected");
    return;
  }

  if (errorCount > 0) {
    badge.classList.add("lsp-badge--error");
    badge.textContent = `${errorCount} error${errorCount === 1 ? "" : "s"}`;
    badge.setAttribute("aria-label", `LSP status: ${errorCount} error${errorCount === 1 ? "" : "s"}`);
  } else {
    badge.classList.add("lsp-badge--ok");
    badge.textContent = "Type-checked";
    badge.setAttribute("aria-label", "LSP status: Type-checked");
  }
}

function setChecking() {
  const badge = document.getElementById("lsp-badge");
  if (!badge) return;
  badge.className = "lsp-badge lsp-badge--checking";
  badge.textContent = "Checking";
  badge.setAttribute("aria-label", "LSP status: Checking");
}

// ── Init ──────────────────────────────────────────────────────────────────

/**
 * Wire up all Tauri LSP event listeners.
 *
 * @param {import("@codemirror/view").EditorView} view
 */
export async function initLspEvents(view) {
  // LSP connection state changes
  await listen("lsp-status", (event) => {
    const { state, message } = event.payload;
    if (state === "connected") {
      lspConnected = true;
      errorCount = 0;
      updateBadge();
    } else if (state === "error") {
      lspConnected = false;
      updateBadge();
    } else {
      // Intermediate state (initializing...)
      setChecking();
    }
    console.debug("[LSP status]", state, message);
  });

  // Diagnostics (errors/warnings from Lean LSP)
  await listen("lsp-diagnostics", (event) => {
    const diagnostics = event.payload;
    const doc = view.state.doc;
    const decoSet = buildDiagnosticDecorations(diagnostics, doc);
    view.dispatch({ effects: setDiagnostics.of(decoSet) });

    // Update error count for badge
    errorCount = diagnostics.filter(d => d.severity === 1).length;
    // Mark as "checking complete" — diagnostics arriving means LSP responded
    if (lspConnected) {
      updateBadge();
    } else {
      // Diagnostics can arrive before status=connected in some LSP impls
      setChecking();
    }
  });

  // Semantic tokens (syntax highlighting from LSP)
  await listen("lsp-semantic-tokens", (event) => {
    const tokens = event.payload;
    const doc = view.state.doc;
    const decoSet = buildSemanticTokenDecorations(tokens, doc);
    view.dispatch({ effects: setSemanticTokens.of(decoSet) });
  });

  // Setup progress events (forwarded from main.js listeners, handled here for badge)
  await listen("setup-progress", (event) => {
    const { phase } = event.payload;
    if (phase === "ready") {
      setChecking();
    }
  });
}
