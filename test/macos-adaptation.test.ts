import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { resolveMacCacheHelperPath, stageMacHelperBinary } from "../src/mac-helper-stage.ts";
import { getRuntimeAssetForPlatform } from "../src/offline-tts.ts";
import { canOfferReplace, DEFAULT_BLACKLIST, DEFAULT_TERMINALS, isProcessInList, normalizeProcessName } from "../src/policy.ts";

describe("macOS process policy", () => {
	it("strips trailing .app as well as .exe when normalizing process names", () => {
		assert.equal(normalizeProcessName("WeChat.app"), "wechat");
		assert.equal(normalizeProcessName("  Terminal.APP  "), "terminal");
		assert.equal(normalizeProcessName("1Password.app"), "1password");
		assert.equal(normalizeProcessName("WindowsTerminal.exe"), "windowsterminal");
	});

	it("includes macOS credential managers and terminals in defaults", () => {
		for (const app of ["Keychain Access.app", "Passwords.app", "SecurityAgent", "loginwindow", "1Password.app"]) {
			assert.equal(isProcessInList(app, DEFAULT_BLACKLIST), true, `expected blacklisted: ${app}`);
		}
		for (const term of ["Terminal.app", "iTerm2.app", "Warp.app", "Ghostty.app", "cmux", "zsh"]) {
			assert.equal(isProcessInList(term, DEFAULT_TERMINALS), true, `expected terminal: ${term}`);
			assert.equal(canOfferReplace("editable", term), false, `expected readonly terminal: ${term}`);
		}
	});
});

describe("macOS helper staging & Sherpa runtime", () => {
	it("resolves darwin Sherpa-ONNX universal2 runtime metadata", () => {
		const asset = getRuntimeAssetForPlatform("darwin");
		assert.ok(asset);
		assert.equal(asset.platform, "darwin");
		assert.ok(asset.requiredFiles.includes("libsherpa-onnx-c-api.dylib"));
		assert.ok(asset.requiredFiles.includes("libonnxruntime.dylib"));
	});

	it("resolves local cache helper path inside Library/Caches", () => {
		const cachePath = resolveMacCacheHelperPath("/Users/tester");
		assert.equal(
			cachePath,
			path.join("/Users/tester", "Library", "Caches", "obsidian-selection-assistant", "bin", "selection-helper-darwin"),
		);
	});

	it("stages helper binary atomically to cache and updates when content changes", () => {
		const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "sa-mac-stage-"));
		try {
			const src = path.join(tmpRoot, "src-helper");
			const dst = path.join(tmpRoot, "cache", "bin", "selection-helper-darwin");
			writeFileSync(src, "binary-v1", "utf8");
			const staged1 = stageMacHelperBinary(src, dst);
			assert.equal(staged1, dst);
			assert.equal(readFileSync(dst, "utf8"), "binary-v1");
			if (process.platform !== "win32") {
				assert.equal(statSync(dst).mode & 0o111, 0o111);
			}

			writeFileSync(src, "binary-v2-updated", "utf8");
			stageMacHelperBinary(src, dst);
			assert.equal(readFileSync(dst, "utf8"), "binary-v2-updated");
		} finally {
			rmSync(tmpRoot, { recursive: true, force: true });
		}
	});
});
