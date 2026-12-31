import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { FileSystemAdapter, type App } from "obsidian";
import { resolveMacCacheHelperPath, stageMacHelperBinary } from "./mac-helper-stage.ts";
export { resolveMacCacheHelperPath, stageMacHelperBinary };
import {
	DEFAULT_SCREENSHOT_HOTKEY,
	parseHotkeySpec,
	parseOptionalHotkeySpec,
	resolveDefaultPicturesDir,
	resolveEffectiveScreenshotDir,
	resolveThreeWayHotkeyCollisions,
} from "./capture-paths.ts";
import { parseHotkeySpec as parseFloatingHotkeySpec } from "./floating/hotkey.ts";
import { QUICK_CARD_LANGUAGES } from "./languages.ts";
import { resolveActiveSkinPreset } from "./skins.ts";
import { resolveActiveSherpaPayload } from "./offline-tts.ts";
import {
	clampScale,
	DEFAULT_SETTINGS,
	DEFAULT_TERMINALS,
	MAX_FONT_SCALE,
	MAX_TOOLBAR_SCALE,
	MIN_FONT_SCALE,
	MIN_TOOLBAR_SCALE,
	NdjsonLineParser,
	normalizeHexColor,
	normalizeProcessList,
	normalizeScreenshotTranslateEngine,
	normalizeToolbarHoverMap,
	normalizeToolbarOrder,
} from "./policy.ts";
import type {
	HelperEvent,
	SelectionAssistantSettings,
	SelfTestResult,
	SherpaRuntimeStatus,
	VoiceInfo,
} from "./types.ts";

export type { SherpaRuntimeStatus } from "./types.ts";
export type HelperState = "stopped" | "starting" | "running" | "error";

export interface HelperStatusSnapshot {
	state: HelperState;
	pid: number | null;
	mouseHookActive: boolean;
	kbdHookActive: boolean;
	voices: VoiceInfo[];
	ocrAvailable: boolean;
	ocrLanguages: string[];
	defaultPicturesDir: string;
	lastError: string;
	exePath: string;
	lastSelfTest: SelfTestResult | null;
	accessibilityTrusted: boolean;
	screenCaptureTrusted: boolean;
	sherpaStatus: SherpaRuntimeStatus;
}

export interface HelperBridgeCallbacks {
	onEvent: (ev: HelperEvent) => void;
	onStatusChange: (status: HelperStatusSnapshot) => void;
	onDiagnostic: (event: string, reason: string) => void;
}

const MAX_AUTO_RESTARTS = 3;
const RESTART_BACKOFF_MS = [1000, 3000, 6000];

