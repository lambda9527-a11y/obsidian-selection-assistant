import { FileSystemAdapter, Notice, Plugin } from "obsidian";
import {
	DEFAULT_SCREENSHOT_HOTKEY,
	normalizeHotkeyString,
	normalizeOptionalHotkeyString,
	resolveEffectiveScreenshotDir,
} from "./capture-paths.ts";
import { readAndEncodeClipboardImage } from "./clipboard-image.ts";
import { normalizeSkinCategory, normalizeSkinId } from "./skins.ts";
import {
	resolveConnection,
	resolveEndpoint,
	resolveVisionConnection,
	type ApiKeys,
	type Connection,
	type Endpoint,
} from "./connection.ts";
import { detectLanguage, type Detection } from "./detect.ts";
import { HelperBridge, type HelperStatusSnapshot } from "./helper-bridge.ts";
import {
	InAppOverlayManager,
	InAppSpeechController,
	type InAppCardErrorAction,
} from "./in-app-overlay.ts";
import { getLanguage, LANGUAGES, resolveSmartTargetLanguage, type Language } from "./languages.ts";
import {
	probeObsidianContentRect,
	probeObsidianSelection,
	probeObsidianSubRegions,
	readObsidianSelection,
	replaceObsidianSelection,
	type TargetWindowBounds,
} from "./obsidian-bridge.ts";
import {
	getCatalogModelById,
	getRuntimeInstallDir,
	inspectLocalTtsModelDir,
	inspectSherpaRuntimeDir,
	resolveActiveSherpaPayload,
	resolveEffectiveTtsStorageDir,
	type RuntimeInspectionResult,
} from "./offline-tts.ts";
import { OfflineTtsDownloadManager } from "./offline-tts-downloader.ts";
import {
	canOfferReplace,
	clampScale,
	classifyTranslationError,
	DEFAULT_SETTINGS,
	DiagnosticBuffer,
	MAX_FONT_SCALE,
	MAX_TOOLBAR_SCALE,
	MIN_FONT_SCALE,
	MIN_TOOLBAR_SCALE,
	normalizeCustomTtsModels,
	normalizeDownloadMirror,
	normalizeHexColor,
	normalizeProcessList,
	normalizeScreenshotTranslateEngine,
	normalizeSherpaSpeakerId,
	normalizeSherpaThreads,
	normalizeTtsEngine,
	resolveToolbarLayout,
} from "./policy.ts";
import { isWordLookupCandidate } from "./prompt.ts";
import { SelectionAssistantSettingTab } from "./settings-tab.ts";
import type { SettingsTabId } from "./settings-tabs-meta.ts";
import {
	discoverLocalSkills,
	normalizeCustomPrompt,
	normalizeCustomTranslationSkills,
	normalizeSkillPathList,
	resolveActiveTranslationSkills,
	type DiscoveredSkill,
} from "./translation-skills.ts";
import { startImageTranslation, startSelectionTranslation } from "./translator.ts";
import {
	DEFAULT_IDLE_TIMEOUT_MS,
	DEFAULT_MAX_REASONING_WITHOUT_TEXT_MS,
	DEFAULT_MAX_TOTAL_TIMEOUT_MS,
	DEFAULT_STREAM_STALL_NOTICE_MS,
	DEFAULT_STREAM_STALL_TIMEOUT_MS,
	DEFAULT_VISION_IDLE_TIMEOUT_MS,
	formatStreamTimeoutMessage,
	StreamWatchdog,
	type StreamTimeoutReason,
} from "./stream-watchdog.ts";
import {
	TranslationCancelled,
	type ActiveSkillInstruction,
	type CardActionMode,
	type CustomTtsModelEntry,
	type DiagnosticRecord,
	type Editability,
	type HelperEvent,
	type ImageInput,
	type ScreenshotTranslateEngine,
	type SelectionAssistantSettings,
	type SherpaTtsPayload,
	type TranslationJob,
} from "./types.ts";

const CARD_ACTION_META: Record<CardActionMode, { title: string; doneEvent: string }> = {
	translate: { title: "翻译", doneEvent: "translated" },
	summary: { title: "总结", doneEvent: "summarized" },
	optimize_prompt: { title: "提示词优化", doneEvent: "optimized_prompt" },
	explain: { title: "解释", doneEvent: "explained" },
};

function formatErrorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function isCardActionMode(action: string): action is CardActionMode {
	return action === "translate" || action === "summary" || action === "optimize_prompt" || action === "explain";
}

function extractWindowBounds(ev: {
	winX?: number;
	winY?: number;
	winW?: number;
	winH?: number;
}): TargetWindowBounds | undefined {
	if (
		typeof ev.winX === "number" &&
		typeof ev.winY === "number" &&
		typeof ev.winW === "number" &&
		typeof ev.winH === "number"
	) {
		return { x: ev.winX, y: ev.winY, w: ev.winW, h: ev.winH };
	}
	return undefined;
}

