import { describe, it, expect } from "vitest";
import { parseTacticState } from "../../src/tactic-state.js";

describe("parseTacticState", () => {
  it("splits hypotheses from goal on ⊢", () => {
    const rendered = "h : Nat\n⊢ h = h";
    const { hypsText, goalText } = parseTacticState(rendered);
    expect(hypsText).toBe("h : Nat");
    expect(goalText).toBe("⊢ h = h");
  });

  it("handles multiple hypotheses", () => {
    const rendered = "h₁ : Nat\nh₂ : h₁ > 0\n⊢ h₁ ≠ 0";
    const { hypsText, goalText } = parseTacticState(rendered);
    expect(hypsText).toBe("h₁ : Nat\nh₂ : h₁ > 0");
    expect(goalText).toBe("⊢ h₁ ≠ 0");
  });

  it("treats entire string as goal when no ⊢ present", () => {
    const rendered = "no goals";
    const { hypsText, goalText } = parseTacticState(rendered);
    expect(hypsText).toBe("");
    expect(goalText).toBe("no goals");
  });

  it("uses the LAST ⊢ line when multiple are present", () => {
    // Edge case: a hypothesis type itself contains ⊢ (unlikely but valid)
    const rendered = "h : ⊢ something\n⊢ actual goal";
    const { hypsText, goalText } = parseTacticState(rendered);
    expect(goalText).toBe("⊢ actual goal");
    expect(hypsText).toBe("h : ⊢ something");
  });

  it("trims surrounding whitespace from both parts", () => {
    const rendered = "  h : P  \n  ⊢ Q  ";
    const { hypsText, goalText } = parseTacticState(rendered);
    expect(hypsText).toBe("h : P");
    expect(goalText).toBe("⊢ Q");
  });

  it("returns empty hypsText when ⊢ is the first line", () => {
    const rendered = "⊢ 1 + 1 = 2";
    const { hypsText, goalText } = parseTacticState(rendered);
    expect(hypsText).toBe("");
    expect(goalText).toBe("⊢ 1 + 1 = 2");
  });

  it("handles indented ⊢ (trimStart)", () => {
    const rendered = "h : P\n  ⊢ Q";
    const { hypsText, goalText } = parseTacticState(rendered);
    expect(goalText).toBe("⊢ Q");
    expect(hypsText).toBe("h : P");
  });

  it("preserves multiline goal text", () => {
    const rendered = "h : P\n⊢ very\n  long\n  goal";
    const { goalText } = parseTacticState(rendered);
    expect(goalText).toBe("⊢ very\n  long\n  goal");
  });
});
