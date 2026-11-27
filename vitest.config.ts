import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Hermetic suite: pin the wall clock so date-dependent rules (rate validity) are reproducible.
    setupFiles: ["./vitest.setup.ts"],
    // Agent worktrees live under .claude/worktrees/ — never collect their copies of the suite.
    exclude: [...configDefaults.exclude, ".claude/**"],
  },
});
