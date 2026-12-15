import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
	CustomTtsModelEntry,
	SelectionAssistantSettings,
	SherpaModelFamily,
	SherpaTtsPayload,
} from "./types.ts";

/**
 * Pinned Sherpa-ONNX v1.13.8 runtime (latest v1.x release with full built-in espeak-ng data_dir support
 * for Kokoro / Piper / Matcha English & bilingual phonemization).
 * Note: sherpa-onnx v2.0+ deprecated data_dir/espeak-ng; v1.13.8 is intentionally pinned.
 */
export const SHERPA_RUNTIME_VERSION = "v1.13.8";
const SHERPA_IDLE_UNLOAD_SEC = 300;
const SHERPA_RELEASE_BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download";

export interface SherpaRuntimeAsset {
	platform: "win32" | "darwin" | "linux";
	archiveName: string;
	url: string;
	sizeMb: number;
	sha256: string;
	requiredFiles: readonly string[];
}

const SHERPA_RUNTIME_ASSETS: Readonly<Record<"win32" | "darwin" | "linux", SherpaRuntimeAsset>> = {
	win32: {
		platform: "win32",
		archiveName: `sherpa-onnx-${SHERPA_RUNTIME_VERSION}-win-x64-shared-MT-Release-lib.tar.bz2`,
		url: `${SHERPA_RELEASE_BASE}/${SHERPA_RUNTIME_VERSION}/sherpa-onnx-${SHERPA_RUNTIME_VERSION}-win-x64-shared-MT-Release-lib.tar.bz2`,
		sizeMb: 7.7,
		sha256: "b8eedf41bd6d3779218887b48367bb7a3ece5aaa7667f01f69ee823a12b0a9e7",
		requiredFiles: ["sherpa-onnx-c-api.dll", "onnxruntime.dll"],
	},
	darwin: {
		platform: "darwin",
		archiveName: `sherpa-onnx-${SHERPA_RUNTIME_VERSION}-osx-universal2-shared-lib.tar.bz2`,
		url: `${SHERPA_RELEASE_BASE}/${SHERPA_RUNTIME_VERSION}/sherpa-onnx-${SHERPA_RUNTIME_VERSION}-osx-universal2-shared-lib.tar.bz2`,
		sizeMb: 18.0,
		sha256: "c1cca5b4a1867543e27d42fbea513983e73f629d0aa53b43b51555a71d2108d9",
		requiredFiles: ["libsherpa-onnx-c-api.dylib", "libonnxruntime.dylib"],
	},
	linux: {
		platform: "linux",
		archiveName: `sherpa-onnx-${SHERPA_RUNTIME_VERSION}-linux-x64-shared-lib.tar.bz2`,
		url: `${SHERPA_RELEASE_BASE}/${SHERPA_RUNTIME_VERSION}/sherpa-onnx-${SHERPA_RUNTIME_VERSION}-linux-x64-shared-lib.tar.bz2`,
		sizeMb: 9.4,
		sha256: "3892d184be41027e18165e67f549cd4e4cdd8dcd73ac5579e97afd55e14e30b6",
		requiredFiles: ["libsherpa-onnx-c-api.so", "libonnxruntime.so"],
	},
};

export interface SpeakerPreset {
	sid: number;
	label: string;
}

export interface OfflineTtsCatalogModel {
	id: string;
	name: string;
	shortDesc: string;
	family: SherpaModelFamily;
	language: "zh-en" | "zh" | "en";
	languageLabel: string;
	sizeMb: number;
	cpuTag: string;
	recommended?: boolean;
	archiveName: string;
	url: string;
	sha256?: string;
	expectedBytes?: number;
	numSpeakers: number;
	defaultZhSpeakerId: number;
	defaultEnSpeakerId: number;
	speakerPresets: readonly SpeakerPreset[];
}

