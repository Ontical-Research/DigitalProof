// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";

// Mock katex and its CSS before importing prose.js
vi.mock("katex", () => ({
  default: {
    renderToString: (content, _opts) => `<span class="katex">${content}</span>`,
  },
}));
vi.mock("katex/dist/katex.min.css", () => ({}));

// jsdom doesn't implement scrollIntoView — stub it globally
window.HTMLElement.prototype.scrollIntoView = vi.fn();

// Import the entire module so we always read the live `proseMap` binding
import * as Prose from "../../src/prose.js";
const {
  renderProseBlocks,
  setInScope,
  setProseHighlight,
  clearProseHighlights,
  getCollapsedLeanRanges,
  toggleProseBlockFold,
} = Prose;

// Minimal DOM fixture matching index.html structure
function setupDOM() {
  document.body.innerHTML = `
    <div id="prose-panel">
      <div class="empty-state" id="prose-empty-state"></div>
    </div>
    <footer id="goal-footer">
      <div id="goal-footer-content"></div>
    </footer>
  `;
}

const BLOCKS = [
  { id: "block-a", text: "First block",  leanFrom: 1,  leanTo: 5  },
  { id: "block-b", text: "Second block", leanFrom: 7,  leanTo: 12 },
  { id: "block-c", text: "Third block",  leanFrom: 14, leanTo: 20 },
];

describe("renderProseBlocks", () => {
  beforeEach(() => {
    setupDOM();
    renderProseBlocks(BLOCKS);
  });

  it("populates proseMap with correct entries", () => {
    expect(Prose.proseMap).toHaveLength(3);
    expect(Prose.proseMap[0].id).toBe("block-a");
    expect(Prose.proseMap[0].leanFrom).toBe(1);
    expect(Prose.proseMap[0].leanTo).toBe(5);
  });

  it("creates DOM elements for each block", () => {
    const blocks = document.querySelectorAll(".prose-block");
    expect(blocks).toHaveLength(3);
  });

  it("hides empty state when blocks are provided", () => {
    expect(document.getElementById("prose-empty-state").hidden).toBe(true);
  });

  it("shows empty state when called with empty array", () => {
    renderProseBlocks([]);
    expect(document.getElementById("prose-empty-state").hidden).toBe(false);
    expect(Prose.proseMap).toHaveLength(0);
  });

  it("clears previous blocks on re-render", () => {
    renderProseBlocks([BLOCKS[0]]);
    const blocks = document.querySelectorAll(".prose-block");
    expect(blocks).toHaveLength(1);
    expect(Prose.proseMap).toHaveLength(1);
  });

  it("each block has a fold-toggle button", () => {
    const btns = document.querySelectorAll(".fold-toggle");
    expect(btns).toHaveLength(3);
  });

  it("each block has correct aria-label", () => {
    const el = document.querySelector("[data-block-id='block-a']");
    expect(el.getAttribute("aria-label")).toBe("Proof block: block-a");
  });
});

describe("setInScope", () => {
  beforeEach(() => {
    setupDOM();
    renderProseBlocks(BLOCKS);
  });

  it("marks blocks in-scope when tactic line falls within their range", () => {
    setInScope(3); // falls in block-a (1–5)
    expect(Prose.proseMap[0].domEl.dataset.inScope).toBe("true");
    expect(Prose.proseMap[1].domEl.dataset.inScope).toBe("false");
    expect(Prose.proseMap[2].domEl.dataset.inScope).toBe("false");
  });

  it("marks all blocks out-of-scope when tacticLine is null", () => {
    setInScope(null);
    for (const entry of Prose.proseMap) {
      expect(entry.domEl.dataset.inScope).toBe("false");
    }
  });

  it("marks block in-scope when tactic line is at the boundary", () => {
    setInScope(5); // exactly at leanTo of block-a
    expect(Prose.proseMap[0].domEl.dataset.inScope).toBe("true");
    setInScope(1); // exactly at leanFrom of block-a
    expect(Prose.proseMap[0].domEl.dataset.inScope).toBe("true");
  });

  it("marks correct block in-scope for block-b range", () => {
    setInScope(8); // block-b (7–12)
    expect(Prose.proseMap[1].domEl.dataset.inScope).toBe("true");
    expect(Prose.proseMap[0].domEl.dataset.inScope).toBe("false");
  });
});

