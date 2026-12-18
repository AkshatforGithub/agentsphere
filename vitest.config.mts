import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, ".") } },
  // every DB test file resets the shared database, so run files one at a time
  test: { setupFiles: ["tests/setup.ts"], testTimeout: 180000, hookTimeout: 60000, fileParallelism: false },
});
