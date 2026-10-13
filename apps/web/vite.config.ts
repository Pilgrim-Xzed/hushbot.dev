import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

const apiTarget = process.env.API_URL ?? "http://127.0.0.1:3102";
const webPort = Number(process.env.WEB_PORT ?? 5175);

export default defineConfig({
  plugins: [solid(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: webPort,
    strictPort: true,
    proxy: {
      "/rpc": { target: apiTarget, changeOrigin: true },
      "/computers": { target: apiTarget, changeOrigin: true },
      "/chat-images": { target: apiTarget, changeOrigin: true },
      "/site-icon": { target: apiTarget, changeOrigin: true },
      // The OAuth callback and the desktop's hush:// WordPress hand-back land on the app origin.
      "/connections": { target: apiTarget, changeOrigin: true },
      "/healthz": { target: apiTarget, changeOrigin: true },
    },
  },
});