export const OFFLINE_TTS_CATALOG: readonly OfflineTtsCatalogModel[] = [
	{
		id: "kokoro-int8-multi-lang-v1_1",
		name: "Kokoro Multi-Lang v1.1 (INT8)",
		shortDesc: "中英双语自然度首选，内置 103 款中英文人声，适合日常中英文与论文朗读。",
		family: "kokoro",
		language: "zh-en",
		languageLabel: "中英双语",
		sizeMb: 140.2,
		cpuTag: "CPU 流畅 · 推荐首选",
		recommended: true,
		archiveName: "kokoro-int8-multi-lang-v1_1.tar.bz2",
		url: `${SHERPA_RELEASE_BASE}/tts-models/kokoro-int8-multi-lang-v1_1.tar.bz2`,
		sha256: "259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c",
		expectedBytes: 147052523,
		numSpeakers: 103,
		defaultZhSpeakerId: 3,
		defaultEnSpeakerId: 0,
		speakerPresets: [
			{ sid: -1, label: "自动切换（中文用 zf_001，英文用 af_maple）" },
			{ sid: 3, label: "zf_001 · 中文女声（自然清晰）" },
			{ sid: 10, label: "zf_008 · 中文女声（柔和）" },
			{ sid: 58, label: "zm_009 · 中文男声（沉稳）" },
			{ sid: 0, label: "af_maple · 美式女声" },
			{ sid: 1, label: "af_sol · 美式女声（明快）" },
			{ sid: 2, label: "bf_vale · 英式女声" },
		],
	},
	{
		id: "kokoro-int8-multi-lang-v1_0",
		name: "Kokoro Multi-Lang v1.0 (INT8)",
		shortDesc: "54 款多语种人声（美/英式英语男女声更丰富 + 8 款中文男女声），英文长文表现突出。",
		family: "kokoro",
		language: "zh-en",
		languageLabel: "中英多语",
		sizeMb: 126.2,
		cpuTag: "CPU 流畅",
		archiveName: "kokoro-int8-multi-lang-v1_0.tar.bz2",
		url: `${SHERPA_RELEASE_BASE}/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2`,
		sha256: "72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653",
		expectedBytes: 132353410,
		numSpeakers: 54,
		defaultZhSpeakerId: 45,
		defaultEnSpeakerId: 3,
		speakerPresets: [
			{ sid: -1, label: "自动切换（中文用 zf_xiaobei，英文用 af_heart）" },
			{ sid: 45, label: "zf_xiaobei · 中文女声" },
			{ sid: 47, label: "zf_xiaoxiao · 中文女声" },
			{ sid: 49, label: "zm_yunjian · 中文男声" },
			{ sid: 50, label: "zm_yunxi · 中文男声" },
			{ sid: 3, label: "af_heart · 美式女声（口碑最佳）" },
			{ sid: 16, label: "am_michael · 美式男声" },
			{ sid: 21, label: "bf_emma · 英式女声" },
		],
	},
	{
		id: "vits-melo-tts-zh_en",
		name: "MeloTTS 中英混读 (VITS)",
		shortDesc: "单一音色原生支持中英夹杂句式无缝切换，朗读含大量英文术语的技术文档更连贯。",
		family: "vits",
		language: "zh-en",
		languageLabel: "中英混读",
		sizeMb: 159.3,
		cpuTag: "CPU 快速",
		archiveName: "vits-melo-tts-zh_en.tar.bz2",
		url: `${SHERPA_RELEASE_BASE}/tts-models/vits-melo-tts-zh_en.tar.bz2`,
		expectedBytes: 167006755,
		numSpeakers: 1,
		defaultZhSpeakerId: 0,
		defaultEnSpeakerId: 0,
		speakerPresets: [{ sid: 0, label: "默认音色（中英混读女声）" }],
	},
	{
		id: "vits-piper-zh_CN-huayan-medium",
		name: "Piper 中文 · Huayan (Medium)",
		shortDesc: "极轻量纯中文 VITS 模型，老旧或低功耗 CPU 也能毫秒级出声。",
		family: "vits",
		language: "zh",
		languageLabel: "中文",
		sizeMb: 64.1,
		cpuTag: "CPU 极速 · 低配首选",
		archiveName: "vits-piper-zh_CN-huayan-medium.tar.bz2",
		url: `${SHERPA_RELEASE_BASE}/tts-models/vits-piper-zh_CN-huayan-medium.tar.bz2`,
		expectedBytes: 67255926,
		numSpeakers: 1,
		defaultZhSpeakerId: 0,
		defaultEnSpeakerId: 0,
		speakerPresets: [{ sid: 0, label: "Huayan · 中文女声" }],
	},
	{
		id: "vits-piper-en_US-lessac-medium-int8",
		name: "Piper 美式英语 · Lessac (INT8)",
		shortDesc: "仅 20 MB 的超轻量量化英文模型，几秒下载完成，纯英文阅读极速响应。",
		family: "vits",
		language: "en",
		languageLabel: "英语",
		sizeMb: 20.0,
		cpuTag: "20 MB 极速尝鲜",
		archiveName: "vits-piper-en_US-lessac-medium-int8.tar.bz2",
		url: `${SHERPA_RELEASE_BASE}/tts-models/vits-piper-en_US-lessac-medium-int8.tar.bz2`,
		sha256: "f1c6d0295cf16087b05f80fdca5b44daca5cd78e2c425d419a42ba34929805f9",
		expectedBytes: 20969179,
		numSpeakers: 1,
		defaultZhSpeakerId: 0,
		defaultEnSpeakerId: 0,
		speakerPresets: [{ sid: 0, label: "Lessac · 美式英语女声" }],
	},
];

