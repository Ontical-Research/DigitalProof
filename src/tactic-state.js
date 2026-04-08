/**
 * tactic-state.js — Tactic state panel: display hypotheses and goals at the
 *                   tactic cursor position. Renders math via KaTeX.
 *
 * Exports:
 *   initTacticPanel()
 *   renderTacticState(rendered: string | null)
 *   clearTacticState()
 *   fetchTacticState(line, col) → Promise<void>  (calls Rust backend)
 */

import { invoke } from "@tauri-apps/api/core";
import { renderMath } from "./prose.js";

// Cached element references (set in initTacticPanel).
let elEmpty   = null;
let elHyps    = null;
let elGoal    = null;
let elContent = null;

// The rendered tactic state last passed to renderTacticState, used by the
// contextmenu handler which is wired once at init.
let lastRendered = null;

export function initTacticPanel() {
  elEmpty   = document.getElementById("tactic-empty-state");
  elHyps    = document.getElementById("tactic-hypotheses");
  elGoal    = document.getElementById("tactic-goal-line");
  elContent = document.getElementById("tactic-state-content");

  elContent.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    document.dispatchEvent(new CustomEvent("digitalproof:open-popover", {
      detail: { trigger: "tactic-state", tacticState: lastRendered },
    }));
  });
}

// ── Pure parsing ─────────────────────────────────────────────────────────

/**
 * Split a plainGoal `rendered` string into hypotheses and goal text.
 * Splits on the last line starting with "⊢".
 *
 * @param {string} rendered
 * @returns {{ hypsText: string, goalText: string }}
 */
export function parseTacticState(rendered) {
  const lines = rendered.split("\n");
  const goalIdx = lines.findLastIndex(l => l.trimStart().startsWith("⊢"));
  if (goalIdx === -1) {
    return { hypsText: "", goalText: rendered.trim() };
  }
  return {
    hypsText: lines.slice(0, goalIdx).join("\n").trim(),
    goalText: lines.slice(goalIdx).join("\n").trim(),
  };
}

// ── Render ───────────────────────────────────────────────────────────────

/**
 * Render a tactic state string (from Lean LSP plainGoal).
 * The format is typically:
 *
 *   hyp₁ : Type₁
 *   hyp₂ : Type₂
 *   ⊢ goal
 *
 * @param {string | null} rendered - The `rendered` field from plainGoal, or null
 */
export function renderTacticState(rendered) {
  if (!rendered) {
    clearTacticState();
    return;
  }

  lastRendered = rendered;
  const { hypsText, goalText } = parseTacticState(rendered);

  elEmpty.hidden = true;
  elHyps.hidden  = false;
  elGoal.hidden  = false;

  if (hypsText) {
    renderMath(hypsText, elHyps);
  } else {
    elHyps.textContent = "";
    elHyps.hidden = true;
  }

  renderMath(goalText, elGoal);
}

export function clearTacticState() {
  lastRendered = null;
  elEmpty.hidden = false;
  elHyps.hidden  = true;
  elGoal.hidden  = true;
  elHyps.textContent = "";
  elGoal.textContent = "";
}

// ── Fetch from backend ────────────────────────────────────────────────────

/**
 * Request tactic state from the Rust backend.
 * Calls the `get_tactic_state` Tauri command (which sends $/lean/plainGoal).
 * Gracefully no-ops if the command isn't available.
 *
 * @param {number | null} line - 1-based line number, or null to clear
 * @param {number} col  - 1-based column
 */
export async function fetchTacticState(line, col = 0) {
  if (line === null) {
    clearTacticState();
    return;
  }

  try {
    const result = await invoke("get_tactic_state", {
      line: line - 1, // LSP is 0-indexed
      col:  Math.max(0, col - 1),
    });
    renderTacticState(result ?? null);
  } catch (e) {
    // Backend command may not be available yet — show a placeholder
    console.debug("get_tactic_state not available:", e);
    renderTacticState(`-- Tactic state at line ${line}\n-- (LSP response pending)`);
  }
}
