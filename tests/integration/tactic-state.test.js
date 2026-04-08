// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("katex", () => ({
  default: {
    renderToString: (content, _opts) => `<span class="katex">${content}</span>`,
  },
}));
vi.mock("katex/dist/katex.min.css", () => ({}));

// Mock Tauri IPC — not needed for renderTacticState/clearTacticState,
// but tactic-state.js imports invoke at module level
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const { initTacticPanel, renderTacticState, clearTacticState, fetchTacticState } =
  await import("../../src/tactic-state.js");
const { invoke } = await import("@tauri-apps/api/core");

function setupDOM() {
  document.body.innerHTML = `
    <div id="tactic-state-content">
      <div class="empty-state" id="tactic-empty-state"></div>
      <div id="tactic-hypotheses" hidden></div>
      <div id="tactic-goal-line" hidden></div>
    </div>
  `;
}

describe("renderTacticState", () => {
  beforeEach(() => { setupDOM(); initTacticPanel(); });

  it("shows goal and hides empty state when rendered is provided", () => {
    renderTacticState("⊢ 1 + 1 = 2");
    expect(document.getElementById("tactic-empty-state").hidden).toBe(true);
    expect(document.getElementById("tactic-goal-line").hidden).toBe(false);
  });

  it("clears state when rendered is null", () => {
    renderTacticState("⊢ some goal");
    renderTacticState(null);
    expect(document.getElementById("tactic-empty-state").hidden).toBe(false);
    expect(document.getElementById("tactic-goal-line").hidden).toBe(true);
  });

  it("hides hypotheses element when there are no hyps", () => {
    renderTacticState("⊢ 1 = 1");
    expect(document.getElementById("tactic-hypotheses").hidden).toBe(true);
  });

  it("shows hypotheses element when hyps are present", () => {
    renderTacticState("h : Nat\n⊢ h > 0");
    expect(document.getElementById("tactic-hypotheses").hidden).toBe(false);
  });

  it("puts goal text in the goal element", () => {
    renderTacticState("⊢ 2 = 2");
    const goalEl = document.getElementById("tactic-goal-line");
    expect(goalEl.textContent).toContain("2 = 2");
  });

  it("treats entire string as goal when no ⊢ present", () => {
    renderTacticState("no goals");
    expect(document.getElementById("tactic-empty-state").hidden).toBe(true);
    expect(document.getElementById("tactic-goal-line").hidden).toBe(false);
    expect(document.getElementById("tactic-hypotheses").hidden).toBe(true);
  });
});

describe("clearTacticState", () => {
  beforeEach(() => { setupDOM(); initTacticPanel(); });

  it("shows empty state", () => {
    renderTacticState("⊢ foo");
    clearTacticState();
    expect(document.getElementById("tactic-empty-state").hidden).toBe(false);
  });

  it("hides hypotheses and goal", () => {
    renderTacticState("h : P\n⊢ Q");
    clearTacticState();
    expect(document.getElementById("tactic-hypotheses").hidden).toBe(true);
    expect(document.getElementById("tactic-goal-line").hidden).toBe(true);
  });

  it("clears text content of hypotheses and goal", () => {
    renderTacticState("h : P\n⊢ Q");
    clearTacticState();
    expect(document.getElementById("tactic-hypotheses").textContent).toBe("");
    expect(document.getElementById("tactic-goal-line").textContent).toBe("");
  });
});

describe("fetchTacticState", () => {
  beforeEach(() => {
    setupDOM();
    initTacticPanel();
    vi.clearAllMocks();
  });

  it("calls invoke with 0-indexed line and col", async () => {
    invoke.mockResolvedValue("⊢ 1 = 1");
    await fetchTacticState(3, 5);
    expect(invoke).toHaveBeenCalledWith("get_tactic_state", { line: 2, col: 4 });
  });

  it("clears tactic state when line is null", async () => {
    renderTacticState("⊢ foo");
    await fetchTacticState(null);
    expect(document.getElementById("tactic-empty-state").hidden).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("renders the returned tactic state string", async () => {
    invoke.mockResolvedValue("h : Nat\n⊢ h = h");
    await fetchTacticState(1, 1);
    expect(document.getElementById("tactic-hypotheses").hidden).toBe(false);
    expect(document.getElementById("tactic-goal-line").hidden).toBe(false);
  });

  it("shows placeholder when invoke throws", async () => {
    invoke.mockRejectedValue(new Error("LSP not connected"));
    await fetchTacticState(2, 1);
    // Should show the fallback placeholder, not throw
    const goalEl = document.getElementById("tactic-goal-line");
    expect(goalEl.hidden).toBe(false);
    expect(goalEl.textContent).toContain("line 2");
  });

  it("clears state when invoke returns null", async () => {
    renderTacticState("⊢ something");
    invoke.mockResolvedValue(null);
    await fetchTacticState(1, 1);
    expect(document.getElementById("tactic-empty-state").hidden).toBe(false);
  });

  it("clamps col to 0 when col is 1 (1-based to 0-based)", async () => {
    invoke.mockResolvedValue(null);
    await fetchTacticState(1, 1);
    expect(invoke).toHaveBeenCalledWith("get_tactic_state", { line: 0, col: 0 });
  });
});
