import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

if (process.platform !== "darwin") {
	throw new Error(`scripts/build-helper-macos.mjs must be run on macOS (current platform: ${process.platform})`);
}

const projectRoot = process.cwd();
const outDir = process.env.OUT_DIR || path.join(projectRoot, "dist");
mkdirSync(outDir, { recursive: true });

const helperDir = path.join(projectRoot, "helper-macos");
const headerPath = path.join(helperDir, "SherpaCAPI.h");
if (!existsSync(headerPath)) {
	throw new Error(`Missing Objective-C bridging header: ${headerPath}`);
}

const swiftSources = readdirSync(helperDir)
	.filter((name) => name.endsWith(".swift"))
	.sort()
	.map((name) => path.join(helperDir, name));

if (swiftSources.length === 0) {
	throw new Error(`No Swift source files found in ${helperDir}`);
}

const swiftc = "/usr/bin/swiftc";
const baseArgs = [
	"-swift-version",
	"5",
	"-O",
	"-import-objc-header",
	headerPath,
	"-framework",
	"AppKit",
	"-framework",
	"ApplicationServices",
	"-framework",
	"Carbon",
	"-framework",
	"Vision",
	"-framework",
	"AVFoundation",
	"-framework",
	"CoreGraphics",
];

const tmpDir = path.join(os.tmpdir(), `osa-helper-macos-${process.pid}-${Date.now()}`);
mkdirSync(tmpDir, { recursive: true });

const outBin = path.join(outDir, "selection-helper-darwin");
const armBin = path.join(tmpDir, "selection-helper-arm64");
const x86Bin = path.join(tmpDir, "selection-helper-x86_64");

try {
	console.log(`Compiling arm64 slice (${swiftSources.length} Swift files)...`);
	execFileSync(swiftc, [...baseArgs, "-target", "arm64-apple-macos13.0", "-o", armBin, ...swiftSources], {
		stdio: ["ignore", "inherit", "inherit"],
		timeout: 120_000,
	});

	let builtUniversal = false;
	try {
		console.log("Compiling x86_64 slice...");
		execFileSync(swiftc, [...baseArgs, "-target", "x86_64-apple-macos13.0", "-o", x86Bin, ...swiftSources], {
			stdio: ["ignore", "inherit", "inherit"],
			timeout: 120_000,
		});
		console.log("Merging universal2 binary with lipo...");
		execFileSync("/usr/bin/lipo", ["-create", "-output", outBin, armBin, x86Bin], {
			stdio: ["ignore", "inherit", "inherit"],
			timeout: 30_000,
		});
		builtUniversal = true;
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		console.warn(`x86_64 slice failed (${msg}); falling back to native arm64 slice.`);
		copyFileSync(armBin, outBin);
	}

	chmodSync(outBin, 0o755);

	console.log("Ad-hoc signing selection-helper-darwin...");
	execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", outBin], {
		stdio: ["ignore", "inherit", "inherit"],
		timeout: 30_000,
	});

	console.log(`Built macOS helper (${builtUniversal ? "universal2" : "arm64"}) -> ${outBin}`);
} finally {
	rmSync(tmpDir, { recursive: true, force: true });
}
