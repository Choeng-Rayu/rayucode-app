import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    testTimeout: 15_000,
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