export function getCatalogModelById(id: string): OfflineTtsCatalogModel | undefined {
	return OFFLINE_TTS_CATALOG.find((m) => m.id === id);
}

export function getRuntimeAssetForPlatform(platform: NodeJS.Platform = process.platform): SherpaRuntimeAsset | null {
	if (platform === "win32") return SHERPA_RUNTIME_ASSETS.win32;
	if (platform === "darwin") return SHERPA_RUNTIME_ASSETS.darwin;
	if (platform === "linux") return SHERPA_RUNTIME_ASSETS.linux;
	return null;
}

export interface StorageDirEnv {
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
	homeDir?: string;
}

/**
 * Resolves the OS-native local cache directory outside the Obsidian Vault
 * so large ONNX models never pollute Vault sync (Git / Obsidian Sync / iCloud).
 */
export function resolveDefaultTtsStorageDir(opts: StorageDirEnv = {}): string {
	const platform = opts.platform ?? process.platform;
	const env = opts.env ?? process.env;
	const home = opts.homeDir ?? os.homedir();

	let baseDir: string;
	if (platform === "win32") {
		baseDir = (env.LOCALAPPDATA ?? "").trim() || path.join(home, "AppData", "Local");
	} else if (platform === "darwin") {
		baseDir = path.join(home, "Library", "Caches");
	} else {
		baseDir = (env.XDG_DATA_HOME ?? "").trim() || path.join(home, ".local", "share");
	}
	return path.join(baseDir, "obsidian-selection-assistant", "tts");
}

export function resolveEffectiveTtsStorageDir(customDir: string, opts: StorageDirEnv = {}): string {
	const trimmed = (customDir ?? "").trim();
	if (!trimmed) return resolveDefaultTtsStorageDir(opts);
	const home = opts.homeDir ?? os.homedir();
	if (trimmed === "~") return path.normalize(home);
	if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
		const tail = (opts.platform ?? process.platform) === "win32" ? trimmed.slice(2) : trimmed.slice(2).replace(/\\/g, "/");
		return path.normalize(path.join(home, tail));
	}
	return path.normalize(trimmed);
}

export function getRuntimeInstallDir(storageDir: string): string {
	return path.join(storageDir, "runtime", `sherpa-onnx-${SHERPA_RUNTIME_VERSION}`);
}

