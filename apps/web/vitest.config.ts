import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    // CI runs every package's tests at once on two CPUs; the slowest UI flows
    // take ~1.5 s alone and can pass 5 s there.
    testTimeout: 20_000,
  },
});
