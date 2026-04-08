import { describe, it, expect, beforeEach } from "vitest";
import { Text } from "@codemirror/state";
import { lineColToPos, buildDiagnosticDecorations, buildSemanticTokenDecorations } from "../../src/editor.js";

// ── lineColToPos ──────────────────────────────────────────────────────────

describe("lineColToPos", () => {
  // "line1\nline2\nline3"
  //  pos:  0-4    6-10   12-16
  let doc;
  beforeEach(() => {
    doc = Text.of(["line1", "line2", "line3"]);
  });

  it("returns position at start of line 1, col 0", () => {
    expect(lineColToPos(doc, 1, 0)).toBe(0);
  });

  it("returns correct mid-line position", () => {
    // line 2 starts at pos 6 ("line1\n" = 6 chars)
    expect(lineColToPos(doc, 2, 0)).toBe(6);
    expect(lineColToPos(doc, 2, 3)).toBe(9);
  });

  it("returns null for line 0 (out of range)", () => {
    expect(lineColToPos(doc, 0, 0)).toBeNull();
  });

  it("returns null for line beyond doc.lines", () => {
    expect(lineColToPos(doc, 4, 0)).toBeNull();
  });

  it("clamps col to line end when col exceeds line length", () => {
    // line1 is 5 chars (pos 0-4), so col 100 should clamp to pos 5 (line.to)
    expect(lineColToPos(doc, 1, 100)).toBe(5);
  });

  it("handles single-line doc", () => {
    const single = Text.of(["hello"]);
    expect(lineColToPos(single, 1, 2)).toBe(2);
  });
});

// ── buildDiagnosticDecorations ────────────────────────────────────────────

describe("buildDiagnosticDecorations", () => {
  let doc;
  beforeEach(() => {
    doc = Text.of(["theorem foo : 1 = 1 := by", "  rfl"]);
  });

  it("returns a decoration set for a single error diagnostic", () => {
    const diags = [{
      start_line: 1, start_col: 8,
      end_line: 1,   end_col: 11,
      severity: 1,
      message: "unknown identifier 'foo'",
    }];
    const decos = buildDiagnosticDecorations(diags, doc);
    // The set should be non-empty — check it has content by iterating
    let count = 0;
    const cursor = decos.iter();
    while (cursor.value !== null) { count++; cursor.next(); }
    expect(count).toBe(1);
  });

  it("assigns cm-lintRange-error class for severity 1", () => {
    const diags = [{
      start_line: 1, start_col: 0,
      end_line: 1,   end_col: 5,
      severity: 1, message: "error",
    }];
    const decos = buildDiagnosticDecorations(diags, doc);
    const cursor = decos.iter();
    expect(cursor.value?.spec?.class).toBe("cm-lintRange-error");
  });

  it("assigns cm-lintRange-warning class for severity 2", () => {
    const diags = [{
      start_line: 1, start_col: 0,
      end_line: 1,   end_col: 5,
      severity: 2, message: "warning",
    }];
    const decos = buildDiagnosticDecorations(diags, doc);
    const cursor = decos.iter();
    expect(cursor.value?.spec?.class).toBe("cm-lintRange-warning");
  });

  it("skips diagnostics where from >= to", () => {
    const diags = [{
      start_line: 1, start_col: 5,
      end_line: 1,   end_col: 5, // zero-length range
      severity: 1, message: "zero-width",
    }];
    const decos = buildDiagnosticDecorations(diags, doc);
    let count = 0;
    const cursor = decos.iter();
    while (cursor.value !== null) { count++; cursor.next(); }
    expect(count).toBe(0);
  });

  it("handles empty diagnostics array", () => {
    const decos = buildDiagnosticDecorations([], doc);
    let count = 0;
    const cursor = decos.iter();
    while (cursor.value !== null) { count++; cursor.next(); }
    expect(count).toBe(0);
  });
});

// ── buildSemanticTokenDecorations ─────────────────────────────────────────

describe("buildSemanticTokenDecorations", () => {
  let doc;
  beforeEach(() => {
    doc = Text.of(["theorem foo : Nat := 42"]);
  });

  it("maps keyword token type to cmt-keyword class", () => {
    const tokens = [{ line: 1, col: 0, length: 7, token_type: "keyword" }];
    const decos = buildSemanticTokenDecorations(tokens, doc);
    const cursor = decos.iter();
    expect(cursor.value?.spec?.class).toBe("cmt-keyword");
  });

  it("maps type token type to cmt-typeName class", () => {
    const tokens = [{ line: 1, col: 14, length: 3, token_type: "type" }];
    const decos = buildSemanticTokenDecorations(tokens, doc);
    const cursor = decos.iter();
    expect(cursor.value?.spec?.class).toBe("cmt-typeName");
  });

  it("falls back to cmt-variableName for unknown token types", () => {
    const tokens = [{ line: 1, col: 0, length: 3, token_type: "unknown_type" }];
    const decos = buildSemanticTokenDecorations(tokens, doc);
    const cursor = decos.iter();
    expect(cursor.value?.spec?.class).toBe("cmt-variableName");
  });

  it("skips tokens that extend beyond the document", () => {
    const tokens = [{ line: 1, col: 20, length: 1000, token_type: "keyword" }];
    const decos = buildSemanticTokenDecorations(tokens, doc);
    let count = 0;
    const cursor = decos.iter();
    while (cursor.value !== null) { count++; cursor.next(); }
    expect(count).toBe(0);
  });

  it("handles multiple tokens sorted by position", () => {
    const tokens = [
      { line: 1, col: 8, length: 3, token_type: "function" },  // "foo"
      { line: 1, col: 0, length: 7, token_type: "keyword" },   // "theorem"
    ];
    const decos = buildSemanticTokenDecorations(tokens, doc);
    const positions = [];
    const cursor = decos.iter();
    while (cursor.value !== null) {
      positions.push(cursor.from);
      cursor.next();
    }
    // Should be sorted ascending
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("handles empty token array", () => {
    const decos = buildSemanticTokenDecorations([], doc);
    let count = 0;
    const cursor = decos.iter();
    while (cursor.value !== null) { count++; cursor.next(); }
    expect(count).toBe(0);
  });
});
