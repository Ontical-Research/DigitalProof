/**
 * editor.js — CodeMirror 6 editor factory for the Lean code panel.
 *
 * Exports:
 *   createEditor(parentEl)  → EditorView
 *   setDiagnostics          → StateEffect
 *   setSemanticTokens       → StateEffect
 *   setTacticCursor         → StateEffect (line: number | null)
 *   setSelectionLayer       → StateEffect (DecorationSet)
 *   setCrossHighlight       → StateEffect (DecorationSet)
 *   getTacticCursorLine(view) → number | null
 */

import {
  EditorState,
  StateField,
  StateEffect,
  RangeSet,
} from "@codemirror/state";
import {
  EditorView,
  GutterMarker,
  gutter,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  Decoration,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
} from "@codemirror/commands";
import {
  syntaxHighlighting,
  HighlightStyle,
  foldGutter,
  foldState,
  foldEffect,
  unfoldEffect,
  foldable,
  syntaxTree,
} from "@codemirror/language";
import { lintGutter } from "@codemirror/lint";
import { tags } from "@lezer/highlight";

// ── Highlight style (Catppuccin Mocha) ──────────────────────────────────

const highlightColors = HighlightStyle.define([
  { tag: tags.keyword,        color: "#cba6f7" },
  { tag: tags.name,           color: "#cdd6f4" },
  { tag: tags.typeName,       color: "#f9e2af" },
  { tag: tags.propertyName,   color: "#89b4fa" },
  { tag: tags.string,         color: "#a6e3a1" },
  { tag: tags.number,         color: "#fab387" },
  { tag: tags.bool,           color: "#fab387" },
  { tag: tags.operator,       color: "#89dceb" },
  { tag: tags.comment,        color: "#6c7086", fontStyle: "italic" },
  { tag: tags.function(tags.variableName), color: "#89b4fa" },
  { tag: tags.definition(tags.variableName), color: "#cdd6f4" },
]);

// ── State effects & fields ───────────────────────────────────────────────

export const setDiagnostics = StateEffect.define();
export const setSemanticTokens = StateEffect.define();
export const setTacticCursor = StateEffect.define();   // payload: number | null
export const setSelectionLayer = StateEffect.define(); // payload: DecorationSet
export const setCrossHighlight = StateEffect.define(); // payload: DecorationSet

function makeDecorationField(effect) {
  return StateField.define({
    create() { return Decoration.none; },
    update(decs, tr) {
      for (const e of tr.effects) {
        if (e.is(effect)) return e.value;
      }
      return decs.map(tr.changes);
    },
    provide: f => EditorView.decorations.from(f),
  });
}

const diagnosticsField     = makeDecorationField(setDiagnostics);
const semanticTokensField  = makeDecorationField(setSemanticTokens);
const selectionLayerField  = makeDecorationField(setSelectionLayer);
const crossHighlightField  = makeDecorationField(setCrossHighlight);

/** StateField holding the tactic-cursor line (1-based) or null. */
const tacticCursorField = StateField.define({
  create() { return null; },
  update(line, tr) {
    for (const e of tr.effects) {
      if (e.is(setTacticCursor)) return e.value;
    }
    return line;
  },
});

// ── Semantic token type → CSS class ─────────────────────────────────────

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

export function buildSemanticTokenDecorations(tokens, doc) {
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
  return Decoration.set(decorations);
}

export function buildDiagnosticDecorations(diagnostics, doc) {
  const decorations = [];
  for (const diag of diagnostics) {
    const from = lineColToPos(doc, diag.start_line, diag.start_col);
    const to   = lineColToPos(doc, diag.end_line,   diag.end_col);
    if (from !== null && to !== null && from < to) {
      const cls = diag.severity === 1 ? "cm-lintRange-error" : "cm-lintRange-warning";
      decorations.push(Decoration.mark({ class: cls }).range(from, to));
    }
  }
  decorations.sort((a, b) => a.from - b.from || a.to - b.to);
  return Decoration.set(decorations);
}

