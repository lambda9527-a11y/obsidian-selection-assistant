import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
	applyDownloadMirror,
	getCatalogModelById,
	getCatalogModelInstallDir,
	getRuntimeAssetForPlatform,
	getRuntimeInstallDir,
	inspectLocalTtsModelDir,
	inspectSherpaRuntimeDir,
	listCatalogModelStatuses,
	mapTtsRateToSherpaSpeed,
	OFFLINE_TTS_CATALOG,
	resolveActiveSherpaPayload,
	resolveDefaultSherpaThreads,
	resolveDefaultTtsStorageDir,
	resolveEffectiveTtsStorageDir,
	SHERPA_RUNTIME_VERSION,
} from "../src/offline-tts.ts";
import {
	computeFileSha256,
	OfflineTtsDownloadManager,
	parseProxyRule,
	streamDownloadFile,
	validateTarEntryPaths,
	validateTarVerboseListing,
} from "../src/offline-tts-downloader.ts";
import {
	DEFAULT_SETTINGS,
	normalizeCustomTtsModels,
	normalizeDownloadMirror,
	normalizeSherpaSpeakerId,
	normalizeSherpaThreads,
	normalizeTtsEngine,
} from "../src/policy.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "osa-tts-"): string {
	const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function writeDummyFile(filePath: string, content = "x"): void {
	mkdirSync(path.dirname(filePath), { recursive: true });
	writeFileSync(filePath, content, "utf8");
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("OFFLINE_TTS_CATALOG & runtime metadata", () => {
	it("contains valid unique catalog entries with HTTPS URLs and curated speakers", () => {
		assert.ok(OFFLINE_TTS_CATALOG.length >= 5);
		const ids = new Set<string>();
		for (const m of OFFLINE_TTS_CATALOG) {
			assert.ok(m.id.length > 0 && !ids.has(m.id));
			ids.add(m.id);
			assert.ok(m.url.startsWith("https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/"));
			assert.ok(m.sizeMb > 0);
			assert.ok(m.numSpeakers >= 1);
			assert.ok(m.speakerPresets.length >= 1);
			assert.equal(getCatalogModelById(m.id)?.id, m.id);
		}
		const winRt = getRuntimeAssetForPlatform("win32");
		assert.ok(winRt);
		assert.match(winRt.url, new RegExp(SHERPA_RUNTIME_VERSION));
		assert.match(winRt.sha256, /^[0-9a-f]{64}$/);
		assert.ok(winRt.requiredFiles.includes("sherpa-onnx-c-api.dll"));
	});

	it("DEFAULT_SETTINGS initializes offline TTS defaults safely", () => {
		assert.equal(DEFAULT_SETTINGS.ttsEngine, "system");
		assert.equal(DEFAULT_SETTINGS.ttsSherpaModelId, "");
		assert.equal(DEFAULT_SETTINGS.ttsSherpaSpeakerId, -1);
		assert.equal(DEFAULT_SETTINGS.ttsSherpaThreads, 0);
		assert.equal(DEFAULT_SETTINGS.ttsModelStorageDir, "");
		assert.equal(DEFAULT_SETTINGS.ttsDownloadMirror, "");
		assert.deepEqual(DEFAULT_SETTINGS.customTtsModels, []);
	});
});

describe("storage path, mirror, and normalizers", () => {
	it("resolves OS-native local cache dirs outside the vault", () => {
		const winDir = resolveDefaultTtsStorageDir({
			platform: "win32",
			env: { LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local" },
			homeDir: "C:\\Users\\demo",
		});
		assert.match(winDir, /obsidian-selection-assistant[\\/]tts$/);

		const macDir = resolveDefaultTtsStorageDir({
			platform: "darwin",
			env: {},
			homeDir: "/Users/demo",
		});
		assert.equal(macDir, path.join("/Users/demo", "Library", "Caches", "obsidian-selection-assistant", "tts"));

		const linuxXdg = resolveDefaultTtsStorageDir({
			platform: "linux",
			env: { XDG_DATA_HOME: "/home/demo/.xdg-data" },
			homeDir: "/home/demo",
		});
		assert.equal(linuxXdg, path.join("/home/demo/.xdg-data", "obsidian-selection-assistant", "tts"));

		const tildeExpanded = resolveEffectiveTtsStorageDir("~/my-tts", { platform: "linux", homeDir: "/home/demo" });
		assert.equal(tildeExpanded, path.join("/home/demo", "my-tts"));
	});

	it("rewrites download mirrors safely and validates mirror schemes", () => {
		const orig = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/demo.tar.bz2";
		assert.equal(applyDownloadMirror(orig, ""), orig);
		assert.equal(applyDownloadMirror(orig, "https://gh-proxy.org"), `https://gh-proxy.org/${orig}`);
		assert.equal(applyDownloadMirror(orig, "https://gh-proxy.org/"), `https://gh-proxy.org/${orig}`);
		assert.equal(applyDownloadMirror(orig, "https://dl.example.com/get?u={url}"), `https://dl.example.com/get?u=${orig}`);

		assert.equal(normalizeDownloadMirror("https://gh-proxy.org/"), "https://gh-proxy.org/");
		assert.equal(normalizeDownloadMirror("http://127.0.0.1:8080/"), "http://127.0.0.1:8080/");
		assert.equal(normalizeDownloadMirror("http://localhost:8080/"), "http://localhost:8080/");
		assert.equal(normalizeDownloadMirror("http://[::1]:8080/"), "http://[::1]:8080/");
		assert.equal(normalizeDownloadMirror("http://mirror.localhost:8080/"), "");
		assert.equal(normalizeDownloadMirror("http://127.0.0.2:8080/"), "");
		assert.equal(normalizeDownloadMirror("http://evil.example.com/"), "");
		assert.equal(normalizeDownloadMirror("javascript:alert(1)"), "");
	});

	it("normalizes TTS policy settings and speed/thread helpers", () => {
		assert.equal(normalizeTtsEngine("sherpa"), "sherpa");
		assert.equal(normalizeTtsEngine("other"), "system");
		assert.equal(normalizeSherpaSpeakerId(-5), -1);
		assert.equal(normalizeSherpaSpeakerId(12.9), 12);
		assert.equal(normalizeSherpaThreads(-1), 0);
		assert.equal(normalizeSherpaThreads(32), 16);
		assert.equal(mapTtsRateToSherpaSpeed(-5), 0.5);
		assert.equal(mapTtsRateToSherpaSpeed(0), 1.0);
		assert.equal(mapTtsRateToSherpaSpeed(5), 1.5);
		assert.equal(resolveDefaultSherpaThreads(0, 16), 4);
		assert.equal(resolveDefaultSherpaThreads(0, 4), 2);
		assert.equal(resolveDefaultSherpaThreads(6, 16), 6);

		const custom = normalizeCustomTtsModels([
			null,
			{ id: "", name: "Bad", dirPath: "/tmp/a" },
			{ id: "c1", name: "My Kokoro", dirPath: "/tmp/kokoro", language: "zh-en" },
			{ id: "c1", name: "Dup", dirPath: "/tmp/dup", language: "en" },
		]);
		assert.equal(custom.length, 1);
		assert.deepEqual(custom[0], { id: "c1", name: "My Kokoro", dirPath: "/tmp/kokoro", language: "zh-en" });
	});
});

describe("inspectSherpaRuntimeDir & inspectLocalTtsModelDir", () => {
	it("detects runtime libraries in nested lib/ directory and reports missing files", () => {
		const root = makeTempDir();
		const nested = path.join(root, "sherpa-onnx-v1.13.8-win-x64", "lib");
		writeDummyFile(path.join(nested, "sherpa-onnx-c-api.dll"));
		writeDummyFile(path.join(nested, "onnxruntime.dll"));

		const ok = inspectSherpaRuntimeDir(root, "win32");
		assert.equal(ok.installed, true);
		assert.equal(ok.runtimeDir, path.normalize(nested));
		assert.deepEqual(ok.missingFiles, []);

		const emptyDir = makeTempDir();
		const missing = inspectSherpaRuntimeDir(emptyDir, "win32");
		assert.equal(missing.installed, false);
		assert.deepEqual(missing.missingFiles, ["sherpa-onnx-c-api.dll", "onnxruntime.dll"]);
	});

	it("auto-detects Kokoro (nested wrapper), Matcha, Kitten, and VITS/Piper/MeloTTS layouts", () => {
		const root = makeTempDir();

		// 1. Nested Kokoro multi-lang
		const kokoroOuter = path.join(root, "kokoro-install");
		const kokoroInner = path.join(kokoroOuter, "kokoro-int8-multi-lang-v1_1");
		writeDummyFile(path.join(kokoroInner, "model.int8.onnx"));
		writeDummyFile(path.join(kokoroInner, "voices.bin"));
		writeDummyFile(path.join(kokoroInner, "tokens.txt"));
		writeDummyFile(path.join(kokoroInner, "lexicon-us-en.txt"));
		writeDummyFile(path.join(kokoroInner, "lexicon-zh.txt"));
		writeDummyFile(path.join(kokoroInner, "number-zh.fst"));
		writeDummyFile(path.join(kokoroInner, "phone-zh.fst"));
		writeDummyFile(path.join(kokoroInner, "date-zh.fst"));
		mkdirSync(path.join(kokoroInner, "espeak-ng-data"), { recursive: true });

		const kRes = inspectLocalTtsModelDir(kokoroOuter);
		assert.equal(kRes.ok, true);
		if (kRes.ok) {
			assert.equal(kRes.family, "kokoro");
			assert.equal(kRes.modelPath, path.join(kokoroInner, "model.int8.onnx"));
			assert.equal(kRes.voicesPath, path.join(kokoroInner, "voices.bin"));
			assert.equal(kRes.dataDir, path.join(kokoroInner, "espeak-ng-data"));
			assert.equal(
				kRes.lexiconPath,
				`${path.join(kokoroInner, "lexicon-us-en.txt")},${path.join(kokoroInner, "lexicon-zh.txt")}`,
			);
			assert.equal(
				kRes.ruleFsts,
				`${path.join(kokoroInner, "phone-zh.fst")},${path.join(kokoroInner, "date-zh.fst")},${path.join(kokoroInner, "number-zh.fst")}`,
			);
		}

		// 2. Matcha
		const matchaDir = path.join(root, "matcha-zh");
		writeDummyFile(path.join(matchaDir, "model-steps-3.onnx"));
		writeDummyFile(path.join(matchaDir, "vocos-22khz-univ.onnx"));
		writeDummyFile(path.join(matchaDir, "tokens.txt"));
		writeDummyFile(path.join(matchaDir, "lexicon.txt"));
		const mRes = inspectLocalTtsModelDir(matchaDir);
		assert.equal(mRes.ok, true);
		if (mRes.ok) {
			assert.equal(mRes.family, "matcha");
			assert.equal(mRes.modelPath, path.join(matchaDir, "model-steps-3.onnx"));
			assert.equal(mRes.vocoderPath, path.join(matchaDir, "vocos-22khz-univ.onnx"));
		}

		// 3. Piper VITS
		const piperDir = path.join(root, "piper-en");
		writeDummyFile(path.join(piperDir, "en_US-lessac-medium.int8.onnx"));
		writeDummyFile(path.join(piperDir, "tokens.txt"));
		mkdirSync(path.join(piperDir, "espeak-ng-data"), { recursive: true });
		const pRes = inspectLocalTtsModelDir(piperDir);
		assert.equal(pRes.ok, true);
		if (pRes.ok) {
			assert.equal(pRes.family, "vits");
			assert.equal(pRes.modelPath, path.join(piperDir, "en_US-lessac-medium.int8.onnx"));
			assert.equal(pRes.dataDir, path.join(piperDir, "espeak-ng-data"));
		}

		// 4. Invalid dir missing tokens.txt
		const badDir = path.join(root, "bad-dir");
		writeDummyFile(path.join(badDir, "model.onnx"));
		const badRes = inspectLocalTtsModelDir(badDir);
		assert.equal(badRes.ok, false);
	});

	it("resolves active Sherpa payload for both catalog and custom imported models", () => {
		const storage = makeTempDir();
		const rtDir = path.join(getRuntimeInstallDir(storage), "lib");
		writeDummyFile(path.join(rtDir, "sherpa-onnx-c-api.dll"));
		writeDummyFile(path.join(rtDir, "onnxruntime.dll"));

		const catId = "vits-piper-en_US-lessac-medium-int8";
		const catDir = getCatalogModelInstallDir(storage, catId);
		writeDummyFile(path.join(catDir, "en_US-lessac-medium.int8.onnx"));
		writeDummyFile(path.join(catDir, "tokens.txt"));

		const resolved = resolveActiveSherpaPayload(
			{
				ttsEngine: "sherpa",
				ttsSherpaModelId: catId,
				ttsSherpaSpeakerId: 0,
				ttsSherpaThreads: 2,
				ttsModelStorageDir: storage,
				customTtsModels: [],
			},
			{ platform: "win32" },
		);
		assert.equal(resolved.reason, "ok");
		assert.ok(resolved.payload);
		assert.equal(resolved.payload.family, "vits");
		assert.equal(resolved.payload.runtimeDir, path.normalize(rtDir));
		assert.equal(resolved.payload.threads, 2);

		const statuses = listCatalogModelStatuses({
			ttsEngine: "sherpa",
			ttsSherpaModelId: catId,
			ttsModelStorageDir: storage,
		});
		const activeItem = statuses.find((s) => s.model.id === catId);
		assert.equal(activeItem?.installed, true);
		assert.equal(activeItem?.isActive, true);
	});
});

describe("proxy parser, Tar Slip checks, streaming downloader, and OfflineTtsDownloadManager", () => {
	it("parses Electron and env proxy rules including bracketed IPv6 hosts cleanly", () => {
		assert.deepEqual(parseProxyRule("DIRECT"), { type: "direct" });
		assert.deepEqual(parseProxyRule("PROXY 127.0.0.1:7890; DIRECT"), {
			type: "http",
			host: "127.0.0.1",
			port: 7890,
			raw: "http://127.0.0.1:7890",
		});
		assert.deepEqual(parseProxyRule("PROXY [::1]:7890"), {
			type: "http",
			host: "::1",
			port: 7890,
			raw: "http://[::1]:7890",
		});
		assert.deepEqual(parseProxyRule("SOCKS5 [::1]:1080"), {
			type: "socks",
			host: "::1",
			port: 1080,
			raw: "socks5h://[::1]:1080",
		});
		assert.deepEqual(parseProxyRule("SOCKS5 127.0.0.1:1080"), {
			type: "socks",
			host: "127.0.0.1",
			port: 1080,
			raw: "socks5h://127.0.0.1:1080",
		});
		assert.deepEqual(parseProxyRule("http://127.0.0.1:8118"), {
			type: "http",
			host: "127.0.0.1",
			port: 8118,
			raw: "http://127.0.0.1:8118",
		});
	});

	it("rejects Tar Slip traversal, absolute paths, symlinks, and hardlinks", () => {
		assert.doesNotThrow(() => validateTarEntryPaths(["model/", "model/tokens.txt", "model/espeak-ng-data/phontab"]));
		assert.throws(() => validateTarEntryPaths(["../evil.dll"]), /Tar Slip/);
		assert.throws(() => validateTarEntryPaths(["a/b/../../evil.dll"]), /Tar Slip/);
		assert.throws(() => validateTarEntryPaths(["/etc/passwd"]), /绝对路径/);
		assert.throws(() => validateTarEntryPaths(["C:\\Windows\\evil.dll"]), /绝对路径/);

		assert.doesNotThrow(() => validateTarVerboseListing(["drwxr-xr-x 0/0 0 2025-01-01 model/", "-rw-r--r-- 0/0 12 2025-01-01 model/tokens.txt"]));
		assert.throws(() => validateTarVerboseListing(["lrwxrwxrwx 0/0 0 2025-01-01 model/link -> /etc/passwd"]), /符号\/硬链接/);
		assert.throws(() => validateTarVerboseListing(["hrw-r--r-- 0/0 0 2025-01-01 model/hard link to /etc/passwd"]), /符号\/硬链接/);
	});

	it("streams file with 302 redirect, blocks non-loopback HTTP & truncated responses, and cleans up .part on abort", async () => {
		const payload = Buffer.from("A".repeat(64 * 1024));
		const server = http.createServer((req, res) => {
			if (req.url === "/redirect") {
				res.writeHead(302, { Location: "/file" });
				res.end();
				return;
			}
			if (req.url === "/redirect-sub-localhost") {
				res.writeHead(302, { Location: "http://mirror.localhost:8080/file" });
				res.end();
				return;
			}
			if (req.url === "/file") {
				res.writeHead(200, { "Content-Length": String(payload.length) });
				res.end(payload);
				return;
			}
			if (req.url === "/truncated") {
				res.writeHead(200, { "Content-Length": "50000" });
				res.write(Buffer.alloc(512, 66));
				setTimeout(() => res.socket?.destroy(), 20);
				return;
			}
			if (req.url === "/slow") {
				res.writeHead(200, { "Content-Length": "1000000" });
				res.write(Buffer.alloc(1024, 65));
				return;
			}
			res.writeHead(404);
			res.end();
		});

		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
		const addr = server.address() as { port: number };
		const baseUrl = `http://127.0.0.1:${addr.port}`;
		const tmp = makeTempDir();

		try {
			const dest = path.join(tmp, "out.bin");
			const seenProgress: number[] = [];
			await streamDownloadFile(`${baseUrl}/redirect`, dest, {
				resolveProxy: async () => ({ type: "direct" }),
				onProgress: (dl) => seenProgress.push(dl),
			});
			assert.equal(readFileSync(dest).length, payload.length);
			assert.equal(existsSync(`${dest}.part`), false);
			assert.ok(seenProgress.some((b) => b === payload.length));

			// Non-loopback and widened *.localhost / 127.0.0.2 plaintext HTTP rejected immediately (even with proxy configured)
			let proxyCalledForBlocked = false;
			const fakeRemoteProxy = async () => {
				proxyCalledForBlocked = true;
				return { type: "http" as const, host: "proxy.example.com", port: 8080, raw: "http://proxy.example.com:8080" };
			};
			for (const badUrl of [
				"http://example.com/model.tar.bz2",
				"http://mirror.localhost:8080/model.tar.bz2",
				"http://127.0.0.2:8080/model.tar.bz2",
				`${baseUrl}/redirect-sub-localhost`,
			]) {
				await assert.rejects(
					streamDownloadFile(badUrl, path.join(tmp, "remote.bin"), {
						resolveProxy: fakeRemoteProxy,
					}),
					/明文/,
				);
			}
			assert.equal(proxyCalledForBlocked, false);

			// Valid strict loopback HTTP must connect directly and bypass any configured remote proxy
			let proxyCalledForLoopback = false;
			const directDest = path.join(tmp, "loopback-direct.bin");
			await streamDownloadFile(`${baseUrl}/file`, directDest, {
				resolveProxy: async () => {
					proxyCalledForLoopback = true;
					return { type: "http", host: "proxy.example.com", port: 8080, raw: "http://proxy.example.com:8080" };
				},
			});
			assert.equal(proxyCalledForLoopback, false);
			assert.equal(readFileSync(directDest).length, payload.length);

			// Truncated download rejected and .part removed
			const truncDest = path.join(tmp, "trunc.bin");
			await assert.rejects(
				streamDownloadFile(`${baseUrl}/truncated`, truncDest, {
					resolveProxy: async () => ({ type: "direct" }),
				}),
				/中断|不完整|提前关闭/,
			);
			assert.equal(existsSync(truncDest), false);
			assert.equal(existsSync(`${truncDest}.part`), false);

			// Abort test
			const abortDest = path.join(tmp, "aborted.bin");
			const controller = new AbortController();
			setTimeout(() => controller.abort(), 60);
			await assert.rejects(
				streamDownloadFile(`${baseUrl}/slow`, abortDest, {
					signal: controller.signal,
					resolveProxy: async () => ({ type: "direct" }),
				}),
				/取消/,
			);
			assert.equal(existsSync(abortDest), false);
			assert.equal(existsSync(`${abortDest}.part`), false);
		} finally {
			server.close();
		}
	});

	it("enforces SHA-256 verification before extracting native runtime DLLs and blocks tampered archives", async () => {
		const storage = makeTempDir();
		let extractCalled = false;
		const mgr = new OfflineTtsDownloadManager({
			downloadFile: async (_url, destPath) => {
				writeDummyFile(destPath, "tampered-payload");
			},
			extractArchive: async () => {
				extractCalled = true;
			},
		});

		await assert.rejects(mgr.ensureRuntimeInstalled(storage, ""), /SHA-256/);
		assert.equal(extractCalled, false);
		assert.equal(inspectSherpaRuntimeDir(getRuntimeInstallDir(storage)).installed, false);
	});

	it("installs runtime + catalog model, propagates cancel during runtime phase, and deletes model cleanly", async () => {
		const storage = makeTempDir();
		const rtAsset = getRuntimeAssetForPlatform();
		assert.ok(rtAsset);

		// Compute SHA-256 directly on a real file to verify computeFileSha256
		const hashFile = path.join(storage, "hash-check.txt");
		writeDummyFile(hashFile, "hello");
		const actualHash = await computeFileSha256(hashFile);
		assert.equal(actualHash, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");

		const mgr = new OfflineTtsDownloadManager({
			skipSha256Verify: true,
			downloadFile: async (_url, destPath, opts) => {
				writeDummyFile(destPath, "fake-tar");
				opts?.onProgress?.(1024, 1024);
			},
			extractArchive: async (archivePath, destDir) => {
				if (archivePath.includes("sherpa-onnx-")) {
					for (const reqFile of rtAsset.requiredFiles) {
						writeDummyFile(path.join(destDir, "lib", reqFile), "bin");
					}
				} else {
					writeDummyFile(path.join(destDir, "model.int8.onnx"), "onnx");
					writeDummyFile(path.join(destDir, "tokens.txt"), "a 0\n");
				}
			},
		});

		const modelId = "vits-piper-en_US-lessac-medium-int8";
		const installDir = await mgr.downloadCatalogModel(modelId, storage, "");
		assert.equal(inspectSherpaRuntimeDir(getRuntimeInstallDir(storage)).installed, true);
		assert.equal(inspectLocalTtsModelDir(installDir).ok, true);

		const deleted = await mgr.deleteCatalogModel(modelId, storage);
		assert.equal(deleted, true);
		assert.equal(existsSync(installDir), false);

		// Verify cancelling modelId while runtime is downloading aborts the runtime download too
		const cancelStorage = makeTempDir();
		let runtimeAborted = false;
		const cancelMgr = new OfflineTtsDownloadManager({
			skipSha256Verify: true,
			downloadFile: async (_url, _destPath, opts) =>
				new Promise<void>((_resolve, reject) => {
					opts?.signal?.addEventListener("abort", () => {
						runtimeAborted = true;
						reject(new Error("下载已取消"));
					});
				}),
		});
		const dlPromise = cancelMgr.downloadCatalogModel(modelId, cancelStorage, "");
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(cancelMgr.isBusy(modelId), true);
		assert.equal(cancelMgr.isBusy("runtime"), true);
		cancelMgr.cancel(modelId);
		await assert.rejects(dlPromise, /取消/);
		assert.equal(runtimeAborted, true);
	});
});