describe("setProseHighlight / clearProseHighlights", () => {
  beforeEach(() => {
    setupDOM();
    renderProseBlocks(BLOCKS);
  });

  it("adds highlighted class to overlapping blocks", () => {
    setProseHighlight(3, 4); // overlaps block-a (1–5)
    expect(Prose.proseMap[0].domEl.classList.contains("prose-block--highlighted")).toBe(true);
  });

  it("does not highlight non-overlapping blocks", () => {
    setProseHighlight(3, 4);
    expect(Prose.proseMap[1].domEl.classList.contains("prose-block--highlighted")).toBe(false);
    expect(Prose.proseMap[2].domEl.classList.contains("prose-block--highlighted")).toBe(false);
  });

  it("clears highlights when clearProseHighlights is called", () => {
    setProseHighlight(3, 4);
    clearProseHighlights();
    for (const entry of Prose.proseMap) {
      expect(entry.domEl.classList.contains("prose-block--highlighted")).toBe(false);
    }
  });

  it("replaces previous highlight when called again", () => {
    setProseHighlight(3, 4);   // block-a
    setProseHighlight(8, 10);  // block-b
    expect(Prose.proseMap[0].domEl.classList.contains("prose-block--highlighted")).toBe(false);
    expect(Prose.proseMap[1].domEl.classList.contains("prose-block--highlighted")).toBe(true);
  });
});

describe("toggleProseBlockFold", () => {
  beforeEach(() => {
    setupDOM();
    renderProseBlocks(BLOCKS);
  });

  it("collapses a block on first toggle", () => {
    toggleProseBlockFold("block-a");
    expect(Prose.proseMap[0].collapsed).toBe(true);
    expect(Prose.proseMap[0].domEl.classList.contains("folded")).toBe(true);
  });

  it("uncollapses a block on second toggle", () => {
    toggleProseBlockFold("block-a");
    toggleProseBlockFold("block-a");
    expect(Prose.proseMap[0].collapsed).toBe(false);
    expect(Prose.proseMap[0].domEl.classList.contains("folded")).toBe(false);
  });

  it("updates fold button text", () => {
    toggleProseBlockFold("block-a");
    const btn = Prose.proseMap[0].domEl.querySelector(".fold-toggle");
    expect(btn.textContent).toBe("▸");
    toggleProseBlockFold("block-a");
    expect(btn.textContent).toBe("▾");
  });

  it("updates aria-expanded attribute", () => {
    toggleProseBlockFold("block-a");
    expect(Prose.proseMap[0].domEl.getAttribute("aria-expanded")).toBe("false");
    toggleProseBlockFold("block-a");
    expect(Prose.proseMap[0].domEl.getAttribute("aria-expanded")).toBe("true");
  });

  it("ignores unknown block ids", () => {
    expect(() => toggleProseBlockFold("nonexistent")).not.toThrow();
  });

  it("dispatches prose-fold-changed event", () => {
    const events = [];
    document.addEventListener("digitalproof:prose-fold-changed", e => events.push(e.detail));
    toggleProseBlockFold("block-b");
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ blockId: "block-b", collapsed: true });
  });
});

describe("getCollapsedLeanRanges", () => {
  beforeEach(() => {
    setupDOM();
    renderProseBlocks(BLOCKS);
  });

  it("returns empty array when nothing is collapsed", () => {
    expect(getCollapsedLeanRanges()).toEqual([]);
  });

  it("returns lean ranges for collapsed blocks", () => {
    toggleProseBlockFold("block-a");
    toggleProseBlockFold("block-c");
    const ranges = getCollapsedLeanRanges();
    expect(ranges).toHaveLength(2);
    expect(ranges).toContainEqual({ from: 1, to: 5 });
    expect(ranges).toContainEqual({ from: 14, to: 20 });
  });
});