export function buildConfigurePayload(
	settings: SelectionAssistantSettings,
	theme: "dark" | "light",
	defaultPicturesDir: string,
): Record<string, unknown> {
	const resolvedHotkeys = resolveThreeWayHotkeyCollisions({
		screenshotHotkey: settings.screenshotHotkey,
		screenshotTranslateHotkey: settings.screenshotTranslateHotkey,
		globalHotkey: settings.globalHotkey,
		globalHotkeyEnabled: Boolean(settings.globalHotkeyEnabled),
	});
	const parsedHotkey = parseHotkeySpec(resolvedHotkeys.screenshotHotkey);
	const hotkeySpec = parsedHotkey.valid ? parsedHotkey : parseHotkeySpec(DEFAULT_SCREENSHOT_HOTKEY);
	const screenshotHotkeyNorm = hotkeySpec.valid ? hotkeySpec.normalized : DEFAULT_SCREENSHOT_HOTKEY;
	const translateHotkeySpec = parseOptionalHotkeySpec(resolvedHotkeys.screenshotTranslateHotkey);
	const fSpec = parseFloatingHotkeySpec(resolvedHotkeys.globalHotkey || "Alt+A");
	const floatingAllowed = Boolean(
		settings.enabled &&
			resolvedHotkeys.globalHotkeyEnabled &&
			settings.enableGlobalHotkeyInThisVault &&
			fSpec.valid &&
			!resolvedHotkeys.floatingCollides,
	);
	const effectiveDir = resolveEffectiveScreenshotDir(settings.screenshotSaveDir, defaultPicturesDir);
	const activeSkin = resolveActiveSkinPreset(settings.skinCategory, settings.eastSkinId, settings.westSkinId);
	const sherpaResolved = resolveActiveSherpaPayload(settings);
	return {
		type: "configure",
		enabled: settings.enabled,
		dragEnabled: settings.dragEnabled,
		dblClickEnabled: settings.dblClickEnabled,
		selectAllToolbarEnabled: Boolean(settings.selectAllToolbarEnabled),
		compatFallbackEnabled: settings.compatFallbackEnabled,
		blacklist: normalizeProcessList(settings.blacklist),
		terminals: DEFAULT_TERMINALS,
		ttsVoice: settings.ttsVoice,
		ttsRate: settings.ttsRate,
		ttsVolume: settings.ttsVolume,
		sherpaTts: sherpaResolved.payload,
		toolbarScale: clampScale(settings.toolbarScale, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, DEFAULT_SETTINGS.toolbarScale),
		translationFontScale: clampScale(
			settings.translationFontScale,
			MIN_FONT_SCALE,
			MAX_FONT_SCALE,
			DEFAULT_SETTINGS.translationFontScale,
		),
		toolbarFontBold: Boolean(settings.toolbarFontBold),
		toolbarTextColor: normalizeHexColor(settings.toolbarTextColor),
		toolbarOrder: normalizeToolbarOrder(settings.toolbarOrder),
		toolbarHoverEnabled: Boolean(settings.toolbarHoverEnabled),
		toolbarHoverMap: normalizeToolbarHoverMap(settings.toolbarHoverMap),
		skinId: activeSkin ? activeSkin.id : "default",
		skinPalette: activeSkin ? activeSkin.colors : null,
		screenshotSaveDir: effectiveDir,
		screenshotWindowFocusEnabled: settings.screenshotWindowFocusEnabled,
		screenshotHotkey: screenshotHotkeyNorm,
		screenshotHotkeyCtrl: hotkeySpec.ctrl,
		screenshotHotkeyAlt: hotkeySpec.alt,
		screenshotHotkeyShift: hotkeySpec.shift,
		screenshotHotkeyWin: hotkeySpec.win,
		screenshotHotkeyVk: hotkeySpec.vk,
		screenshotHotkeyDirectCapture: settings.screenshotHotkeyDirectCapture,
		screenshotTranslateEngine: normalizeScreenshotTranslateEngine(settings.screenshotTranslateEngine),
		screenshotOcrLanguage: (settings.screenshotOcrLanguage ?? "").trim() || "auto",
		screenshotTranslateSaveImage: Boolean(settings.screenshotTranslateSaveImage),
		screenshotTranslateHotkey: translateHotkeySpec.normalized,
		screenshotTranslateHotkeyCtrl: translateHotkeySpec.ctrl,
		screenshotTranslateHotkeyAlt: translateHotkeySpec.alt,
		screenshotTranslateHotkeyShift: translateHotkeySpec.shift,
		screenshotTranslateHotkeyWin: translateHotkeySpec.win,
		screenshotTranslateHotkeyVk: translateHotkeySpec.vk,
		primaryTargetLanguage: settings.primaryTargetLanguage,
		secondaryTargetLanguage: settings.secondaryTargetLanguage,
		altRightClickToolbarEnabled: settings.altRightClickToolbarEnabled,
		floatingHotkeyEnabled: floatingAllowed,
		floatingHotkey: fSpec.valid && !resolvedHotkeys.floatingCollides ? fSpec.normalized : "",
		floatingHotkeyCtrl: fSpec.ctrl,
		floatingHotkeyAlt: fSpec.alt,
		floatingHotkeyShift: fSpec.shift,
		floatingHotkeyWin: fSpec.win,
		floatingHotkeyVk: fSpec.valid && !resolvedHotkeys.floatingCollides ? fSpec.vk : 0,
		floatingBypassProcesses: normalizeProcessList(settings.bypassProcesses),
		theme,
		languages: QUICK_CARD_LANGUAGES.map((l) => ({ code: l.code, label: l.label })),
	};
}

export class HelperBridge {
	private readonly app: App;
	private readonly pluginId: string;
	private readonly callbacks: HelperBridgeCallbacks;
	private readonly parser: NdjsonLineParser;

