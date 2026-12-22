import { mkdtempSync, realpathSync, renameSync, rmSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, normalizePath } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const root = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const parent = realpathSync(path.join(root, "../jwxt/web"));
const stage = mkdtempSync(path.join(parent, ".frontend-"));
const target = path.join(parent, "static");
const check = process.argv.includes("--check");
let preserve = false;
try {
  await build({
    root, base: "./", configFile: false, publicDir: false,
    plugins: [tailwindcss(), react()],
    resolve: { alias: { "@": normalizePath(path.join(root, "src")) } },
    build: {
      outDir: path.join(stage, "next"), emptyOutDir: false,
      minify: !check, sourcemap: false, chunkSizeWarningLimit: 5000,
    },
  });
  if (!existsSync(path.join(stage, "next", "index.html"))) throw new Error("Missing frontend entry");
  if (!check) {
    const backup = path.join(stage, "previous");
    if (existsSync(target)) {
      if (realpathSync(target) !== target) throw new Error("Unexpected static path");
      renameSync(target, backup);
    }
    try {
      renameSync(path.join(stage, "next"), target);
    } catch (error) {
      if (existsSync(backup)) {
        preserve = true;
        renameSync(backup, target);
        preserve = false;
      }
      throw error;
    }
  }
} finally {
  if (!preserve && path.dirname(realpathSync(stage)) === parent && path.basename(stage).startsWith(".frontend-")) {
    rmSync(stage, { recursive: true, force: true });
  }
}