export function getCatalogModelInstallDir(storageDir: string, modelId: string): string {
	return path.join(storageDir, "models", modelId);
}

/**
 * Rewrites an official GitHub download URL using an optional user-configured mirror prefix or template.
 * Supports:
 *   - "" -> returns officialUrl unchanged
 *   - "https://gh-proxy.org/" -> "https://gh-proxy.org/https://github.com/..."
 *   - "https://mirror.example.com/dl?u={url}" -> replaces "{url}" with encodeURIComponent? No, raw URL or template
 */
export function applyDownloadMirror(officialUrl: string, mirror: string): string {
	const clean = (mirror ?? "").trim();
	if (!clean) return officialUrl;
	if (clean.includes("{url}")) {
		return clean.replace(/\{url\}/g, officialUrl);
	}
	const base = clean.endsWith("/") ? clean : `${clean}/`;
	return `${base}${officialUrl}`;
}

export interface RuntimeInspectionResult {
	installed: boolean;
	runtimeDir: string;
	cApiLibPath: string;
	missingFiles: string[];
}

function findDirContainingAllFiles(rootDir: string, requiredFiles: readonly string[], maxDepth = 3): string | null {
	if (!rootDir || !existsSync(rootDir)) return null;
	const check = (dir: string, depth: number): string | null => {
		const hasAll = requiredFiles.every((f) => existsSync(path.join(dir, f)));
		if (hasAll) return dir;
		if (depth >= maxDepth) return null;
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return null;
		}
		// Prefer lib/ and bin/ directories first
		const dirs = entries
			.filter((e) => e.isDirectory())
			.sort((a, b) => {
				const pri = (n: string) => (n === "lib" || n === "bin" ? 0 : 1);
				return pri(a.name) - pri(b.name);
			});
		for (const entry of dirs) {
			const found = check(path.join(dir, entry.name), depth + 1);
			if (found) return found;
		}
		return null;
	};
	return check(rootDir, 0);
}

export function inspectSherpaRuntimeDir(
	installRoot: string,
	platform: NodeJS.Platform = process.platform,
): RuntimeInspectionResult {
	const asset = getRuntimeAssetForPlatform(platform);
	if (!asset) {
		return { installed: false, runtimeDir: installRoot, cApiLibPath: "", missingFiles: ["unsupported-platform"] };
	}
	const foundDir = findDirContainingAllFiles(installRoot, asset.requiredFiles, 3);
	if (foundDir) {
		return {
			installed: true,
			runtimeDir: path.normalize(foundDir),
			cApiLibPath: path.normalize(path.join(foundDir, asset.requiredFiles[0])),
			missingFiles: [],
		};
	}
	const missingFiles = asset.requiredFiles.filter((f) => !existsSync(path.join(installRoot, f)));
	return {
		installed: false,
		runtimeDir: path.normalize(installRoot),
		cApiLibPath: "",
		missingFiles,
	};
}

export interface InspectedLocalTtsModel {
	ok: true;
	rootDir: string;
	family: SherpaModelFamily;
	modelPath: string;
	voicesPath: string;
	tokensPath: string;
	dataDir: string;
	lexiconPath: string;
	vocoderPath: string;
	ruleFsts: string;
	ruleFars: string;
}

export interface InvalidLocalTtsModel {
	ok: false;
	error: string;
}

export type LocalTtsModelInspection = InspectedLocalTtsModel | InvalidLocalTtsModel;

function isDirectory(p: string): boolean {
	try {
		return statSync(p).isDirectory();
	} catch {
		return false;
	}
}

/**
 * Unwraps a single-subdirectory archive wrapper (e.g. models/foo/foo/tokens.txt -> models/foo/foo)
 * up to 2 levels deep until tokens.txt or *.onnx is found.
 */