// ── Tactic cursor gutter ─────────────────────────────────────────────────

class TacticDotMarker extends GutterMarker {
  toDOM() {
    const span = document.createElement("span");
    span.className = "tactic-dot";
    span.setAttribute("aria-label", "Tactic cursor");
    span.setAttribute("role", "img");
    return span;
  }
}

const tacticDot = new TacticDotMarker();

/**
 * Callback invoked when the tactic cursor is set or cleared.
 * Set from the outside after createEditor().
 */
export let onTacticCursorChange = (_lineOrNull) => {};
export function setTacticCursorChangeCallback(fn) { onTacticCursorChange = fn; }

const tacticGutter = gutter({
  class: "cm-tactic-gutter",
  markers(view) {
    const line = view.state.field(tacticCursorField);
    if (line === null || line < 1 || line > view.state.doc.lines) return RangeSet.empty;
    try {
      const pos = view.state.doc.line(line).from;
      return RangeSet.of([tacticDot.range(pos)]);
    } catch {
      return RangeSet.empty;
    }
  },
  domEventHandlers: {
    click(view, lineBlock) {
      const clickedLineNum = view.state.doc.lineAt(lineBlock.from).number;
      const current = view.state.field(tacticCursorField);
      const next = current === clickedLineNum ? null : clickedLineNum;
      view.dispatch({ effects: setTacticCursor.of(next) });
      onTacticCursorChange(next);
      return true;
    },
  },
});

// ── Selection layer (purple AST node selection) ──────────────────────────

/**
 * Word-based selection expansion:
 *   - Click word → select word
 *   - Click selected word again → select line
 *   - Click selected line again → select block (paragraph)
 * Escape: clear selection layer
 */
let selectionExpansionLevel = null; // null | 'word' | 'line' | 'block'
let selectionRange = null;          // {from, to} | null
export let onSelectionChange = (_range) => {};
export function setSelectionChangeCallback(fn) { onSelectionChange = fn; }

export function handleProseLeanClick(view, pos) {
  const doc = view.state.doc;

  if (selectionRange && pos >= selectionRange.from && pos <= selectionRange.to) {
    // Expand selection
    switch (selectionExpansionLevel) {
      case "word":  expandToLine(view, pos);  break;
      case "line":  expandToBlock(view, pos); break;
      default:      clearSelectionLayer(view); break;
    }
  } else {
    // New selection at word level
    expandToWord(view, pos);
  }
}

function expandToWord(view, pos) {
  const doc = view.state.doc;
  const line = doc.lineAt(pos);
  const text = line.text;
  const offset = pos - line.from;

  // Find word boundaries
  let start = offset;
  let end = offset;
  while (start > 0 && /\w/.test(text[start - 1])) start--;
  while (end < text.length && /\w/.test(text[end])) end++;

  const from = line.from + start;
  const to   = line.from + end;
  if (from === to) {
    // Clicked whitespace/punctuation — select the character
    applySelectionLayer(view, pos, pos + 1, "word");
  } else {
    applySelectionLayer(view, from, to, "word");
  }
}

function expandToLine(view, pos) {
  const line = view.state.doc.lineAt(pos);
  applySelectionLayer(view, line.from, line.to, "line");
}

function expandToBlock(view, pos) {
  const doc = view.state.doc;
  const lineNum = doc.lineAt(pos).number;
  let start = lineNum;
  let end   = lineNum;

  // Scan backward to find blank line (block start)
  while (start > 1 && doc.line(start - 1).text.trim() !== "") start--;
  // Scan forward to find blank line (block end)
  while (end < doc.lines && doc.line(end + 1).text.trim() !== "") end++;

  const from = doc.line(start).from;
  const to   = doc.line(end).to;
  applySelectionLayer(view, from, to, "block");
}

