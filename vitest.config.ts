import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const alias = {
  "@": resolve(import.meta.dirname, "src/renderer/src"),
  "@shared": resolve(import.meta.dirname, "src/shared"),
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        // These tests start processes, which is slow on Windows.
        test: { name: "main", environment: "node", testTimeout: 20_000, include: ["src/{main,shared}/**/*.test.ts", "scripts/**/*.test.ts"] },
      },
      {
        resolve: { alias },
        plugins: [react()],
        test: { name: "renderer", environment: "jsdom", include: ["src/renderer/**/*.test.{ts,tsx}"], setupFiles: ["test/renderer.setup.ts"] },
      },
    ],
  },
});
