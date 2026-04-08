/**
 * prose.js — Prose panel: render blocks, KaTeX math, fold toggles, scope
 *            brackets, goal footer. Populates and exports proseMap.
 *
 * Exports:
 *   proseMap       — Array<ProseBlock>  (source of truth for correspondence)
 *   renderProseBlocks(blocks)
 *   setInScope(tacticLine)
 *   setGoalFooter(text)
 *   setProseHighlight(leanFromLine, leanToLine)
 *   clearProseHighlights()
 *   getSelectedProseBlock() → ProseBlock | null
 */

import katex from "katex";
import "katex/dist/katex.min.css";

/**
 * @typedef {{ id: string, leanFrom: number, leanTo: number,
 *             domEl: HTMLElement | null, collapsed: boolean }} ProseBlock
 */

/** The canonical prose-to-Lean line mapping. */
export let proseMap = [];

let selectedBlockId = null;

// Cached goal footer element references and last goal text (for contextmenu).
let elGoalFooterContent = null;
let elGoalFooter        = null;
let lastGoalText        = null;

// ── Render prose blocks ──────────────────────────────────────────────────

/**
 * Re-render the prose panel from an array of block descriptors.
 *
 * @param {Array<{id: string, text: string, leanFrom: number, leanTo: number}>} blocks
 */
export function renderProseBlocks(blocks) {
  const panel = document.getElementById("prose-panel");
  const emptyState = document.getElementById("prose-empty-state");

  // Clear existing blocks (preserve empty-state element)
  for (const child of [...panel.children]) {
    if (child.id !== "prose-empty-state") child.remove();
  }
  proseMap = [];

  if (!blocks || blocks.length === 0) {
    emptyState.hidden = false;
    return;
  }
  emptyState.hidden = true;

  for (const block of blocks) {
    const el = createProseBlockElement(block);
    panel.insertBefore(el, emptyState);
    proseMap.push({
      id: block.id,
      text: block.text,
      leanFrom: block.leanFrom,
      leanTo: block.leanTo,
      domEl: el,
      collapsed: false,
    });
  }
}

function createProseBlockElement(block) {
  const div = document.createElement("div");
  div.className = "prose-block";
  div.dataset.blockId = block.id;
  div.setAttribute("role", "treeitem");
  div.setAttribute("aria-expanded", "true");
  div.setAttribute("tabindex", "0");
  div.setAttribute("aria-label", `Proof block: ${block.id}`);

  // Fold toggle button
  const foldBtn = document.createElement("button");
  foldBtn.type = "button";
  foldBtn.className = "fold-toggle";
  foldBtn.textContent = "▾";
  foldBtn.setAttribute("aria-label", "Fold block");
  foldBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleProseBlockFold(block.id);
  });

  // Content span (rendered with KaTeX)
  const content = document.createElement("span");
  content.className = "prose-block-content";
  renderMath(block.text, content);

  div.appendChild(foldBtn);
  div.appendChild(content);

  // Left-click → select (Layer 1: purple)
  div.addEventListener("click", () => selectProseBlock(block.id));
  // Right-click → popover with prose block text as context
  div.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    selectProseBlock(block.id);
    document.dispatchEvent(new CustomEvent("digitalproof:open-popover", {
      detail: { trigger: "contextmenu", blockId: block.id, proseText: block.text },
    }));
  });
  // Keyboard activation
  div.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      selectProseBlock(block.id);
    } else if (e.key === "/" && selectedBlockId === block.id) {
      e.preventDefault();
      document.dispatchEvent(new CustomEvent("digitalproof:open-popover", {
        detail: { trigger: "slash", blockId: block.id },
      }));
    } else if (e.key === "Escape") {
      deselectProseBlock();
    }
  });

  return div;
}

// ── Math rendering ───────────────────────────────────────────────────────

/**
 * Render text into el, converting $...$ and $$...$$ to KaTeX HTML.
 * Falls back gracefully if KaTeX can't parse an expression.
 *
 * @param {string} text
 * @param {HTMLElement} el
 */
export function renderMath(text, el) {
  // Split on display-math ($$...$$) and inline-math ($...$)
  const segments = splitMath(text);
  el.innerHTML = "";
  for (const seg of segments) {
    if (seg.type === "display") {
      const span = document.createElement("span");
      try {
        span.innerHTML = katex.renderToString(seg.content, {
          displayMode: true,
          throwOnError: false,
        });
      } catch {
        span.textContent = `$$${seg.content}$$`;
      }
      el.appendChild(span);
    } else if (seg.type === "inline") {
      const span = document.createElement("span");
      try {
        span.innerHTML = katex.renderToString(seg.content, {
          displayMode: false,
          throwOnError: false,
        });
      } catch {
        span.textContent = `$${seg.content}$`;
      }
      el.appendChild(span);
    } else {
      el.appendChild(document.createTextNode(seg.content));
    }
  }
}