	private proc: ChildProcessWithoutNullStreams | null = null;
	private intentionalStop = false;
	private restartAttempts = 0;
	private restartTimer: ReturnType<typeof setTimeout> | null = null;
	private latestSettings: SelectionAssistantSettings | null = null;
	private latestTheme: "dark" | "light" = "dark";
	private pendingFolderPickers = new Map<string, (dir: string | null) => void>();

	private status: HelperStatusSnapshot = {
		state: "stopped",
		pid: null,
		mouseHookActive: false,
		kbdHookActive: false,
		voices: [],
		ocrAvailable: false,
		ocrLanguages: [],
		defaultPicturesDir: resolveDefaultPicturesDir(),
		lastError: "",
		exePath: "",
		lastSelfTest: null,
		accessibilityTrusted: process.platform === "win32",
		screenCaptureTrusted: process.platform === "win32",
		sherpaStatus: {
			ready: false,
			loaded: false,
			modelId: "",
			numSpeakers: 0,
			sampleRate: 0,
			error: "",
		},
	};

	constructor(app: App, pluginId: string, callbacks: HelperBridgeCallbacks) {
		this.app = app;
		this.pluginId = pluginId;
		this.callbacks = callbacks;
		this.parser = new NdjsonLineParser(() => {
			this.callbacks.onDiagnostic("error", "ndjson-line-overflow");
		});
		this.status.exePath = this.resolveHelperPath();
	}

	getStatus(): HelperStatusSnapshot {
		return {
			...this.status,
			voices: [...this.status.voices],
			ocrLanguages: [...this.status.ocrLanguages],
			sherpaStatus: { ...this.status.sherpaStatus },
		};
	}

