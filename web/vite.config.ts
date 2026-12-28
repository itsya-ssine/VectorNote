import { cpSync, createReadStream, existsSync } from "node:fs";
import { join, normalize } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const PDFJS = "node_modules/pdfjs-dist";

/**
 * Serves the fonts, character maps and image decoders that pdf.js loads for some PDFs from
 * /pdfjs/, so that the viewer works offline.
 */
function pdfjsFiles(): Plugin {
  const folders = ["cmaps", "standard_fonts", "wasm", "iccs"];
  let outDir = "dist";
  return {
    name: "pdfjs-files",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    configureServer(server) {
      server.middlewares.use("/pdfjs", (req, res, next) => {
        const path = normalize(decodeURIComponent((req.url ?? "").split("?")[0]));
        const file = join(PDFJS, path);
        if (!folders.some((f) => path.startsWith(`/${f}/`)) || !existsSync(file)) return next();
        if (file.endsWith(".js")) res.setHeader("Content-Type", "text/javascript");
        if (file.endsWith(".wasm")) res.setHeader("Content-Type", "application/wasm");
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      for (const f of folders) cpSync(join(PDFJS, f), join(outDir, "pdfjs", f), { recursive: true });
    },
  };
}

export default defineConfig(({ mode }) => {
  // The demo has no files to open, so it does without the viewer.
  const demo = loadEnv(mode, process.cwd(), "VITE_").VITE_DEMO_MODE === "true";
  return {
    plugins: [react(), !demo && pdfjsFiles()],
    server: { port: 3000 },
    // Small fonts would become data: URLs, which the demo's Content-Security-Policy blocks.
    build: { assetsInlineLimit: 0 },
  };
});
