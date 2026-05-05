import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = path.join(root, "apps", "openclaw-channel-plugin");
const targetDir = path.join(root, "dist", "openclaw-logseq-plugin");

await fs.rm(targetDir, { recursive: true, force: true });
await fs.mkdir(targetDir, { recursive: true });

await fs.copyFile(path.join(sourceDir, "dist", "index.js"), path.join(targetDir, "index.js"));
await fs.copyFile(path.join(sourceDir, "openclaw.plugin.json"), path.join(targetDir, "openclaw.plugin.json"));

const packageJson = JSON.parse(await fs.readFile(path.join(sourceDir, "package.json"), "utf8"));
packageJson.main = "./index.js";
packageJson.openclaw.extensions = ["./index.js"];
delete packageJson.scripts;
delete packageJson.devDependencies;

await fs.writeFile(path.join(targetDir, "package.json"), `${JSON.stringify(packageJson, null, 2)}\n`);
await fs.copyFile(path.join(root, "docs", "OPENCLAW_PLUGIN.md"), path.join(targetDir, "README.md"));

console.log(`Packaged OpenClaw plugin at ${targetDir}`);
