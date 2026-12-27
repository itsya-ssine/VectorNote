import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { port: 3000 },
  // Small fonts would become data: URLs, which the demo's Content-Security-Policy blocks.
  build: { assetsInlineLimit: 0 },
});