	private resolveHelperPath(): string {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) return "";
		const binaryName = process.platform === "darwin" ? "selection-helper-darwin" : "selection-helper.exe";
		return path.join(adapter.getBasePath(), this.app.vault.configDir, "plugins", this.pluginId, binaryName);
	}

	private resolveSpawnableHelperPath(sourcePath: string): string {
		if (process.platform === "darwin") {
			return stageMacHelperBinary(sourcePath);
		}
		return sourcePath;
	}

	start(settings: SelectionAssistantSettings, theme: "dark" | "light"): void {
		this.latestSettings = settings;
		this.latestTheme = theme;
		this.intentionalStop = false;
		this.clearRestartTimer();

		if (process.platform !== "win32" && process.platform !== "darwin") {
			this.updateStatus({
				state: "error",
				lastError: "全局划词助手目前仅支持 Windows 与 macOS 桌面版 Obsidian。",
			});
			return;
		}

		if (this.proc && !this.proc.killed) {
			this.configure(settings, theme);
			return;
		}

		const sourceExePath = this.resolveHelperPath();
		this.status.exePath = sourceExePath;
		if (!sourceExePath || !existsSync(sourceExePath)) {
			this.markInactive("error", `找不到原生划词助手文件：${sourceExePath || "(unknown)"}`);
			this.callbacks.onDiagnostic("error", "helper-binary-missing");
			return;
		}

		let exePath: string;
		try {
			exePath = this.resolveSpawnableHelperPath(sourceExePath);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.updateStatus({ state: "error", lastError: `暂存 macOS helper 至本地缓存失败：${msg}` });
			this.callbacks.onDiagnostic("error", "helper-stage-failed");
			return;
		}
		this.status.exePath = exePath;

		this.parser.reset();
		this.updateStatus({ state: "starting", lastError: "", pid: null });

		const obsidianMainPid = typeof process.ppid === "number" && process.ppid > 0 ? process.ppid : process.pid;
		let child: ChildProcessWithoutNullStreams;
		try {
			child = spawn(exePath, ["--parent-pid", String(process.pid), "--obsidian-pid", String(obsidianMainPid)], {
				windowsHide: true,
				stdio: ["pipe", "pipe", "pipe"],
			});
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.updateStatus({ state: "error", lastError: `启动 helper 失败：${msg}` });
			this.callbacks.onDiagnostic("error", "helper-spawn-failed");
			return;
		}

		this.proc = child;
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");

		child.stdout.on("data", (chunk: string) => {
			for (const ev of this.parser.push(chunk)) {
				this.handleHelperEvent(ev);
			}
		});

		let stderrTail = "";
		let stderrLineBuf = "";
		child.stderr.on("data", (chunk: string) => {
			if (this.proc !== child) return;
			stderrTail = (stderrTail + chunk).slice(-400);
			stderrLineBuf = (stderrLineBuf + chunk).slice(-4096);
			const lines = stderrLineBuf.split(/\r?\n/);
			stderrLineBuf = lines.pop() ?? "";
			for (const rawLine of lines) {
				const line = rawLine.trim();
				if (!line) continue;
				if (line.startsWith("[ui-exception]") || line.startsWith("[unhandled]")) {
					console.error("[selection-assistant helper]", line);
					this.callbacks.onDiagnostic("error", `helper:${line.slice(0, 100)}`);
				}
			}
		});

		child.on("error", (err) => {
			if (this.proc !== child) return;
			this.proc = null;
			this.markInactive("error", `helper 进程错误：${err.message}`);
			this.callbacks.onDiagnostic("error", "helper-process-error");
		});

		child.on("exit", (code, signal) => {
			if (this.proc !== child) return;
			this.proc = null;
			if (this.intentionalStop) {
				this.markInactive("stopped");
				return;
			}
			const detail = stderrTail.trim() || `exit code=${code ?? "null"} signal=${signal ?? "null"}`;
			this.markInactive("error", `helper 意外退出 (${detail})`);
			this.callbacks.onDiagnostic("error", `helper-exited:${code ?? "null"}`);
			this.scheduleRestart();
		});
	}

	restart(settings: SelectionAssistantSettings, theme: "dark" | "light"): void {
		this.restartAttempts = 0;
		this.stop();
		this.intentionalStop = false;
		this.restartTimer = setTimeout(() => {
			this.restartTimer = null;
			if (!this.intentionalStop) {
				this.start(settings, theme);
			}
		}, 120);
	}

	stop(): void {
		this.intentionalStop = true;
		this.clearRestartTimer();
		for (const resolve of this.pendingFolderPickers.values()) {
			try {
				resolve(null);
			} catch {
				// ignore
			}
		}
		this.pendingFolderPickers.clear();
		const child = this.proc;
		this.proc = null;
		if (child && child.exitCode === null && child.signalCode === null) {
			try {
				this.sendRaw(child, { type: "shutdown" });
				child.stdin.end();
			} catch {
				// ignore broken pipe
			}
			setTimeout(() => {
				if (child.exitCode === null && child.signalCode === null) {
					try {
						child.kill();
					} catch {
						// ignore
					}
				}
			}, 600);
		}
		this.markInactive("stopped");
	}

	configure(settings: SelectionAssistantSettings, theme: "dark" | "light"): void {
		this.latestSettings = settings;
		this.latestTheme = theme;
		this.send(buildConfigurePayload(settings, theme, this.status.defaultPicturesDir));
	}

	pickFolder(initialDir: string): Promise<string | null> {
		const requestId = `pick-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		return new Promise((resolve) => {
			let settled = false;
			const finish = (dir: string | null) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				this.pendingFolderPickers.delete(requestId);
				resolve(dir);
			};
			const timer = setTimeout(() => finish(null), 120_000);
			this.pendingFolderPickers.set(requestId, finish);
			const sent = this.send({ type: "pick_folder", requestId, initialDir });
			if (!sent) {
				finish(null);
			}
		});
	}

	send(payload: Record<string, unknown>): boolean {
		if (!this.proc || this.proc.killed || !this.proc.stdin.writable) return false;
		return this.sendRaw(this.proc, payload);
	}

	requestSelfTest(): boolean {
		return this.send({ type: "self_test" });
	}

	requestAccessibility(): boolean {
		return this.send({ type: "request_accessibility" });
	}

	notifyObsidianGesture(trigger: "drag" | "dblclick" | "select_all", x: number, y: number): boolean {
		return this.send({ type: "obsidian_gesture", trigger, x: Math.round(x), y: Math.round(y) });
	}

	unloadSherpa(): boolean {
		return this.send({ type: "unload_sherpa" });
	}

	syncFloatingCardHwnds(hwnds: readonly number[]): boolean {
		const clean = Array.from(
			new Set(
				hwnds
					.map((h) => Math.trunc(h))
					.filter((h) => Number.isFinite(h) && h > 0),
			),
		);
		return this.send({ type: "sync_card_hwnds", hwnds: clean });
	}

	focusHwnd(hwnd: number, topmost?: boolean): boolean {
		const clean = Math.trunc(hwnd);
		if (!Number.isFinite(clean) || clean <= 0) return false;
		return this.send({
			type: "focus_hwnd",
			hwnd: clean,
			...(typeof topmost === "boolean" ? { topmost } : {}),
		});
	}

	setTopmost(hwnd: number, topmost: boolean): boolean {
		const clean = Math.trunc(hwnd);
		if (!Number.isFinite(clean) || clean <= 0) return false;
		return this.send({
			type: "set_topmost",
			hwnd: clean,
			topmost: Boolean(topmost),
		});
	}

	private sendRaw(child: ChildProcessWithoutNullStreams, payload: Record<string, unknown>): boolean {
		try {
			child.stdin.write(`${JSON.stringify(payload)}\n`, "utf8");
			return true;
		} catch {
			return false;
		}
	}

	private handleHelperEvent(ev: HelperEvent): void {
		switch (ev.type) {
			case "ready": {
				this.restartAttempts = 0;
				const resolvedPics = resolveDefaultPicturesDir({ helperPicturesDir: ev.defaultPicturesDir });
				const ocrLanguages = Array.isArray(ev.ocrLanguages)
					? ev.ocrLanguages.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
					: [];
				this.updateStatus({
					state: "running",
					pid: ev.pid,
					mouseHookActive: ev.mouseHookActive,
					kbdHookActive: ev.kbdHookActive,
					voices: Array.isArray(ev.voices) ? ev.voices : [],
					ocrAvailable: Boolean(ev.ocrAvailable),
					ocrLanguages,
					defaultPicturesDir: resolvedPics,
					accessibilityTrusted:
						typeof ev.accessibilityTrusted === "boolean"
							? ev.accessibilityTrusted
							: process.platform === "win32",
					screenCaptureTrusted:
						typeof ev.screenCaptureTrusted === "boolean"
							? ev.screenCaptureTrusted
							: process.platform === "win32",
					lastError: "",
				});
				if (this.latestSettings) {
					this.configure(this.latestSettings, this.latestTheme);
				}
				break;
			}
			case "self_test_result":
				this.updateStatus({
					lastSelfTest: ev,
					...(typeof ev.accessibilityTrusted === "boolean"
						? { accessibilityTrusted: ev.accessibilityTrusted }
						: {}),
					...(typeof ev.screenCaptureTrusted === "boolean"
						? { screenCaptureTrusted: ev.screenCaptureTrusted }
						: {}),
				});
				break;
			case "sherpa_status":
				this.updateStatus({
					sherpaStatus: {
						ready: Boolean(ev.ready),
						loaded: Boolean(ev.loaded),
						modelId: ev.modelId ?? "",
						numSpeakers: typeof ev.numSpeakers === "number" ? ev.numSpeakers : 0,
						sampleRate: typeof ev.sampleRate === "number" ? ev.sampleRate : 0,
						error: ev.error ?? "",
					},
				});
				break;
			case "folder_picked": {
				const cb = this.pendingFolderPickers.get(ev.requestId);
				this.pendingFolderPickers.delete(ev.requestId);
				cb?.(ev.ok && ev.path ? ev.path : null);
				break;
			}
		}
		this.callbacks.onEvent(ev);
	}

	private scheduleRestart(): void {
		if (this.intentionalStop || !this.latestSettings) return;
		if (this.restartAttempts >= MAX_AUTO_RESTARTS) {
			this.callbacks.onDiagnostic("error", "helper-restart-cap-reached");
			return;
		}
		const delay = RESTART_BACKOFF_MS[this.restartAttempts] ?? 6000;
		this.restartAttempts++;
		this.clearRestartTimer();
		this.restartTimer = setTimeout(() => {
			if (!this.intentionalStop && this.latestSettings) {
				this.start(this.latestSettings, this.latestTheme);
			}
		}, delay);
	}

	private clearRestartTimer(): void {
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = null;
		}
	}

	private markInactive(state: "stopped" | "error", lastError?: string): void {
		this.updateStatus({
			state,
			pid: null,
			mouseHookActive: false,
			kbdHookActive: false,
			...(lastError !== undefined ? { lastError } : {}),
		});
	}

	private updateStatus(patch: Partial<HelperStatusSnapshot>): void {
		this.status = { ...this.status, ...patch };
		this.callbacks.onStatusChange(this.getStatus());
	}
}
