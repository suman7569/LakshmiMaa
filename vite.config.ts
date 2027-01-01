import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const rootDir = dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(
  readFileSync(resolve(rootDir, "package.json"), "utf8"),
) as { version: string };

function writeManifestVersion(): Plugin {
  return {
    name: "write-manifest-version",
    apply: "build",
    writeBundle() {
      const manifestPath = resolve(rootDir, "dist", "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        version?: string;
      };
      manifest.version = packageJson.version;
      const output = `${JSON.stringify(manifest, null, 2)}\n`;
      writeFileSync(manifestPath, output, "utf8");
    },
  };
}

export default defineConfig({
  plugins: [react(), writeManifestVersion()],
  publicDir: "public",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        background: resolve(rootDir, "src/background/background.ts"),
        popup: resolve(rootDir, "popup.html"),
        dashboard: resolve(rootDir, "dashboard.html"),
        settings: resolve(rootDir, "settings.html"),
        connecting: resolve(rootDir, "connecting.html"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
