import solid from "vite-plugin-solid";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [solid({ hot: false })],
  // Solid ships a server build under Node's own conditions, where effects never
  // run. Resolving as a development browser picks the reactive build instead.
  resolve: { conditions: ["development", "browser"] },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    // Stylesheets stay unprocessed, but a test may read one as text.
    css: { include: [/\.css\?raw$/] },
    setupFiles: ["./src/test-setup.ts"],
    // Inlining keeps one solid-js instance, resolved with the conditions above;
    // an externalized copy would be Node's server build.
    server: { deps: { inline: [/solid-js/, /@solidjs/] } },
    // CI runs every package's tests at once on two CPUs; the slowest UI flows
    // take ~1.5 s alone and can pass 5 s there.
    testTimeout: 20_000,
  },
});
