import { describe, it, expect } from "vitest";
import { splitMath } from "../../src/prose.js";

describe("splitMath", () => {
  it("returns a single text segment for plain text", () => {
    expect(splitMath("hello world")).toEqual([
      { type: "text", content: "hello world" },
    ]);
  });

  it("parses inline math $...$", () => {
    expect(splitMath("We have $x + y$ here")).toEqual([
      { type: "text",   content: "We have " },
      { type: "inline", content: "x + y" },
      { type: "text",   content: " here" },
    ]);
  });

  it("parses display math $$...$$", () => {
    expect(splitMath("Look: $$x^2$$ done")).toEqual([
      { type: "text",    content: "Look: " },
      { type: "display", content: "x^2" },
      { type: "text",    content: " done" },
    ]);
  });

  it("prefers $$$$ over $$ (display takes priority)", () => {
    const result = splitMath("$$a + b$$");
    expect(result).toEqual([{ type: "display", content: "a + b" }]);
  });

  it("handles multiple inline math segments", () => {
    const result = splitMath("$a$ and $b$");
    expect(result).toEqual([
      { type: "inline", content: "a" },
      { type: "text",   content: " and " },
      { type: "inline", content: "b" },
    ]);
  });

  it("handles text with no math", () => {
    const result = splitMath("No math here.");
    expect(result).toEqual([{ type: "text", content: "No math here." }]);
  });

  it("handles empty string", () => {
    expect(splitMath("")).toEqual([]);
  });

  it("does not match $ across newlines for inline math", () => {
    // The regex uses [^$\n]+ for inline so newline breaks it
    const result = splitMath("$line1\nline2$");
    expect(result.every(s => s.type === "text")).toBe(true);
  });

  it("handles math at the start of the string", () => {
    const result = splitMath("$x$ is a variable");
    expect(result[0]).toEqual({ type: "inline", content: "x" });
  });

  it("handles math at the end of the string", () => {
    const result = splitMath("The goal is $P \\to Q$");
    expect(result.at(-1)).toEqual({ type: "inline", content: "P \\to Q" });
  });

  it("handles LaTeX with backslashes inside inline math", () => {
    const result = splitMath("$\\forall n : \\mathbb{N}$");
    expect(result).toEqual([
      { type: "inline", content: "\\forall n : \\mathbb{N}" },
    ]);
  });
});