function hydrateSettings(
	saved: Partial<SelectionAssistantSettings> | null,
	vaultBase: string | undefined,
): { settings: SelectionAssistantSettings; migrated: boolean } {
	const boolOr = (val: unknown, fallback: boolean): boolean => (typeof val === "boolean" ? val : fallback);
	const trimmedStr = (val: unknown): string => (typeof val === "string" ? val.trim() : "");
	const layout = resolveToolbarLayout(saved);
	const screenshotHotkey = normalizeHotkeyString(saved?.screenshotHotkey, DEFAULT_SCREENSHOT_HOTKEY);
	return {
		migrated: layout.migrated,
		settings: {
			...DEFAULT_SETTINGS,
			...saved,
			toolbarScale: clampScale(saved?.toolbarScale, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, DEFAULT_SETTINGS.toolbarScale),
			translationFontScale: clampScale(
				saved?.translationFontScale,
				MIN_FONT_SCALE,
				MAX_FONT_SCALE,
				DEFAULT_SETTINGS.translationFontScale,
			),
			toolbarFontBold: boolOr(saved?.toolbarFontBold, DEFAULT_SETTINGS.toolbarFontBold),
			toolbarTextColor: normalizeHexColor(saved?.toolbarTextColor),
			toolbarOrder: layout.toolbarOrder,
			toolbarHoverEnabled: layout.toolbarHoverEnabled,
			toolbarHoverMap: layout.toolbarHoverMap,
			toolbarLayoutVersion: layout.toolbarLayoutVersion,
			translationCustomPrompt:
				typeof saved?.translationCustomPrompt === "string"
					? normalizeCustomPrompt(saved.translationCustomPrompt)
					: DEFAULT_SETTINGS.translationCustomPrompt,
			wordDictionaryCardEnabled: boolOr(
				saved?.wordDictionaryCardEnabled,
				DEFAULT_SETTINGS.wordDictionaryCardEnabled,
			),
			enabledSkillPaths: normalizeSkillPathList(saved?.enabledSkillPaths, { vaultBasePath: vaultBase }),
			extraSkillPaths: normalizeSkillPathList(saved?.extraSkillPaths, { vaultBasePath: vaultBase }),
			customTranslationSkills: normalizeCustomTranslationSkills(saved?.customTranslationSkills),
			ttsEngine: normalizeTtsEngine(saved?.ttsEngine),
			ttsSherpaModelId: trimmedStr(saved?.ttsSherpaModelId),
			ttsSherpaSpeakerId: normalizeSherpaSpeakerId(saved?.ttsSherpaSpeakerId),
			ttsSherpaThreads: normalizeSherpaThreads(saved?.ttsSherpaThreads),
			ttsModelStorageDir: trimmedStr(saved?.ttsModelStorageDir),
			ttsDownloadMirror: normalizeDownloadMirror(saved?.ttsDownloadMirror),
			customTtsModels: normalizeCustomTtsModels(saved?.customTtsModels),
			skinCategory: normalizeSkinCategory(saved?.skinCategory),
			eastSkinId: normalizeSkinId("east", saved?.eastSkinId),
			westSkinId: normalizeSkinId("west", saved?.westSkinId),
			screenshotSaveDir: trimmedStr(saved?.screenshotSaveDir),
			screenshotWindowFocusEnabled: boolOr(
				saved?.screenshotWindowFocusEnabled,
				DEFAULT_SETTINGS.screenshotWindowFocusEnabled,
			),
			screenshotHotkey,
			screenshotHotkeyDirectCapture: boolOr(
				saved?.screenshotHotkeyDirectCapture,
				DEFAULT_SETTINGS.screenshotHotkeyDirectCapture,
			),
			screenshotTranslateEngine: normalizeScreenshotTranslateEngine(saved?.screenshotTranslateEngine),
			screenshotVisionUseMain: boolOr(saved?.screenshotVisionUseMain, DEFAULT_SETTINGS.screenshotVisionUseMain),
			screenshotVisionApiFormat: saved?.screenshotVisionApiFormat === "anthropic" ? "anthropic" : "openai",
			screenshotVisionEndpoint: trimmedStr(saved?.screenshotVisionEndpoint),
			screenshotVisionApiKeySecret: trimmedStr(saved?.screenshotVisionApiKeySecret),
			screenshotVisionModel: trimmedStr(saved?.screenshotVisionModel),
			screenshotTranslateHotkey: normalizeOptionalHotkeyString(saved?.screenshotTranslateHotkey, screenshotHotkey),
			screenshotOcrLanguage: trimmedStr(saved?.screenshotOcrLanguage) || DEFAULT_SETTINGS.screenshotOcrLanguage,
			screenshotTranslateSaveImage: boolOr(
				saved?.screenshotTranslateSaveImage,
				DEFAULT_SETTINGS.screenshotTranslateSaveImage,
			),
			altRightClickToolbarEnabled: boolOr(
				saved?.altRightClickToolbarEnabled,
				DEFAULT_SETTINGS.altRightClickToolbarEnabled,
			),
			blacklist: normalizeProcessList(Array.isArray(saved?.blacklist) ? saved.blacklist : DEFAULT_SETTINGS.blacklist),
		},
	};
}

interface ActiveTranslationSession {
	token: string;
	host: "companion" | "inapp";
	sessionKind: "selection" | "screenshot";
	screenshotEngine?: ScreenshotTranslateEngine;
	mode: CardActionMode;
	/** Kept strictly in volatile RAM for re-translation on target switch; cleared on dismiss/replace/cancel. */
	sourceText: string;
	/** Volatile screenshot payload for vision re-translation on target switch; dropped on clearActiveSession. */
	image?: ImageInput;
	targetWindow?: Window;
	explicitTargetSelected?: boolean;
	allowEngineSwitch?: boolean;
	detection: Detection;
	processName: string;
	editability: Editability;
	isObsidian: boolean;
	lastTarget: Language;
	job?: TranslationJob;
}

export default class SelectionAssistantPlugin extends Plugin {
	settings: SelectionAssistantSettings = { ...DEFAULT_SETTINGS };
	readonly diagnostics = new DiagnosticBuffer(40);
	readonly ttsDownloader = new OfflineTtsDownloadManager();

	private helper!: HelperBridge;
	private inAppOverlay!: InAppOverlayManager;
	private testSpeech!: InAppSpeechController;
	private settingTab?: SelectionAssistantSettingTab;
	private popoutDisposers = new Map<Window, () => void>();
	private macGestureDisposers = new Map<Window, () => void>();
	private wasCompanionRunning = false;
	private statusBarEl?: HTMLElement;
	private activeSession: ActiveTranslationSession | null = null;
	private clipboardImageSeq = 0;
	private diagListeners = new Set<() => void>();
	private uiPrefsListeners = new Set<() => void>();
	private saveTimer: ReturnType<typeof setTimeout> | null = null;

	async onload(): Promise<void> {
		const saved = (await this.loadData()) as Partial<SelectionAssistantSettings> | null;
		const hydrated = hydrateSettings(saved, this.getVaultBasePath());
		this.settings = hydrated.settings;
		if (hydrated.migrated) {
			this.scheduleSaveSettings(1000);
		}

		this.testSpeech = new InAppSpeechController({
			onError: (msg) => {
				new Notice(msg);
				this.recordDiagnostic({
					event: "tts_error",
					reason: msg,
					processName: "obsidian",
					strategy: "inapp",
				});
			},
		});

		this.helper = new HelperBridge(this.app, this.manifest.id, {
			onEvent: (ev) => this.handleHelperEvent(ev),
			onStatusChange: (status) => {
				const nowRunning = status.state === "running";
				if (nowRunning && !this.wasCompanionRunning) {
					if (this.activeSession?.host === "inapp") {
						this.clearActiveSession(true);
					}
					this.inAppOverlay?.dismissAll();
				}
				this.wasCompanionRunning = nowRunning;
				this.updateStatusBar();
				this.notifyDiagnostics();
			},
			onDiagnostic: (event, reason) => {
				this.recordDiagnostic({ event, reason });
			},
		});

		this.inAppOverlay = new InAppOverlayManager({
			app: this.app,
			getSettings: () => this.settings,
			isDarkTheme: () => this.currentTheme() === "dark",
			isYieldedToCompanion: () => this.helper.getStatus().state === "running",
			onStartAiAction: (req) => this.handleInAppAiAction(req),
			onRetry: () => this.handleInAppRetry(),
			onRetranslate: (targetLangCode) => this.handleInAppRetranslate(targetLangCode),
			onOpenSettings: (tab) => this.openPluginSettings(tab),
			onCancelAiAction: () => {
				if (this.activeSession?.host === "inapp") {
					this.clearActiveSession(true);
				}
			},
			onReplaceText: (text) => {
				const res = replaceObsidianSelection(this.app, text);
				this.recordDiagnostic({
					event: "replace",
					reason: res.reason,
					processName: "obsidian",
					strategy: "inapp",
					editability: "editable",
				});
				if (res.ok && this.activeSession?.host === "inapp") {
					this.clearActiveSession(false);
				}
				return res;
			},
			onDiagnostic: (event, reason) => {
				this.recordDiagnostic({
					event,
					reason,
					processName: "obsidian",
					strategy: "inapp",
				});
			},
		});

		this.register(this.inAppOverlay.attachWindow(window));
		if (process.platform === "darwin") {
			this.register(this.attachMacGestureNotifier(window));
		}
		this.registerEvent(
			this.app.workspace.on("window-open", (_workspaceWin, win) => {
				const detach = this.inAppOverlay.attachWindow(win);
				this.popoutDisposers.set(win, detach);
				if (process.platform === "darwin") {
					this.macGestureDisposers.set(win, this.attachMacGestureNotifier(win));
				}
			}),
		);
		this.registerEvent(
			this.app.workspace.on("window-close", (_workspaceWin, win) => {
				const detach = this.popoutDisposers.get(win);
				if (detach) {
					this.popoutDisposers.delete(win);
					detach();
				}
				const detachMac = this.macGestureDisposers.get(win);
				if (detachMac) {
					this.macGestureDisposers.delete(win);
					detachMac();
				}
			}),
		);

		this.settingTab = new SelectionAssistantSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);

		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass("sa-status-item");
		this.statusBarEl.addEventListener("click", () => {
			void this.toggleEnabled();
		});
		this.updateStatusBar();

