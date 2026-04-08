import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Unit tests run in node (no DOM needed)
    // Integration tests that need DOM use per-file @vitest-environment jsdom docblock
    environment: "node",
    include: ["tests/unit/**/*.test.js", "tests/integration/**/*.test.js"],
  },
});