function resolveModelContentRoot(rawDir: string): string | null {
	const norm = path.normalize(rawDir.trim());
	if (!norm || !isDirectory(norm)) return null;
	let cur = norm;
	for (let depth = 0; depth < 3; depth++) {
		let entries;
		try {
			entries = readdirSync(cur, { withFileTypes: true });
		} catch {
			return null;
		}
		const hasTokensOrOnnx = entries.some(
			(e) => e.isFile() && (e.name.toLowerCase() === "tokens.txt" || e.name.toLowerCase().endsWith(".onnx")),
		);
		if (hasTokensOrOnnx) return cur;
		const subDirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith("."));
		if (subDirs.length === 1) {
			cur = path.join(cur, subDirs[0].name);
			continue;
		}
		break;
	}
	return cur;
}

function pickPrimaryOnnx(files: string[], excludeVocoders = false): string {
	const onnx = files.filter((f) => {
		const low = f.toLowerCase();
		if (!low.endsWith(".onnx")) return false;
		if (excludeVocoders && /(vocos|hifigan|vocoder)/i.test(low)) return false;
		return true;
	});
	if (onnx.length === 0) return "";
	const preferred = [
		/^model\.int8\.onnx$/i,
		/^kokoro\.int8\.onnx$/i,
		/^model\.fp16\.onnx$/i,
		/^model\.onnx$/i,
		/^kokoro\.onnx$/i,
		/^model-steps-\d+\.onnx$/i,
		/\.int8\.onnx$/i,
		/\.onnx$/i,
	];
	for (const re of preferred) {
		const hit = onnx.find((f) => re.test(f));
		if (hit) return hit;
	}
	return onnx[0];
}

function collectRuleFsts(rootDir: string, files: string[]): string {
	const fsts = files.filter((f) => f.toLowerCase().endsWith(".fst"));
	if (fsts.length === 0) return "";
	const priority = (name: string): number => {
		const low = name.toLowerCase();
		if (low.startsWith("phone")) return 0;
		if (low.startsWith("date")) return 1;
		if (low.startsWith("number")) return 2;
		if (low.startsWith("new_heteronym")) return 3;
		return 10;
	};
	return [...fsts]
		.sort((a, b) => {
			const dp = priority(a) - priority(b);
			return dp !== 0 ? dp : a.localeCompare(b);
		})
		.map((f) => path.join(rootDir, f))
		.join(",");
}

function collectRuleFars(rootDir: string, files: string[]): string {
	const fars = files.filter((f) => f.toLowerCase().endsWith(".far")).sort();
	return fars.map((f) => path.join(rootDir, f)).join(",");
}

function collectKokoroLexicons(rootDir: string, files: string[]): string {
	const lowerMap = new Map(files.map((f) => [f.toLowerCase(), f]));
	const picked: string[] = [];
	const us = lowerMap.get("lexicon-us-en.txt");
	const gb = lowerMap.get("lexicon-gb-en.txt");
	const zh = lowerMap.get("lexicon-zh.txt");
	const plain = lowerMap.get("lexicon.txt");
	if (us) picked.push(path.join(rootDir, us));
	else if (gb) picked.push(path.join(rootDir, gb));
	if (zh) picked.push(path.join(rootDir, zh));
	if (picked.length === 0 && plain) picked.push(path.join(rootDir, plain));
	return picked.join(",");
}

/**
 * Auto-detects a local Sherpa-ONNX TTS model directory (supports Kokoro, Kitten, Matcha, and VITS/Piper/MeloTTS).
 */
