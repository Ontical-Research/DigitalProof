/**
 * cross-highlight.js — Bidirectional cross-highlight between prose and Lean.
 *
 * Listens for:
 *   digitalproof:prose-selected    → highlight Lean lines
 *   digitalproof:lean-cursor       → highlight prose blocks
 *
 * Depends on:
 *   editor.js  (setCrossHighlight, lineColToPos, EditorView)
 *   prose.js   (setProseHighlight, clearProseHighlights)
 */

import { Decoration, EditorView } from "@codemirror/view";
import { setCrossHighlight, lineColToPos } from "./editor.js";
import { setProseHighlight, clearProseHighlights } from "./prose.js";

let editorView = null; // set via init()

/**
 * Initialise cross-highlighting with the EditorView instance.
 * Must be called once after the editor is created.
 *
 * @param {import("@codemirror/view").EditorView} view
 */
export function initCrossHighlight(view) {
  editorView = view;

  // Prose block selected → highlight corresponding lean lines
  document.addEventListener("digitalproof:prose-selected", (e) => {
    if (!editorView) return;
    if (!e.detail) {
      // Selection cleared
      editorView.dispatch({ effects: setCrossHighlight.of(Decoration.none) });
      return;
    }
    const { leanFrom, leanTo } = e.detail;
    highlightLeanLines(leanFrom, leanTo);
  });

  // Lean cursor moved → highlight overlapping prose blocks
  document.addEventListener("digitalproof:lean-cursor", (e) => {
    const { line } = e.detail;
    setProseHighlight(line, line);
  });
}

/**
 * Apply a green cross-highlight decoration over lean lines [fromLine, toLine].
 *
 * @param {number} fromLine - 1-based
 * @param {number} toLine   - 1-based
 */
function highlightLeanLines(fromLine, toLine) {
  if (!editorView) return;
  const doc = editorView.state.doc;

  if (fromLine < 1 || toLine > doc.lines || fromLine > toLine) {
    editorView.dispatch({ effects: setCrossHighlight.of(Decoration.none) });
    return;
  }

  const from = doc.line(fromLine).from;
  const to   = doc.line(Math.min(toLine, doc.lines)).to;
  const mark = Decoration.mark({ class: "cm-cross-highlight" });
  const decoSet = Decoration.set([mark.range(from, to)]);
  editorView.dispatch({ effects: setCrossHighlight.of(decoSet) });

  // Scroll to the highlighted range
  try {
    editorView.dispatch({
      effects: EditorView.scrollIntoView(from, { y: "nearest" }),
    });
  } catch {
    // scrollIntoView not critical
  }
}

/**
 * Sync Folds: mirror prose fold states to the Lean editor.
 * For each prose block that is collapsed, fold the corresponding Lean range.
 *
 * @param {import("./prose.js").proseMap} proseMapRef
 * @param {import("@codemirror/language")} langModule
 */
export function syncFoldsToLean(proseMapRef, langModule) {
  if (!editorView) return;
  const { foldEffect, unfoldEffect, foldable } = langModule;
  const doc = editorView.state.doc;
  const effects = [];

  for (const entry of proseMapRef) {
    if (entry.leanFrom < 1 || entry.leanTo > doc.lines) continue;
    const from = doc.line(entry.leanFrom).from;
    const to   = doc.line(Math.min(entry.leanTo, doc.lines)).to;

    if (entry.collapsed) {
      // Try to fold using foldable range detection, fallback to explicit range
      const range = foldable(editorView.state, from, to);
      if (range) {
        effects.push(foldEffect.of(range));
      }
    } else {
      effects.push(unfoldEffect.of({ from, to }));
    }
  }

  if (effects.length > 0) {
    editorView.dispatch({ effects });
  }
}

/**
 * Sync Folds: mirror Lean fold states to the prose panel.
 * For each prose block, if the corresponding Lean range is folded, collapse it.
 *
 * @param {import("./prose.js").proseMap} proseMapRef
 * @param {import("@codemirror/state").RangeSet} leanFoldState
 * @param {function} toggleProseBlockFold
 */
export function syncFoldsToProse(proseMapRef, leanFoldState, toggleProseBlockFold) {
  if (!editorView) return;
  const doc = editorView.state.doc;

  for (const entry of proseMapRef) {
    if (entry.leanFrom < 1 || entry.leanTo > doc.lines) continue;
    const from = doc.line(entry.leanFrom).from;
    const to   = doc.line(Math.min(entry.leanTo, doc.lines)).to;

    // Check if any fold range overlaps this block
    let isFolded = false;
    const cursor = leanFoldState.iter();
    while (cursor.value !== null) {
      if (cursor.from >= from && cursor.to <= to) {
        isFolded = true;
        break;
      }
      cursor.next();
    }

    if (isFolded !== entry.collapsed) {
      toggleProseBlockFold(entry.id);
    }
  }
}