		this.addCommand({
			id: "toggle-selection-assistant",
			name: "Toggle global selection assistant (开启/暂停划词翻译朗读)",
			callback: () => {
				void this.toggleEnabled();
			},
		});

		this.addCommand({
			id: "translate-selection",
			name: "Translate current selection (翻译选中文本)",
			callback: () => this.runSelectionCommand("translate"),
		});

		this.addCommand({
			id: "explain-selection",
			name: "Explain selected text (解释选中文本)",
			callback: () => this.runSelectionCommand("explain"),
		});

		this.addCommand({
			id: "summarize-selection",
			name: "Summarize current selection (总结选中文本)",
			callback: () => this.runSelectionCommand("summary"),
		});

		this.addCommand({
			id: "optimize-prompt",
			name: "Optimize selected prompt (优化选中提示词)",
			callback: () => this.runSelectionCommand("optimize_prompt"),
		});

		this.addCommand({
			id: "read-aloud",
			name: "Read selected text aloud (朗读选中文本)",
			callback: () => this.runSelectionCommand("speak"),
		});

		this.addCommand({
			id: "stop-read-aloud",
			name: "Stop read aloud (停止朗读)",
			callback: () => this.stopSpeak(),
		});

		this.addCommand({
			id: "restart-selection-helper",
			name: "Restart native selection helper (重启划词助手)",
			callback: () => {
				this.restartHelper();
				new Notice("正在重启划词助手…");
			},
		});

		this.addCommand({
			id: "open-screenshot-capture",
			name: "Start full-screen screenshot capture (开启全屏截图)",
			callback: () => {
				this.runWhenEnabledAndHelperReady(() => this.startScreenshotCapture(), "Helper 当前未运行，无法启动截图。");
			},
		});

		this.addCommand({
			id: "start-screenshot-translate",
			name: "Start screenshot translation (开启截图翻译)",
			callback: () => {
				this.runWhenEnabledAndHelperReady(
					() => this.startScreenshotTranslate(),
					"Helper 当前未运行，无法启动截图翻译。",
				);
			},
		});

		this.addCommand({
			id: "translate-clipboard-image",
			name: "Translate clipboard image (翻译剪贴板图片)",
			callback: () => {
				void this.handleTranslateClipboardImage();
			},
		});

		this.addCommand({
			id: "show-quick-toolbar",
			name: "Show quick screenshot toolbar (呼出截图浮栏)",
			callback: () => {
				this.runWhenEnabledAndHelperReady(() => this.showQuickToolbar(), "Helper 当前未运行，无法呼出浮栏。");
			},
		});

		this.registerEvent(
			this.app.workspace.on("css-change", () => {
				this.syncHelperState();
			}),
		);

