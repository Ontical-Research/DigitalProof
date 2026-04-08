import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { syntaxHighlighting, HighlightStyle } from "@codemirror/language";
import { lintGutter } from "@codemirror/lint";
import { tags } from "@lezer/highlight";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// ── Syntax highlighting theme (Catppuccin Mocha-ish) ──────────────────

const highlightColors = HighlightStyle.define([
  { tag: tags.keyword,        color: "#cba6f7" },  // mauve
  { tag: tags.name,           color: "#cdd6f4" },  // text
  { tag: tags.typeName,       color: "#f9e2af" },  // yellow
  { tag: tags.propertyName,   color: "#89b4fa" },  // blue
  { tag: tags.string,         color: "#a6e3a1" },  // green
  { tag: tags.number,         color: "#fab387" },  // peach
  { tag: tags.bool,           color: "#fab387" },
  { tag: tags.operator,       color: "#89dceb" },  // sky
  { tag: tags.comment,        color: "#6c7086", fontStyle: "italic" },
  { tag: tags.function(tags.variableName), color: "#89b4fa" },
  { tag: tags.definition(tags.variableName), color: "#cdd6f4" },
]);

// ── Diagnostics state ─────────────────────────────────────────────────

import { StateField, StateEffect } from "@codemirror/state";
import { Decoration } from "@codemirror/view";

const setDiagnostics = StateEffect.define();

const diagnosticsField = StateField.define({
  create() { return Decoration.none; },
  update(decorations, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDiagnostics)) {
        return effect.value;
      }
    }
    return decorations.map(tr.changes);
  },
  provide: f => EditorView.decorations.from(f),
});

// ── Semantic tokens state ─────────────────────────────────────────────

const setSemanticTokens = StateEffect.define();

const semanticTokensField = StateField.define({
  create() { return Decoration.none; },
  update(decorations, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setSemanticTokens)) {
        return effect.value;
      }
    }
    return decorations.map(tr.changes);
  },
  provide: f => EditorView.decorations.from(f),
});

// ── Semantic token type → CSS class mapping ───────────────────────────

const SEMANTIC_TOKEN_CLASSES = {
  keyword:   "cmt-keyword",
  type:      "cmt-typeName",
  function:  "cmt-propertyName",
  variable:  "cmt-variableName",
  string:    "cmt-string",
  number:    "cmt-number",
  comment:   "cmt-comment",
  operator:  "cmt-operator",
  namespace: "cmt-typeName",
  property:  "cmt-propertyName",
  parameter: "cmt-variableName",
};

// ── Build the editor ──────────────────────────────────────────────────

const initialDoc = `-- Welcome to DigitalProof
-- A configurable LSP-powered editor

-- Waiting for LSP connection...
`;

let view;
let debounceTimer = null;
const DEBOUNCE_MS = 300;

const state = EditorState.create({
  doc: initialDoc,
  extensions: [
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    history(),
    lintGutter(),
    diagnosticsField,
    semanticTokensField,
    syntaxHighlighting(highlightColors),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        onDocChanged(update.state.doc.toString());
      }
      if (update.selectionSet) {
        updateCursorPosition(update.state);
      }
    }),
    EditorView.theme({
      "&": { height: "100%" },
      ".cm-scroller": { overflow: "auto" },
    }),
  ],
});

view = new EditorView({
  state,
  parent: document.getElementById("editor"),
});

// ── Document change → Rust backend ────────────────────────────────────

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

// ── Cursor position display ───────────────────────────────────────────

function updateCursorPosition(state) {
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  const col = pos - line.from;
  document.getElementById("cursor-pos").textContent =
    `Ln ${line.number}, Col ${col + 1}`;
}

// ── Listen for diagnostics from Rust ──────────────────────────────────

