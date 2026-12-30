import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The Windows of CI has two processors: tests that start many processes would
// run into their limits beside each other.
const slow = process.platform === "win32" && !!process.env.CI;

const alias = {
  "@": resolve(import.meta.dirname, "src/renderer/src"),
  "@shared": resolve(import.meta.dirname, "src/shared"),
};

export default defineConfig({
  test: {
    // On Windows, CI runs only the tests that import a file the pull request
    // changed. After a change of one of these it runs all: tests use them
    // without an import.
    forceRerunTriggers: [
      "**/.github/**",
      "**/package.json",
      "**/package-lock.json",
      "**/{vitest,vite}.config.*",
      "**/electron-builder.yml",
      "**/test/{fakebfc.mjs,renderer.setup.ts,*.jsonl,fakeclaude/**,fakegh.mjs,recorded/**}",
    ],
    projects: [
      {
        resolve: { alias },
        // These tests start processes, which is slow on Windows.
        test: { name: "main", environment: "node", testTimeout: slow ? 60_000 : 20_000, maxConcurrency: slow ? 2 : 5, include: ["src/{main,shared}/**/*.test.ts", "scripts/**/*.test.ts"] },
      },
      {
        resolve: { alias },
        plugins: [react()],
        test: { name: "renderer", environment: "jsdom", include: ["src/renderer/**/*.test.{ts,tsx}"], setupFiles: ["test/renderer.setup.ts"] },
      },
    ],
  },
});
