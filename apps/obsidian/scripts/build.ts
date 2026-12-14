import { build } from "esbuild";
import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";

/** Builds the plugin into `dist/`: the three files Obsidian loads from `.obsidian/plugins/wallaby/`. */
const root = path.resolve(import.meta.dirname, "..");
const output = path.join(root, "dist");

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await build({
  entryPoints: [path.join(root, "src/main.ts")],
  bundle: true, format: "cjs", platform: "browser", target: "es2022",
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
  outfile: path.join(output, "main.js"), legalComments: "inline",
});
await copyFile(path.join(root, "manifest.json"), path.join(output, "manifest.json"));
console.log(`Built ${path.relative(process.cwd(), output)}`);