listen("lsp-diagnostics", (event) => {
  const diagnostics = event.payload;
  const doc = view.state.doc;
  const decorations = [];

  for (const diag of diagnostics) {
    const from = lineColToPos(doc, diag.start_line, diag.start_col);
    const to = lineColToPos(doc, diag.end_line, diag.end_col);
    if (from !== null && to !== null && from < to) {
      const cls = diag.severity === 1 ? "cm-lintRange-error" : "cm-lintRange-warning";
      decorations.push(Decoration.mark({ class: cls }).range(from, to));
    }
  }

  decorations.sort((a, b) => a.from - b.from || a.to - b.to);

  view.dispatch({
    effects: setDiagnostics.of(Decoration.set(decorations)),
  });
});

// ── Listen for semantic tokens from Rust ──────────────────────────────

listen("lsp-semantic-tokens", (event) => {
  const tokens = event.payload;
  const doc = view.state.doc;
  const decorations = [];

  for (const tok of tokens) {
    const from = lineColToPos(doc, tok.line, tok.col);
    if (from !== null) {
      const to = from + tok.length;
      const cls = SEMANTIC_TOKEN_CLASSES[tok.token_type] || "cmt-variableName";
      if (to <= doc.length) {
        decorations.push(Decoration.mark({ class: cls }).range(from, to));
      }
    }
  }

  decorations.sort((a, b) => a.from - b.from || a.to - b.to);

  view.dispatch({
    effects: setSemanticTokens.of(Decoration.set(decorations)),
  });
});

// ── Listen for LSP status changes ─────────────────────────────────────

listen("lsp-status", (event) => {
  const statusEl = document.getElementById("lsp-status");
  const { state, message } = event.payload;
  statusEl.textContent = `LSP: ${message}`;
  statusEl.className = state; // "connected", "error", or ""
});

// ── Helpers ────────────────────────────────────────────────────────────

function lineColToPos(doc, line, col) {
  if (line < 1 || line > doc.lines) return null;
  const lineObj = doc.line(line);
  const pos = lineObj.from + col;
  return pos <= lineObj.to ? pos : lineObj.to;
}

// ── Initialize LSP connection ─────────────────────────────────────────

async function initLsp() {
  try {
    await invoke("start_lsp");
  } catch (e) {
    console.error("Failed to start LSP:", e);
    const statusEl = document.getElementById("lsp-status");
    statusEl.textContent = `LSP: ${e}`;
    statusEl.className = "error";
  }
}

// ── Setup overlay ─────────────────────────────────────────────────────

function showEditor() {
  document.getElementById("setup-overlay").style.display = "none";
  document.getElementById("editor").style.display = "";
  document.getElementById("status-bar").style.display = "";
}

function showSetupOverlay() {
  document.getElementById("setup-overlay").style.display = "";
  document.getElementById("editor").style.display = "none";
  document.getElementById("status-bar").style.display = "none";
}

function updateSetupUI(phase, message, progress_pct) {
  const label = document.getElementById("setup-phase-label");
  const fill = document.getElementById("setup-progress-fill");
  const log = document.getElementById("setup-log");

  label.textContent = message;
  fill.style.width = `${progress_pct}%`;

  // Append to log (keep last 200 lines)
  const lines = log.textContent.split("\n");
  lines.push(message);
  if (lines.length > 200) lines.splice(0, lines.length - 200);
  log.textContent = lines.join("\n");
  log.scrollTop = log.scrollHeight;
}

function showSetupError(message) {
  document.getElementById("setup-phase-label").textContent = `Error: ${message}`;
  document.getElementById("setup-phase-label").classList.add("setup-error");
}

listen("setup-progress", (event) => {
  const { phase, message, progress_pct } = event.payload;
  updateSetupUI(phase, message, progress_pct);
  if (phase === "ready") {
    showEditor();
    initLsp();
  } else if (phase === "error") {
    showSetupError(message);
  }
});

// ── Startup ───────────────────────────────────────────────────────────

async function startup() {
  try {
    const status = await invoke("get_setup_status");
    if (status.complete) {
      showEditor();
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