export function splitMath(text) {
  const segments = [];
  // Match $$...$$ first, then $...$
  const re = /\$\$([^$]*)\$\$|\$([^$\n]+)\$/g;
  let last = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) {
      segments.push({ type: "text", content: text.slice(last, match.index) });
    }
    if (match[1] !== undefined) {
      segments.push({ type: "display", content: match[1] });
    } else {
      segments.push({ type: "inline", content: match[2] });
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    segments.push({ type: "text", content: text.slice(last) });
  }
  return segments;
}

// ── Fold ─────────────────────────────────────────────────────────────────

export function toggleProseBlockFold(blockId) {
  const entry = proseMap.find(b => b.id === blockId);
  if (!entry || !entry.domEl) return;
  entry.collapsed = !entry.collapsed;
  entry.domEl.classList.toggle("folded", entry.collapsed);
  const btn = entry.domEl.querySelector(".fold-toggle");
  if (btn) {
    btn.textContent = entry.collapsed ? "▸" : "▾";
    btn.setAttribute("aria-label", entry.collapsed ? "Unfold block" : "Fold block");
  }
  entry.domEl.setAttribute("aria-expanded", String(!entry.collapsed));

  // Notify cross-highlight module of fold change
  document.dispatchEvent(new CustomEvent("digitalproof:prose-fold-changed", {
    detail: { blockId, collapsed: entry.collapsed },
  }));
}

export function getCollapsedLeanRanges() {
  return proseMap
    .filter(b => b.collapsed)
    .map(b => ({ from: b.leanFrom, to: b.leanTo }));
}

// ── Selection (Layer 1: purple) ──────────────────────────────────────────

function selectProseBlock(blockId) {
  if (selectedBlockId === blockId) {
    deselectProseBlock();
    return;
  }
  deselectProseBlock();
  selectedBlockId = blockId;
  const entry = proseMap.find(b => b.id === blockId);
  if (entry?.domEl) {
    entry.domEl.classList.add("prose-block--selected");
    entry.domEl.setAttribute("aria-selected", "true");
  }
  // Emit lean cross-highlight
  if (entry) {
    document.dispatchEvent(new CustomEvent("digitalproof:prose-selected", {
      detail: { leanFrom: entry.leanFrom, leanTo: entry.leanTo },
    }));
  }
}

function deselectProseBlock() {
  if (!selectedBlockId) return;
  const entry = proseMap.find(b => b.id === selectedBlockId);
  if (entry?.domEl) {
    entry.domEl.classList.remove("prose-block--selected");
    entry.domEl.removeAttribute("aria-selected");
  }
  selectedBlockId = null;
  document.dispatchEvent(new CustomEvent("digitalproof:prose-selected", { detail: null }));
}

export function getSelectedProseBlock() {
  if (!selectedBlockId) return null;
  return proseMap.find(b => b.id === selectedBlockId) ?? null;
}

// ── Cross-highlight from Lean side ──────────────────────────────────────

/**
 * Highlight prose blocks that overlap the given lean line range.
 * Clears previous cross-highlights first.
 */
export function setProseHighlight(leanFromLine, leanToLine) {
  clearProseHighlights();
  for (const entry of proseMap) {
    if (!entry.domEl) continue;
    const overlaps = entry.leanFrom <= leanToLine && entry.leanTo >= leanFromLine;
    if (overlaps) {
      entry.domEl.classList.add("prose-block--highlighted");
      // Scroll first highlighted block into view
      entry.domEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
      break; // only scroll first match
    }
  }
}

export function clearProseHighlights() {
  for (const entry of proseMap) {
    entry.domEl?.classList.remove("prose-block--highlighted");
  }
}

// ── Scope brackets ───────────────────────────────────────────────────────

/**
 * Mark blocks as in-scope based on the tactic cursor line.
 * Blocks whose Lean range contains tacticLine are "in scope".
 */
export function setInScope(tacticLine) {
  for (const entry of proseMap) {
    if (!entry.domEl) continue;
    const inScope = tacticLine !== null &&
      entry.leanFrom <= tacticLine && entry.leanTo >= tacticLine;
    entry.domEl.dataset.inScope = String(inScope);
  }
}

// ── Goal footer ──────────────────────────────────────────────────────────

/**
 * Update the pinned goal footer text. Supports inline math via KaTeX.
 * @param {string | null} text
 */
export function setGoalFooter(text) {
  if (!elGoalFooterContent) {
    elGoalFooterContent = document.getElementById("goal-footer-content");
    elGoalFooter        = document.getElementById("goal-footer");
    elGoalFooter.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      document.dispatchEvent(new CustomEvent("digitalproof:open-popover", {
        detail: { trigger: "goal-footer", goalText: lastGoalText },
      }));
    });
  }

  lastGoalText = text;

  if (!text) {
    elGoalFooterContent.textContent = "No active goal";
    return;
  }
  renderMath(text, elGoalFooterContent);
}