export function inspectLocalTtsModelDir(rawDir: string): LocalTtsModelInspection {
	const trimmed = (rawDir ?? "").trim();
	if (!trimmed) {
		return { ok: false, error: "模型目录路径为空。" };
	}
	const rootDir = resolveModelContentRoot(trimmed);
	if (!rootDir) {
		return { ok: false, error: `找不到模型目录：${trimmed}` };
	}

	let entries;
	try {
		entries = readdirSync(rootDir, { withFileTypes: true });
	} catch {
		return { ok: false, error: `无法读取模型目录：${rootDir}` };
	}
	const files = entries.filter((e) => e.isFile()).map((e) => e.name);
	const lowerFileMap = new Map(files.map((f) => [f.toLowerCase(), f]));

	const tokensFile = lowerFileMap.get("tokens.txt");
	if (!tokensFile) {
		return { ok: false, error: `目录缺少 tokens.txt，不是有效的 Sherpa-ONNX TTS 模型目录：${rootDir}` };
	}
	const tokensPath = path.join(rootDir, tokensFile);
	const espeakCandidate = path.join(rootDir, "espeak-ng-data");
	const dataDir = isDirectory(espeakCandidate) ? espeakCandidate : "";
	const ruleFsts = collectRuleFsts(rootDir, files);
	const ruleFars = collectRuleFars(rootDir, files);

	const base = {
		ok: true as const,
		rootDir,
		tokensPath,
		dataDir,
		voicesPath: "",
		lexiconPath: "",
		vocoderPath: "",
		ruleFsts,
		ruleFars,
	};

	// 1. Kokoro / Kitten: has voices.bin
	const voicesFile = lowerFileMap.get("voices.bin");
	if (voicesFile) {
		const modelFile = pickPrimaryOnnx(files, true);
		if (!modelFile) {
			return { ok: false, error: `Kokoro/Kitten 目录缺少 .onnx 模型文件：${rootDir}` };
		}
		const voicesPath = path.join(rootDir, voicesFile);
		const dirBase = path.basename(rootDir).toLowerCase();
		const isKitten = dirBase.includes("kitten") || modelFile.toLowerCase().includes("kitten");
		return {
			...base,
			family: isKitten ? "kitten" : "kokoro",
			modelPath: path.join(rootDir, modelFile),
			voicesPath,
			lexiconPath: isKitten ? "" : collectKokoroLexicons(rootDir, files),
		};
	}

	const lexFile = lowerFileMap.get("lexicon.txt");
	const lexiconPath = lexFile ? path.join(rootDir, lexFile) : "";

	// 2. Matcha: has vocoder onnx + acoustic onnx
	const vocoderFile = files.find((f) => /(vocos|hifigan|vocoder).*\.onnx$/i.test(f));
	if (vocoderFile) {
		const acousticFile = pickPrimaryOnnx(files, true);
		if (!acousticFile) {
			return { ok: false, error: `Matcha 目录缺少声学模型 .onnx 文件：${rootDir}` };
		}
		return {
			...base,
			family: "matcha",
			modelPath: path.join(rootDir, acousticFile),
			lexiconPath,
			vocoderPath: path.join(rootDir, vocoderFile),
		};
	}

	// 3. VITS / Piper / MeloTTS / AISHELL3
	const vitsModelFile = pickPrimaryOnnx(files, false);
	if (!vitsModelFile) {
		return { ok: false, error: `目录中未找到 .onnx 语音模型文件：${rootDir}` };
	}
	return {
		...base,
		family: "vits",
		modelPath: path.join(rootDir, vitsModelFile),
		lexiconPath,
	};
}

export function mapTtsRateToSherpaSpeed(rate: number): number {
	const clampedRate = Math.max(-5, Math.min(5, Number.isFinite(rate) ? rate : 0));
	return Math.round((1.0 + clampedRate * 0.1) * 100) / 100;
}

export function resolveDefaultSherpaThreads(configuredThreads: number, cpuCount = os.cpus().length): number {
	if (configuredThreads > 0) return Math.min(16, Math.trunc(configuredThreads));
	const half = Math.floor(Math.max(1, cpuCount) / 2);
	return Math.max(2, Math.min(4, half));
}

export interface ResolveSherpaPayloadOptions extends StorageDirEnv {
	cpuCount?: number;
}