function applySelectionLayer(view, from, to, level) {
  selectionExpansionLevel = level;
  selectionRange = { from, to };
  const mark = Decoration.mark({ class: "cm-selection-layer" });
  view.dispatch({ effects: setSelectionLayer.of(Decoration.set([mark.range(from, to)])) });
  onSelectionChange({ from, to, level });
}

export function clearSelectionLayer(view) {
  selectionExpansionLevel = null;
  selectionRange = null;
  view.dispatch({ effects: setSelectionLayer.of(Decoration.none) });
  onSelectionChange(null);
}

// ── Helper: line/col → character position ───────────────────────────────

export function lineColToPos(doc, line, col) {
  if (line < 1 || line > doc.lines) return null;
  const lineObj = doc.line(line);
  const pos = lineObj.from + col;
  return pos <= lineObj.to ? pos : lineObj.to;
}

// ── Editor factory ───────────────────────────────────────────────────────

/**
 * @param {HTMLElement} parentEl - DOM element to mount the editor into
 * @param {function} onDocChanged - called with (content: string) on changes
 * @param {function} onCursorPos - called with ({line, col}) on selection change
 * @returns {EditorView}
 */
export function createEditor(parentEl, onDocChanged, onCursorPos) {
  const initialDoc = "";

  const state = EditorState.create({
    doc: initialDoc,
    extensions: [
      lineNumbers(),
      foldGutter(),
      tacticGutter,
      lintGutter(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      history(),
      diagnosticsField,
      semanticTokensField,
      selectionLayerField,
      crossHighlightField,
      tacticCursorField,
      syntaxHighlighting(highlightColors),
      keymap.of([
        ...defaultKeymap,
        ...historyKeymap,
        {
          key: "Escape",
          run(view) {
            if (selectionRange !== null) {
              clearSelectionLayer(view);
              return true;
            }
            return false;
          },
        },
        {
          key: "Alt-ArrowUp",
          run(view) {
            if (selectionRange) {
              const pos = selectionRange.from;
              switch (selectionExpansionLevel) {
                case "word": expandToLine(view, pos); break;
                case "line": expandToBlock(view, pos); break;
              }
              return true;
            }
            return false;
          },
        },
        {
          key: "Alt-ArrowDown",
          run(view) {
            if (selectionRange && selectionExpansionLevel !== "word") {
              expandToWord(view, selectionRange.from);
              return true;
            }
            return false;
          },
        },
        {
          key: "/",
          run(view) {
            if (selectionRange !== null) {
              // "/" with active selection opens popover
              document.dispatchEvent(new CustomEvent("digitalproof:open-popover", {
                detail: { trigger: "slash" },
              }));
              return true;
            }
            return false;
          },
        },
      ]),
      EditorView.domEventHandlers({
        click(event, view) {
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (pos !== null) {
            handleProseLeanClick(view, pos);
          }
          return false; // don't prevent default (cursor movement still works)
        },
        contextmenu(event, view) {
          event.preventDefault();
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          document.dispatchEvent(new CustomEvent("digitalproof:open-popover", {
            detail: { trigger: "contextmenu", x: event.clientX, y: event.clientY, pos },
          }));
          return true;
        },
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          onDocChanged(update.state.doc.toString());
        }
        if (update.selectionSet) {
          const pos = update.state.selection.main.head;
          const line = update.state.doc.lineAt(pos);
          const col = pos - line.from;
          onCursorPos({ line: line.number, col: col + 1 });
          // Emit lean-cursor event for cross-highlight
          document.dispatchEvent(new CustomEvent("digitalproof:lean-cursor", {
            detail: { line: line.number, col: col + 1 },
          }));
        }
      }),
      EditorView.theme({
        "&": { height: "100%" },
        ".cm-scroller": { overflow: "auto" },
      }),
    ],
  });

  return new EditorView({ state, parent: parentEl });
}

// ── Public accessor ──────────────────────────────────────────────────────

export function getTacticCursorLine(view) {
  return view.state.field(tacticCursorField);
}
