import esbuild from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";

const outdir = process.env.OUT_DIR || "dist";
await mkdir(outdir, { recursive: true });
await esbuild.build({
	entryPoints: ["src/main.ts"],
	bundle: true,
	format: "cjs",
	platform: "node",
	target: "es2022",
	external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
	outfile: `${outdir}/main.js`,
	minify: true,
	logLevel: "info",
});
await copyFile("manifest.json", `${outdir}/manifest.json`);
await copyFile("styles.css", `${outdir}/styles.css`);
await copyFile("floating-preload.cjs", `${outdir}/floating-preload.cjs`);