/**
 * Resolves the active Sherpa-ONNX model + runtime paths into a flat IPC payload for selection-helper.exe.
 * Returns null if ttsEngine !== "sherpa" or if the runtime or selected model is not installed/valid.
 */
export function resolveActiveSherpaPayload(
	settings: Pick<
		SelectionAssistantSettings,
		| "ttsEngine"
		| "ttsSherpaModelId"
		| "ttsSherpaSpeakerId"
		| "ttsSherpaThreads"
		| "ttsModelStorageDir"
		| "customTtsModels"
	>,
	opts: ResolveSherpaPayloadOptions = {},
): { payload: SherpaTtsPayload | null; reason: string } {
	if (settings.ttsEngine !== "sherpa") {
		return { payload: null, reason: "engine-system" };
	}
	const storageDir = resolveEffectiveTtsStorageDir(settings.ttsModelStorageDir, opts);
	const runtime = inspectSherpaRuntimeDir(getRuntimeInstallDir(storageDir), opts.platform);
	if (!runtime.installed) {
		return { payload: null, reason: "runtime-missing" };
	}
	const activeId = (settings.ttsSherpaModelId ?? "").trim();
	if (!activeId) {
		return { payload: null, reason: "no-model-selected" };
	}

	const catalogEntry = getCatalogModelById(activeId);
	let targetDir: string;
	let modelName: string;
	let zhSid = 0;
	let enSid = 0;
	if (catalogEntry) {
		targetDir = getCatalogModelInstallDir(storageDir, catalogEntry.id);
		modelName = catalogEntry.name;
		zhSid = catalogEntry.defaultZhSpeakerId;
		enSid = catalogEntry.defaultEnSpeakerId;
	} else {
		const customEntry: CustomTtsModelEntry | undefined = (settings.customTtsModels ?? []).find(
			(m) => m.id === activeId,
		);
		if (!customEntry) {
			return { payload: null, reason: "model-id-not-found" };
		}
		targetDir = customEntry.dirPath;
		modelName = customEntry.name;
	}

	const inspected = inspectLocalTtsModelDir(targetDir);
	if (!inspected.ok) {
		return { payload: null, reason: inspected.error };
	}

	return {
		payload: {
			enabled: true,
			modelId: activeId,
			modelName,
			runtimeDir: runtime.runtimeDir,
			family: inspected.family,
			modelPath: inspected.modelPath,
			voicesPath: inspected.voicesPath,
			tokensPath: inspected.tokensPath,
			dataDir: inspected.dataDir,
			lexiconPath: inspected.lexiconPath,
			vocoderPath: inspected.vocoderPath,
			ruleFsts: inspected.ruleFsts,
			ruleFars: inspected.ruleFars,
			speakerId: settings.ttsSherpaSpeakerId,
			zhSpeakerId: zhSid,
			enSpeakerId: enSid,
			threads: resolveDefaultSherpaThreads(settings.ttsSherpaThreads, opts.cpuCount),
			idleUnloadSec: SHERPA_IDLE_UNLOAD_SEC,
		},
		reason: "ok",
	};
}

export interface CatalogModelStatus {
	model: OfflineTtsCatalogModel;
	installed: boolean;
	installDir: string;
	isActive: boolean;
}

export function listCatalogModelStatuses(
	settings: Pick<SelectionAssistantSettings, "ttsEngine" | "ttsSherpaModelId" | "ttsModelStorageDir">,
	opts: StorageDirEnv = {},
): CatalogModelStatus[] {
	const storageDir = resolveEffectiveTtsStorageDir(settings.ttsModelStorageDir, opts);
	return OFFLINE_TTS_CATALOG.map((model) => {
		const installDir = getCatalogModelInstallDir(storageDir, model.id);
		const installed = inspectLocalTtsModelDir(installDir).ok;
		return {
			model,
			installed,
			installDir,
			isActive: settings.ttsEngine === "sherpa" && settings.ttsSherpaModelId === model.id,
		};
	});
}