		this.helper.start(this.settings, this.currentTheme());
	}

	onunload(): void {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
			void this.saveSettings();
		}
		this.clearActiveSession(true);
		this.testSpeech?.stop();
		for (const detach of this.macGestureDisposers.values()) {
			try {
				detach();
			} catch {
				// ignore
			}
		}
		this.macGestureDisposers.clear();
		this.popoutDisposers.clear();
		this.inAppOverlay?.destroy();
		this.ttsDownloader.cancelAll();
		this.helper?.stop();
	}

	async saveSettings(): Promise<void> {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		await this.saveData(this.settings);
	}

	scheduleSaveSettings(delayMs = 250): void {
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			void this.saveData(this.settings);
		}, delayMs);
	}

	private async toggleEnabled(): Promise<void> {
		this.settings.enabled = !this.settings.enabled;
		await this.saveSettings();
		this.syncHelperState();
		new Notice(this.settings.enabled ? "划词翻译/朗读助手：已开启" : "划词翻译/朗读助手：已暂停");
	}

	getConnection(): Connection {
		return resolveConnection(this.settings, this.apiKeys());
	}

	getVisionConnection(): Connection {
		return resolveVisionConnection(this.settings, this.apiKeys());
	}

	getEndpoint(): Endpoint {
		return resolveEndpoint(this.settings, this.apiKeys());
	}

	getHelperStatus(): HelperStatusSnapshot {
		return this.helper.getStatus();
	}

	getVaultBasePath(): string | undefined {
		const adapter = this.app.vault.adapter;
		return adapter instanceof FileSystemAdapter ? adapter.getBasePath() : undefined;
	}

	discoverAvailableSkills(): DiscoveredSkill[] {
		return discoverLocalSkills({
			vaultBasePath: this.getVaultBasePath(),
			extraPaths: this.settings.extraSkillPaths,
		});
	}

	onDiagnosticsUpdated(fn: () => void): () => void {
		this.diagListeners.add(fn);
		return () => this.diagListeners.delete(fn);
	}

	onUiPrefsUpdated(fn: () => void): () => void {
		this.uiPrefsListeners.add(fn);
		return () => this.uiPrefsListeners.delete(fn);
	}

	syncOverlayPreferences(): void {
		this.inAppOverlay?.refreshAppearance();
		const st = this.helper.getStatus().state;
		if (st !== "stopped" && st !== "error") {
			this.helper.configure(this.settings, this.currentTheme());
		}
	}

	clearDiagnostics(): void {
		this.diagnostics.clear();
		this.notifyDiagnostics();
	}

	syncHelperState(): void {
		const theme = this.currentTheme();
		this.inAppOverlay?.refreshAppearance();
		if (!this.settings.enabled) {
			this.clearActiveSession(true);
			this.inAppOverlay?.dismissAll();
			this.inAppOverlay?.stopSpeech();
			this.testSpeech?.stop();
		}
		if (this.helper.getStatus().state === "stopped" || this.helper.getStatus().state === "error") {
			if (this.settings.enabled) {
				this.helper.start(this.settings, theme);
			}
		} else {
			this.helper.configure(this.settings, theme);
		}
		this.updateStatusBar();
		this.notifyDiagnostics();
	}

	restartHelper(): void {
		this.clearActiveSession(true);
		this.inAppOverlay?.dismissAll();
		this.helper.restart(this.settings, this.currentTheme());
	}

	requestHelperAccessibility(): void {
		if (!this.helper.requestAccessibility()) {
			new Notice("Helper 当前未运行，请先重启 Helper。");
			return;
		}
		new Notice("已请求 macOS 辅助功能权限：请在「系统设置 → 隐私与安全性 → 辅助功能」中启用 Obsidian（若列表中显示 selection-helper-darwin 也请一并开启），授权后 1 秒内自动生效。");
	}

	runHelperSelfTest(): void {
		const sent = this.helper.requestSelfTest();
		if (!sent) {
			new Notice("Helper 当前未运行，请先重启 Helper。");
		}
	}

	testSpeak(): void {
		const sample = "你好，划词翻译与本地离线朗读已就绪。Selection assistant is ready.";
		if (this.helper.getStatus().state === "running") {
			this.helper.send({
				type: "speak",
				text: sample,
				voice: this.settings.ttsVoice,
				rate: this.settings.ttsRate,
				volume: this.settings.ttsVolume,
			});
			return;
		}
		this.inAppOverlay?.stopSpeech();
		const targetWin = typeof activeWindow !== "undefined" ? activeWindow : window;
		this.testSpeech.speak(
			targetWin,
			sample,
			"selection",
			"zh-Hans",
			this.settings.ttsRate,
			this.settings.ttsVolume,
			this.settings.ttsVoice,
		);
	}

	stopSpeak(): void {
		if (this.helper.getStatus().state === "running") {
			this.helper.send({ type: "stop_speak" });
		}
		this.inAppOverlay?.stopSpeech();
		this.testSpeech?.stop();
	}

	previewOverlayUi(): void {
		if (this.helper.getStatus().state === "running") {
			this.helper.send({ type: "preview_ui" });
			return;
		}
		this.clearActiveSession(true);
		this.inAppOverlay?.showPreview();
	}

	dismissOverlayUi(): void {
		this.inAppOverlay?.dismissAll();
		this.helper.send({ type: "dismiss" });
	}

	getDefaultPicturesDir(): string {
		return this.helper.getStatus().defaultPicturesDir;
	}

	getResolvedScreenshotDir(): string {
		return resolveEffectiveScreenshotDir(this.settings.screenshotSaveDir, this.getDefaultPicturesDir());
	}

	pickScreenshotFolder(): Promise<string | null> {
		return this.helper.pickFolder(this.getResolvedScreenshotDir());
	}

	pickFolder(initialDir: string): Promise<string | null> {
		return this.helper.pickFolder(initialDir);
	}

	getTtsStorageDir(): string {
		return resolveEffectiveTtsStorageDir(this.settings.ttsModelStorageDir);
	}

	getSherpaRuntimeInspection(): RuntimeInspectionResult {
		return inspectSherpaRuntimeDir(getRuntimeInstallDir(this.getTtsStorageDir()));
	}

	getActiveSherpaResolution(): { payload: SherpaTtsPayload | null; reason: string } {
		return resolveActiveSherpaPayload(this.settings);
	}

	unloadSherpaModel(): void {
		this.helper.unloadSherpa();
	}

	async ensureSherpaRuntime(): Promise<void> {
		await this.ttsDownloader.ensureRuntimeInstalled(this.settings.ttsModelStorageDir, this.settings.ttsDownloadMirror);
		this.syncHelperState();
	}

	async downloadAndActivateCatalogModel(modelId: string): Promise<void> {
		const model = getCatalogModelById(modelId);
		if (!model) throw new Error(`未知的语音模型：${modelId}`);
		await this.ttsDownloader.downloadCatalogModel(modelId, this.settings.ttsModelStorageDir, this.settings.ttsDownloadMirror);
		await this.activateSherpaModel(modelId);
	}

	async activateSherpaModel(modelId: string): Promise<void> {
		const catalog = getCatalogModelById(modelId);
		this.settings.ttsEngine = "sherpa";
		this.settings.ttsSherpaModelId = modelId;
		this.settings.ttsSherpaSpeakerId = catalog && catalog.numSpeakers > 1 ? -1 : 0;
		await this.saveSettings();
		this.syncHelperState();
	}

	async deleteCatalogTtsModel(modelId: string): Promise<boolean> {
		const wasActive = this.settings.ttsSherpaModelId === modelId;
		if (wasActive) {
			this.settings.ttsSherpaModelId = "";
			this.settings.ttsEngine = "system";
			await this.saveSettings();
			this.syncHelperState();
			this.helper.unloadSherpa();
			await this.waitForSherpaUnloaded(2500);
		}
		const deleted = await this.ttsDownloader.deleteCatalogModel(modelId, this.settings.ttsModelStorageDir);
		this.syncHelperState();
		return deleted;
	}

	private waitForSherpaUnloaded(timeoutMs: number): Promise<void> {
		if (!this.helper.getStatus().sherpaStatus.loaded) return Promise.resolve();
		return new Promise((resolve) => {
			let settled = false;
			const finish = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				unsub();
				resolve();
			};
			const unsub = this.onDiagnosticsUpdated(() => {
				if (!this.helper.getStatus().sherpaStatus.loaded) finish();
			});
			const timer = setTimeout(finish, timeoutMs);
		});
	}

	async importCustomTtsModel(
		name: string,
		dirPath: string,
		language: CustomTtsModelEntry["language"],
	): Promise<{ ok: true; entry: CustomTtsModelEntry } | { ok: false; error: string }> {
		const check = inspectLocalTtsModelDir(dirPath);
		if (!check.ok) {
			return { ok: false, error: check.error };
		}
		const cleanName = name.trim().slice(0, 80) || check.rootDir.split(/[\\/]/).pop() || "自定义模型";
		const entry: CustomTtsModelEntry = {
			id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
			name: cleanName,
			dirPath: check.rootDir,
			language,
		};
		this.settings.customTtsModels = [...this.settings.customTtsModels, entry];
		await this.saveSettings();
		return { ok: true, entry };
	}

	async removeCustomTtsModel(modelId: string): Promise<void> {
		const wasActive = this.settings.ttsSherpaModelId === modelId;
		this.settings.customTtsModels = this.settings.customTtsModels.filter((m) => m.id !== modelId);
		if (wasActive) {
			this.settings.ttsSherpaModelId = "";
			this.settings.ttsEngine = "system";
			this.helper.unloadSherpa();
		}
		await this.saveSettings();
		this.syncHelperState();
	}

	setHotkeyCapturePaused(paused: boolean): void {
		this.helper.send({ type: "pause_hotkey", paused });
	}

	startScreenshotCapture(): boolean {
		return this.helper.send({ type: "start_screenshot" });
	}

	startScreenshotTranslate(): boolean {
		return this.helper.send({ type: "start_screenshot_translate" });
	}

	showQuickToolbar(): boolean {
		return this.helper.send({ type: "show_quick_toolbar" });
	}

	private apiKeys(): ApiKeys {
		const readSecret = (name: string) => (name ? this.app.secretStorage.getSecret(name) : null);
		return {
			anthropic: readSecret(this.settings.apiKeySecret),
			custom: readSecret(this.settings.customApiKeySecret),
			vision: readSecret(this.settings.screenshotVisionApiKeySecret),
		};
	}

	private currentTheme(): "dark" | "light" {
		return document.body.classList.contains("theme-light") ? "light" : "dark";
	}

	private updateStatusBar(): void {
		if (!this.statusBarEl) return;
		const st = this.helper.getStatus();
		const active = this.settings.enabled && st.state === "running";
		this.statusBarEl.toggleClass("is-active", active);
		if (!this.settings.enabled) {
			this.statusBarEl.setText("划词: 关");
			this.statusBarEl.setAttr("aria-label", "划词翻译/朗读已暂停（点击开启）");
		} else if (st.state === "running") {
			this.statusBarEl.setText("划词: 开");
			this.statusBarEl.setAttr("aria-label", `划词翻译/朗读运行中 (PID ${st.pid})，点击暂停`);
		} else if (st.state === "starting") {
			this.statusBarEl.setText("划词: 启动中");
			this.statusBarEl.setAttr(
				"aria-label",
				`正在启动 ${process.platform === "darwin" ? "macOS" : "Windows"} 原生划词助手…`,
			);
		} else {
			this.statusBarEl.setText("划词: 异常");
			this.statusBarEl.setAttr("aria-label", st.lastError || "划词助手未运行");
		}
	}

	private attachMacGestureNotifier(win: Window): () => void {
		let downX = 0;
		let downY = 0;
		let downAt = 0;
		let probeTimer: ReturnType<typeof setTimeout> | null = null;
		const clearProbe = () => {
			if (probeTimer) {
				clearTimeout(probeTimer);
				probeTimer = null;
			}
		};
		const schedule = (trigger: "drag" | "dblclick", screenX: number, screenY: number) => {
			clearProbe();
			probeTimer = setTimeout(() => {
				probeTimer = null;
				if (!this.settings.enabled) return;
				if (this.helper.getStatus().state !== "running") return;
				if (trigger === "drag" && !this.settings.dragEnabled) return;
				if (trigger === "dblclick" && !this.settings.dblClickEnabled) return;
				if (probeObsidianSelection(this.app).hasSelection) {
					this.helper.notifyObsidianGesture(trigger, screenX, screenY);
				}
			}, 35);
		};
		const onMouseDown = (ev: MouseEvent) => {
			if (ev.button !== 0) return;
			downX = ev.screenX;
			downY = ev.screenY;
			downAt = Date.now();
		};
		const onMouseUp = (ev: MouseEvent) => {
			if (ev.button !== 0 || downAt === 0) return;
			const held = Date.now() - downAt;
			downAt = 0;
			const dist = Math.hypot(ev.screenX - downX, ev.screenY - downY);
			if (dist >= 8 && held >= 35) {
				schedule("drag", ev.screenX, ev.screenY);
			}
		};
		const onDblClick = (ev: MouseEvent) => {
			if (ev.button !== 0) return;
			schedule("dblclick", ev.screenX, ev.screenY);
		};
		win.document.addEventListener("mousedown", onMouseDown, true);
		win.document.addEventListener("mouseup", onMouseUp, true);
		win.document.addEventListener("dblclick", onDblClick, true);
		return () => {
			clearProbe();
			win.document.removeEventListener("mousedown", onMouseDown, true);
			win.document.removeEventListener("mouseup", onMouseUp, true);
			win.document.removeEventListener("dblclick", onDblClick, true);
		};
	}

	private runSelectionCommand(mode: CardActionMode | "speak"): void {
		const snap = readObsidianSelection(this.app);
		if (!snap.ok) {
			if (snap.isPassword) {
				this.recordDiagnostic({
					event: "rejected",
					reason: snap.reason,
					processName: "obsidian",
					strategy: "command",
					editability: snap.isEditable ? "editable" : "readonly",
				});
				new Notice("安全策略：密码输入框禁止取词或朗读。");
			} else {
				new Notice("请先在当前笔记或输入框中选中一段文本。");
			}
			return;
		}
		if (mode === "speak" && this.helper.getStatus().state === "running") {
			this.helper.send({
				type: "speak",
				text: snap.text,
				target: "selection",
				voice: this.settings.ttsVoice,
				rate: this.settings.ttsRate,
				volume: this.settings.ttsVolume,
			});
			return;
		}
		if (mode !== "speak" && this.helper.getStatus().state === "running") {
			this.helper.send({ type: "dismiss" });
		}
		if (!this.inAppOverlay.triggerFromCommand(mode)) {
			new Notice("无法读取当前选区，请重新选中文本后再试。");
		}
	}

	private handleInAppAiAction(req: {
		mode: CardActionMode;
		text: string;
		editable: boolean;
		targetLangCode?: string;
	}): void {
		if (!req.text.trim()) return;
		this.clearActiveSession(true);
		const detection = detectLanguage(req.text);
		let target: Language | undefined;
		if (req.targetLangCode) target = getLanguage(req.targetLangCode);
		if (!target && (req.mode === "summary" || req.mode === "explain")) {
			target = getLanguage(this.settings.primaryTargetLanguage);
		}
		if (!target) {
			target = resolveSmartTargetLanguage(
				detection,
				this.settings.primaryTargetLanguage,
				this.settings.secondaryTargetLanguage,
			);
		}
		this.activeSession = {
			token: `inapp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
			host: "inapp",
			sessionKind: "selection",
			mode: req.mode,
			lastTarget: target,
			sourceText: req.text,
			detection,
			processName: "obsidian",
			editability: req.editable ? "editable" : "readonly",
			isObsidian: true,
		};
		this.runTranslation(this.activeSession, target);
	}

	private handleInAppRetry(): void {
		if (!this.activeSession || this.activeSession.host !== "inapp") {
			this.inAppOverlay.failCardStream("当前会话已失效，请重新触发。", "none");
			return;
		}
		this.activeSession.job?.cancel();
		this.activeSession.job = undefined;
		this.runTranslation(this.activeSession, this.activeSession.lastTarget);
	}

	private handleInAppRetranslate(targetLangCode: string): void {
		if (!this.activeSession || this.activeSession.host !== "inapp") {
			this.inAppOverlay.failCardStream("当前会话已失效，请重新触发。", "none");
			return;
		}
		if (this.activeSession.mode === "optimize_prompt") return;
		const target = getLanguage(targetLangCode);
		if (!target) return;
		this.activeSession.explicitTargetSelected = true;
		this.activeSession.job?.cancel();
		this.activeSession.job = undefined;
		this.runTranslation(this.activeSession, target);
	}

	private async handleTranslateClipboardImage(): Promise<void> {
		if (!this.settings.enabled) {
			new Notice("划词助手当前已暂停，请先开启后再使用。");
			return;
		}
		const seq = ++this.clipboardImageSeq;
		const targetWin = typeof activeWindow !== "undefined" ? activeWindow : window;
		const img = await readAndEncodeClipboardImage(targetWin);
		if (!this.settings.enabled || seq !== this.clipboardImageSeq) return;
		if (!img.ok) {
			new Notice(img.reason);
			this.recordDiagnostic({
				event: "screenshot_translate",
				reason: "clipboard-empty-or-unsupported",
				processName: "obsidian",
				strategy: "inapp",
			});
			return;
		}
		const primary = getLanguage(this.settings.primaryTargetLanguage) ?? LANGUAGES[0];
		this.clearActiveSession(true);
		this.inAppOverlay.dismissAll();
		if (this.helper.getStatus().state === "running") {
			this.helper.send({ type: "dismiss" });
		}
		const session: ActiveTranslationSession = {
			token: `inapp-img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
			host: "inapp",
			sessionKind: "screenshot",
			screenshotEngine: "vision_llm",
			mode: "translate",
			lastTarget: primary,
			sourceText: "",
			detection: { confidence: 0 },
			processName: "obsidian",
			editability: "readonly",
			isObsidian: true,
			image: { mimeType: img.mimeType, base64: img.base64 },
			targetWindow: targetWin,
			explicitTargetSelected: false,
			allowEngineSwitch: false,
		};
		this.activeSession = session;
		this.runTranslation(session, primary);
	}

	private runWhenEnabledAndHelperReady(action: () => boolean, notRunningMessage: string): void {
		if (!this.settings.enabled) {
			new Notice("划词/截图助手当前已暂停，请先开启后再使用。");
			return;
		}
		if (!action()) {
			new Notice(notRunningMessage);
		}
	}

	private recordDiagnostic(input: Partial<DiagnosticRecord> & { event: string; reason: string }): void {
		this.diagnostics.push(input);
		this.notifyDiagnostics();
	}

	private notifyDiagnostics(): void {
		for (const fn of this.diagListeners) fn();
	}

	private notifyUiPrefs(): void {
		for (const fn of this.uiPrefsListeners) fn();
	}

	private handleHelperEvent(ev: HelperEvent): void {
		switch (ev.type) {
			case "diagnostic":
				this.recordDiagnostic({
					timestamp: ev.timestamp,
					event: ev.event,
					reason: ev.reason,
					processName: ev.processName,
					trigger: ev.trigger,
					strategy: ev.strategy,
					editability: ev.editability,
				});
				break;

			case "obsidian_probe": {
				const probe = probeObsidianSelection(this.app);
				this.helper.send({
					type: "obsidian_probe_result",
					probeId: ev.probeId,
					hasSelection: probe.hasSelection,
					isPassword: probe.isPassword,
					isEditable: probe.isEditable,
				});
				break;
			}

			case "obsidian_content_rect_probe": {
				const rect = probeObsidianContentRect(this.app, extractWindowBounds(ev));
				this.helper.send({
					type: "obsidian_content_rect_result",
					probeId: ev.probeId,
					ok: rect.ok,
					clientX: rect.clientX,
					clientY: rect.clientY,
					width: rect.width,
					height: rect.height,
					reason: rect.reason,
				});
				break;
			}

			case "obsidian_regions_probe": {
				const regions = probeObsidianSubRegions(this.app, extractWindowBounds(ev));
				this.helper.send({
					type: "obsidian_regions_result",
					probeId: ev.probeId,
					regions,
				});
				break;
			}

			case "screenshot_result": {
				let diagReason: string;
				if (ev.cancelled) {
					diagReason = "cancelled";
				} else if (ev.ok) {
					diagReason = `${ev.mode}:${ev.width}x${ev.height}`;
				} else {
					diagReason = `failed:${ev.reason || "unknown"}`;
				}
				this.recordDiagnostic({
					event: "screenshot",
					reason: diagReason,
					processName: "",
					strategy: ev.mode,
					editability: "unknown",
				});
				if (!ev.cancelled) {
					this.notifyScreenshotOutcome(ev);
				}
				break;
			}

			case "action_clicked":
				this.handleActionClicked(ev);
				break;

			case "screenshot_translate_request":
				this.handleScreenshotTranslateRequest(ev);
				break;

			case "retranslate_requested":
				this.handleRetranslate(ev.token, ev.targetLanguage);
				break;

			case "retry_requested":
				this.handleRetry(ev.token);
				break;

			case "open_settings":
				this.openPluginSettings(ev.tab ?? "translation");
				break;

			case "replace_obsidian": {
				const res = replaceObsidianSelection(this.app, ev.text);
				this.helper.send({
					type: "obsidian_replace_done",
					token: ev.token,
					ok: res.ok,
					reason: res.reason,
				});
				this.recordDiagnostic({
					event: "replace",
					reason: res.reason,
					processName: "obsidian",
					strategy: "obsidian",
					editability: "editable",
				});
				if (res.ok) this.clearActiveSession(false);
				break;
			}

			case "replace_result":
				if (ev.ok) this.clearActiveSession(false);
				break;

			case "cancel_translation":
				if (this.activeSession?.token === ev.token) {
					this.clearActiveSession(true);
				}
				break;

			case "tts_state":
				if (ev.state === "error" && ev.message) {
					this.recordDiagnostic({ event: "tts_error", reason: ev.message });
				}
				break;

			case "ui_prefs_changed": {
				let changed = false;
				if (typeof ev.toolbarScale === "number") {
					const next = clampScale(ev.toolbarScale, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, this.settings.toolbarScale);
					if (next !== this.settings.toolbarScale) {
						this.settings.toolbarScale = next;
						changed = true;
					}
				}
				if (typeof ev.translationFontScale === "number") {
					const next = clampScale(
						ev.translationFontScale,
						MIN_FONT_SCALE,
						MAX_FONT_SCALE,
						this.settings.translationFontScale,
					);
					if (next !== this.settings.translationFontScale) {
						this.settings.translationFontScale = next;
						changed = true;
					}
				}
				if (changed) {
					this.scheduleSaveSettings();
					this.notifyUiPrefs();
				}
				break;
			}

			default:
				break;
		}
	}

	private handleActionClicked(ev: Extract<HelperEvent, { type: "action_clicked" }>): void {
		if (ev.action === "screenshot_translate") {
			this.helper.send({ type: "start_screenshot_translate" });
			return;
		}
		let text = ev.text;
		let editability: Editability = ev.editability;
		const cardMode = isCardActionMode(ev.action) ? ev.action : null;

		if (ev.isObsidian) {
			const snap = readObsidianSelection(this.app);
			if (!snap.ok) {
				this.recordDiagnostic({
					event: "rejected",
					reason: snap.reason,
					processName: "obsidian",
					strategy: "obsidian",
					editability: snap.isEditable ? "editable" : "readonly",
				});
				if (cardMode) {
					this.helper.send({
						type: "translation_error",
						token: ev.token,
						mode: cardMode,
						error: snap.isPassword ? "安全策略：密码输入框禁止取词发送模型。" : "未检测到有效选区，请重新划选或双击文本。",
						errorAction: "none",
					});
				} else if (ev.action === "copy") {
					this.helper.send({ type: "dismiss" });
				}
				return;
			}
			text = snap.text;
			editability = snap.isEditable ? "editable" : "readonly";

			if (ev.action === "speak") {
				this.helper.send({
					type: "speak",
					text,
					target: "selection",
					voice: this.settings.ttsVoice,
					rate: this.settings.ttsRate,
					volume: this.settings.ttsVolume,
				});
				return;
			}

			if (ev.action === "copy") {
				this.helper.send({
					type: "copy_text",
					token: ev.token,
					text,
				});
				return;
			}
		}

		if (!cardMode || !text.trim()) return;

		this.clearActiveSession(true);
		const detection = detectLanguage(text);
		let target: Language | undefined;
		if (cardMode === "summary" || cardMode === "explain") {
			target = getLanguage(this.settings.primaryTargetLanguage);
		}
		if (!target) {
			target = resolveSmartTargetLanguage(
				detection,
				this.settings.primaryTargetLanguage,
				this.settings.secondaryTargetLanguage,
			);
		}

		this.activeSession = {
			token: ev.token,
			host: "companion",
			sessionKind: "selection",
			mode: cardMode,
			sourceText: text,
			detection,
			processName: ev.processName,
			editability,
			isObsidian: ev.isObsidian,
			lastTarget: target,
		};

		this.runTranslation(this.activeSession, target);
	}

	private handleScreenshotTranslateRequest(ev: Extract<HelperEvent, { type: "screenshot_translate_request" }>): void {
		if (ev.error) {
			this.clearActiveSession(true);
			this.recordDiagnostic({
				event: "screenshot_translate",
				reason: ev.error,
				strategy: ev.engine,
				editability: "readonly",
			});
			this.helper.send({
				type: "translation_error",
				token: ev.token,
				mode: "translate",
				isScreenshot: true,
				screenshotEngine: ev.engine,
				error: ev.error,
				errorAction: ev.fallbackEngine ? "switch_engine" : "none",
				...(ev.fallbackEngine ? { fallbackEngine: ev.fallbackEngine } : {}),
			});
			return;
		}

		if (ev.engine === "local_ocr") {
			const ocrText = (ev.ocrText ?? "").trim();
			if (!ocrText) {
				this.clearActiveSession(true);
				this.recordDiagnostic({
					event: "screenshot_translate",
					reason: "ocr-empty",
					strategy: "local_ocr",
					editability: "readonly",
				});
				const canFallbackVision = !ev.blockedByBlacklist;
				this.helper.send({
					type: "translation_error",
					token: ev.token,
					mode: "translate",
					isScreenshot: true,
					screenshotEngine: "local_ocr",
					error: "本地 OCR 未识别到文字，请重新框选或改用多模态视觉模型。",
					errorAction: canFallbackVision ? "switch_engine" : "none",
					...(canFallbackVision ? { fallbackEngine: "vision_llm" as const } : {}),
				});
				return;
			}

			this.clearActiveSession(true);
			const detection = detectLanguage(ocrText);
			const target = resolveSmartTargetLanguage(
				detection,
				this.settings.primaryTargetLanguage,
				this.settings.secondaryTargetLanguage,
			);
			this.activeSession = {
				token: ev.token,
				host: "companion",
				sessionKind: "screenshot",
				screenshotEngine: "local_ocr",
				mode: "translate",
				sourceText: ocrText,
				detection,
				processName: "",
				editability: "readonly",
				isObsidian: false,
				lastTarget: target,
				allowEngineSwitch: !ev.blockedByBlacklist,
			};
			this.runTranslation(this.activeSession, target);
			return;
		}

		if (ev.engine === "vision_llm") {
			const base64 = (ev.imageBase64 ?? "").trim();
			if (!base64) {
				this.clearActiveSession(true);
				this.recordDiagnostic({
					event: "screenshot_translate",
					reason: "vision-empty-image",
					strategy: "vision_llm",
					editability: "readonly",
				});
				this.helper.send({
					type: "translation_error",
					token: ev.token,
					mode: "translate",
					isScreenshot: true,
					screenshotEngine: "vision_llm",
					error: "截图图像数据为空，请重新框选。",
					errorAction: "none",
				});
				return;
			}

			this.clearActiveSession(true);
			const primary = getLanguage(this.settings.primaryTargetLanguage) ?? LANGUAGES[0];
			this.activeSession = {
				token: ev.token,
				host: "companion",
				sessionKind: "screenshot",
				screenshotEngine: "vision_llm",
				mode: "translate",
				sourceText: "",
				image: {
					mimeType: ev.imageMimeType ?? "image/jpeg",
					base64,
				},
				explicitTargetSelected: false,
				allowEngineSwitch: this.helper.getStatus().ocrAvailable,
				detection: { confidence: 0 },
				processName: "",
				editability: "readonly",
				isObsidian: false,
				lastTarget: primary,
			};
			this.runTranslation(this.activeSession, primary);
		}
	}

	private handleRetranslate(token: string, targetCode: string): void {
		if (!this.activeSession || this.activeSession.token !== token) return;
		if (this.activeSession.mode === "optimize_prompt") return;
		const target = getLanguage(targetCode);
		if (!target) return;
		this.activeSession.explicitTargetSelected = true;
		this.activeSession.job?.cancel();
		this.activeSession.job = undefined;
		this.runTranslation(this.activeSession, target);
	}

	private handleRetry(token: string): void {
		if (!this.activeSession || this.activeSession.token !== token) {
			this.helper.send({
				type: "translation_error",
				token,
				error: "当前会话已失效，请重新划选。",
				errorAction: "none",
			});
			return;
		}
		this.activeSession.job?.cancel();
		this.activeSession.job = undefined;
		this.runTranslation(this.activeSession, this.activeSession.lastTarget);
	}

	private openPluginSettings(tab: SettingsTabId): void {
		this.clearActiveSession(true);
		this.settingTab?.openToTab(tab);
		const settingMgr = (
			this.app as unknown as { setting?: { open?: () => void; openTabById?: (id: string) => void } }
		).setting;
		settingMgr?.open?.();
		settingMgr?.openTabById?.(this.manifest.id);
		this.settingTab?.openToTab(tab);
	}

	private runTranslation(session: ActiveTranslationSession, target: Language): void {
		session.lastTarget = target;
		const isScreenshot = session.sessionKind === "screenshot";
		const isVision = isScreenshot && session.screenshotEngine === "vision_llm" && Boolean(session.image);
		const wordCard =
			!isVision &&
			session.mode === "translate" &&
			this.settings.wordDictionaryCardEnabled &&
			isWordLookupCandidate(session.sourceText);
		const canReplace =
			isScreenshot || session.mode === "explain" || wordCard
				? false
				: canOfferReplace(session.editability, session.processName);
		const sourceLabel = isVision ? "截图画面" : session.detection.language?.label ?? "自动检测";
		const actionMeta = CARD_ACTION_META[session.mode];
		const idleTimeoutMs = isVision ? DEFAULT_VISION_IDLE_TIMEOUT_MS : DEFAULT_IDLE_TIMEOUT_MS;

		const displayTargetCode = isVision && !session.explicitTargetSelected ? "auto" : target.code;
		const displayTargetLabel = isVision && !session.explicitTargetSelected ? "自动" : target.label;

		if (session.host === "inapp") {
			this.inAppOverlay.beginCardStream({
				mode: session.mode,
				sourceText: session.sourceText,
				sourceLangCode: session.detection.language?.code ?? null,
				targetLangCode: displayTargetCode,
				targetLangLabel: displayTargetLabel,
				editable: canReplace,
				isImage: isVision,
				targetWindow: session.targetWindow,
			});
		} else {
			this.helper.send({
				type: "translation_start",
				token: session.token,
				mode: session.mode,
				sourceText: session.sourceText,
				sourceLabel,
				targetCode: displayTargetCode,
				targetLabel: displayTargetLabel,
				canReplace,
				isScreenshot,
				...(session.screenshotEngine ? { screenshotEngine: session.screenshotEngine } : {}),
				...(session.allowEngineSwitch !== undefined ? { allowEngineSwitch: session.allowEngineSwitch } : {}),
			});
		}

		const errorSettingsTab = isVision && !this.settings.screenshotVisionUseMain ? "screenshot" : "translation";

		let conn: Connection;
		try {
			conn = isVision ? this.getVisionConnection() : this.getConnection();
		} catch (err) {
			if (session.host === "inapp") {
				this.inAppOverlay.failCardStream(formatErrorMessage(err), "open_settings", errorSettingsTab);
			} else {
				this.helper.send({
					type: "translation_error",
					token: session.token,
					error: formatErrorMessage(err),
					errorAction: "open_settings",
					settingsTab: errorSettingsTab,
				});
			}
			this.recordDiagnostic({
				event: "error",
				reason: isVision ? "vision-config-invalid" : "config-invalid",
				processName: session.processName,
				editability: session.editability,
			});
			return;
		}

		let thinkingStart = 0;
		let lastThinkingUpdate = 0;
		let settled = false;

		let customPrompt = "";
		let skills: ActiveSkillInstruction[] = [];
		if (session.mode === "translate") {
			customPrompt = normalizeCustomPrompt(this.settings.translationCustomPrompt);
			const skillBundle = resolveActiveTranslationSkills(this.settings, {
				vaultBasePath: this.getVaultBasePath(),
			});
			skills = skillBundle.skills;
			if (skillBundle.missingPaths.length > 0) {
				this.recordDiagnostic({
					event: "skill",
					reason: `missing:${skillBundle.missingPaths.length}`,
					processName: session.processName,
					editability: session.editability,
				});
			}
		}

		let job: TranslationJob | undefined;
		let rawJob: TranslationJob | undefined;
		const isCurrentJob = (): boolean =>
			job !== undefined && this.activeSession?.token === session.token && session.job === job;

		const settleFailure = (err: unknown, timeoutInfo?: { reason: StreamTimeoutReason; limitMs: number }) => {
			if (settled) return;
			settled = true;
			watchdog.dispose();
			if (!isCurrentJob()) return;
			session.job = undefined;
			const isTimedOut = timeoutInfo !== undefined;
			if (err instanceof TranslationCancelled && !isTimedOut) return;
			const classified = classifyTranslationError(
				err,
				isTimedOut,
				session.host === "companion" && isVision
					? { allowOcrFallback: this.helper.getStatus().ocrAvailable }
					: undefined,
			);
			const msg = timeoutInfo
				? formatStreamTimeoutMessage(isScreenshot ? "截图翻译" : actionMeta.title, timeoutInfo.reason, timeoutInfo.limitMs)
				: formatErrorMessage(err);
			if (session.host === "inapp") {
				const inAppAction: InAppCardErrorAction =
					classified.errorAction === "switch_engine" ? "open_settings" : classified.errorAction;
				this.inAppOverlay.failCardStream(msg, inAppAction, errorSettingsTab);
			} else {
				this.helper.send({
					type: "translation_error",
					token: session.token,
					error: msg,
					errorAction: classified.errorAction,
					...(classified.fallbackEngine ? { fallbackEngine: classified.fallbackEngine } : {}),
					...(classified.errorAction === "open_settings" ? { settingsTab: errorSettingsTab } : {}),
				});
			}
			this.recordDiagnostic({
				event: "error",
				reason: timeoutInfo ? `${session.mode}-timeout-${timeoutInfo.reason}` : `${session.mode}-${classified.kind}`,
				processName: session.processName,
				strategy: session.screenshotEngine ?? session.host,
				editability: session.editability,
			});
		};

		const watchdog = new StreamWatchdog({
			firstTokenTimeoutMs: idleTimeoutMs,
			streamStallTimeoutMs: DEFAULT_STREAM_STALL_TIMEOUT_MS,
			stallNoticeMs: DEFAULT_STREAM_STALL_NOTICE_MS,
			maxReasoningWithoutTextMs: DEFAULT_MAX_REASONING_WITHOUT_TEXT_MS,
			maxTotalTimeoutMs: DEFAULT_MAX_TOTAL_TIMEOUT_MS,
			onStallNotice: (elapsedSec) => {
				if (settled || !isCurrentJob()) return;
				const status = `输出停滞 (${elapsedSec}s)…`;
				if (session.host === "inapp") {
					this.inAppOverlay.updateCardStatus(status);
				} else {
					this.helper.send({
						type: "translation_status",
						token: session.token,
						status,
					});
				}
			},
			onTimeout: (reason, limitMs) => {
				rawJob?.cancel();
				settleFailure(new TranslationCancelled(), { reason, limitMs });
			},
		});

		const onReasoning = () => {
			if (settled || !isCurrentJob()) return;
			if (!watchdog.markReasoning()) return;
			const now = Date.now();
			if (!thinkingStart) thinkingStart = now;
			if (now - lastThinkingUpdate < 300) return;
			lastThinkingUpdate = now;
			const sec = Math.max(1, Math.round((now - thinkingStart) / 1000));
			const status = `思考中 (${sec}s)…`;
			if (session.host === "inapp") {
				this.inAppOverlay.updateCardStatus(status);
			} else {
				this.helper.send({ type: "translation_status", token: session.token, status });
			}
		};

		const onText = (delta: string) => {
			if (settled || !isCurrentJob()) return;
			watchdog.markText();
			if (session.host === "inapp") {
				this.inAppOverlay.appendCardDelta(delta);
			} else {
				this.helper.send({ type: "translation_delta", token: session.token, delta });
			}
		};

		if (isVision && session.image) {
			const primary = getLanguage(this.settings.primaryTargetLanguage) ?? LANGUAGES[0];
			const secondary = getLanguage(this.settings.secondaryTargetLanguage) ?? LANGUAGES[1];
			rawJob = startImageTranslation(conn, {
				image: session.image,
				primary,
				secondary,
				explicitTarget: session.explicitTargetSelected ? target : undefined,
				customPrompt,
				skills,
				onReasoning,
				onText,
			});
		} else {
			rawJob = startSelectionTranslation(conn, {
				text: session.sourceText,
				source: session.detection,
				target,
				mode: session.mode,
				wordDictionaryCard: wordCard,
				customPrompt,
				skills,
				onReasoning,
				onText,
			});
		}

		const startedRawJob = rawJob;
		job = {
			result: startedRawJob.result,
			cancel: () => {
				settled = true;
				watchdog.dispose();
				startedRawJob.cancel();
			},
		};
		session.job = job;
		watchdog.start();

		job.result
			.then(({ text, truncated }) => {
				if (settled) return;
				settled = true;
				watchdog.dispose();
				if (!isCurrentJob()) return;
				session.job = undefined;
				if (session.host === "inapp") {
					this.inAppOverlay.finishCardStream(text, truncated);
				} else {
					this.helper.send({ type: "translation_done", token: session.token, text, truncated });
				}
				this.recordDiagnostic({
					event: isScreenshot ? "screenshot_translate" : actionMeta.doneEvent,
					reason: truncated ? "truncated" : "ok",
					processName: session.processName,
					strategy: session.screenshotEngine ?? session.host,
					editability: session.editability,
				});
			})
			.catch((err) => {
				settleFailure(err);
			});
	}

	private notifyScreenshotOutcome(ev: Extract<HelperEvent, { type: "screenshot_result" }>): void {
		if (!ev.ok) {
			new Notice(`截图失败：${ev.reason || "未知错误"}`, 5000);
			return;
		}
		let modeLabel = "截图";
		if (ev.mode === "scroll") modeLabel = "长图";
		else if (ev.mode === "content_only") modeLabel = "正文截图";

		const clipInfo = ev.copiedToClipboard ? "已复制至剪贴板" : "剪贴板写入失败";
		let savedInfo = "";
		if (ev.savedPath) {
			savedInfo = `，已保存至 ${ev.savedPath}`;
			if (ev.reason && ev.reason !== "ok") {
				savedInfo += ` — ${ev.reason}`;
			}
		} else if (ev.reason) {
			savedInfo = `（保存失败：${ev.reason}）`;
		}
		new Notice(`${modeLabel}完成 (${ev.width}×${ev.height})：${clipInfo}${savedInfo}`, 5000);
	}

	private clearActiveSession(cancelJob: boolean): void {
		this.clipboardImageSeq++;
		if (!this.activeSession) return;
		if (cancelJob) {
			this.activeSession.job?.cancel();
		}
		// Immediately drop volatile in-memory selected text and screenshot bytes.
		this.activeSession.sourceText = "";
		this.activeSession.image = undefined;
		this.activeSession.targetWindow = undefined;
		this.activeSession = null;
	}
}
