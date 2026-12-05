/// <reference types="vitest/config" />
import { defineConfig } from "vite";

// Tauri expects a fixed port and no auto-open.
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { target: "es2021", outDir: "dist" },
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "scripts/**/*.ts"],
      // main.ts / api.ts only bind the real Tauri runtime (faked in tests).
      exclude: ["src/main.ts", "src/api.ts"],
      reporter: ["text-summary", "json-summary", "html"],
    },
  },
});
