import { copyFileSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [
    {
      name: "copy-logseq-manifest",
      writeBundle() {
        copyFileSync("manifest.json", "dist/manifest.json");
      }
    }
  ],
  build: {
    target: "esnext",
    minify: "esbuild"
  }
});
