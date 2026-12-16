import { FileSystemAdapter, Notice, Plugin } from "obsidian";
import {
	DEFAULT_SCREENSHOT_HOTKEY,
	normalizeHotkeyString,
	resolveEffectiveScreenshotDir,
} from "./capture-paths.ts";
import { normalizeSkinCategory, normalizeSkinId } from "./skins.ts";
import { resolveConnection, resolveEndpoint, type ApiKeys, type Connection, type Endpoint } from "./connection.ts";
import { detectLanguage, type Detection } from "./detect.ts";
import { HelperBridge, type HelperStatusSnapshot } from "./helper-bridge.ts";
import { getLanguage, resolveSmartTargetLanguage, type Language } from "./languages.ts";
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
	normalizeSherpaSpeakerId,
	normalizeSherpaThreads,
	normalizeTtsEngine,
	resolveToolbarLayout,
} from "./policy.ts";
import { isWordLookupCandidate } from "./prompt.ts";
import { SelectionAssistantSettingTab } from "./settings-tab.ts";
import {
	discoverLocalSkills,
	normalizeCustomPrompt,
	normalizeCustomTranslationSkills,
	normalizeSkillPathList,
	resolveActiveTranslationSkills,
	type DiscoveredSkill,
} from "./translation-skills.ts";
import { startSelectionTranslation } from "./translator.ts";
import {
	TranslationCancelled,
	type ActiveSkillInstruction,
	type CardActionMode,
	type CustomTtsModelEntry,
	type DiagnosticRecord,
	type Editability,
	type HelperEvent,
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
			screenshotHotkey: normalizeHotkeyString(saved?.screenshotHotkey, DEFAULT_SCREENSHOT_HOTKEY),
			screenshotHotkeyDirectCapture: boolOr(
				saved?.screenshotHotkeyDirectCapture,
				DEFAULT_SETTINGS.screenshotHotkeyDirectCapture,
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
	mode: CardActionMode;
	/** Kept strictly in volatile RAM for re-translation on target switch; cleared on dismiss/replace/cancel. */
	sourceText: string;
	detection: Detection;
	processName: string;
	editability: Editability;
	isObsidian: boolean;
	job?: TranslationJob;
}

export default class SelectionAssistantPlugin extends Plugin {
	settings: SelectionAssistantSettings = { ...DEFAULT_SETTINGS };
	readonly diagnostics = new DiagnosticBuffer(40);
	readonly ttsDownloader = new OfflineTtsDownloadManager();

	private helper!: HelperBridge;
	private statusBarEl?: HTMLElement;
	private activeSession: ActiveTranslationSession | null = null;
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

		this.helper = new HelperBridge(this.app, this.manifest.id, {
			onEvent: (ev) => this.handleHelperEvent(ev),
			onStatusChange: () => {
				this.updateStatusBar();
				this.notifyDiagnostics();
			},
			onDiagnostic: (event, reason) => {
				this.recordDiagnostic({ event, reason });
			},
		});

		this.addSettingTab(new SelectionAssistantSettingTab(this.app, this));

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
		this.helper.restart(this.settings, this.currentTheme());
	}

	runHelperSelfTest(): void {
		const sent = this.helper.requestSelfTest();
		if (!sent) {
			new Notice("Helper 当前未运行，请先重启 Helper。");
		}
	}

	testSpeak(): void {
		const sample = "你好，划词翻译与本地离线朗读已就绪。Selection assistant is ready.";
		this.helper.send({
			type: "speak",
			text: sample,
			voice: this.settings.ttsVoice,
			rate: this.settings.ttsRate,
			volume: this.settings.ttsVolume,
		});
	}

	stopSpeak(): void {
		this.helper.send({ type: "stop_speak" });
	}

	previewOverlayUi(): void {
		const sent = this.helper.send({ type: "preview_ui" });
		if (!sent) {
			new Notice("Helper 当前未运行，请先开启或重启 Helper。");
		}
	}

	dismissOverlayUi(): void {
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

	showQuickToolbar(): boolean {
		return this.helper.send({ type: "show_quick_toolbar" });
	}

	private apiKeys(): ApiKeys {
		const readSecret = (name: string) => (name ? this.app.secretStorage.getSecret(name) : null);
		return {
			anthropic: readSecret(this.settings.apiKeySecret),
			custom: readSecret(this.settings.customApiKeySecret),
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
			this.statusBarEl.setAttr("aria-label", "正在启动 Windows 原生划词助手…");
		} else {
			this.statusBarEl.setText("划词: 异常");
			this.statusBarEl.setAttr("aria-label", st.lastError || "划词助手未运行");
		}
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

			case "retranslate_requested":
				this.handleRetranslate(ev.token, ev.targetLanguage);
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
			mode: cardMode,
			sourceText: text,
			detection,
			processName: ev.processName,
			editability,
			isObsidian: ev.isObsidian,
		};

		this.runTranslation(this.activeSession, target);
	}

	private handleRetranslate(token: string, targetCode: string): void {
		if (!this.activeSession || this.activeSession.token !== token) return;
		if (this.activeSession.mode === "optimize_prompt") return;
		const target = getLanguage(targetCode);
		if (!target) return;
		this.activeSession.job?.cancel();
		this.activeSession.job = undefined;
		this.runTranslation(this.activeSession, target);
	}

	private runTranslation(session: ActiveTranslationSession, target: Language): void {
		const wordCard =
			session.mode === "translate" &&
			this.settings.wordDictionaryCardEnabled &&
			isWordLookupCandidate(session.sourceText);
		const canReplace =
			session.mode === "explain" || wordCard ? false : canOfferReplace(session.editability, session.processName);
		const sourceLabel = session.detection.language?.label ?? "自动检测";
		const actionMeta = CARD_ACTION_META[session.mode];

		this.helper.send({
			type: "translation_start",
			token: session.token,
			mode: session.mode,
			sourceText: session.sourceText,
			sourceLabel,
			targetCode: target.code,
			targetLabel: target.label,
			canReplace,
		});

		let conn: Connection;
		try {
			conn = this.getConnection();
		} catch (err) {
			this.helper.send({ type: "translation_error", token: session.token, error: formatErrorMessage(err) });
			this.recordDiagnostic({
				event: "error",
				reason: "config-invalid",
				processName: session.processName,
				editability: session.editability,
			});
			return;
		}

		let hasText = false;
		let thinkingStart = 0;
		let lastThinkingUpdate = 0;
		let timedOut = false;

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
		const isCurrentJob = (): boolean =>
			job !== undefined && this.activeSession?.token === session.token && session.job === job;

		job = startSelectionTranslation(conn, {
			text: session.sourceText,
			source: session.detection,
			target,
			mode: session.mode,
			wordDictionaryCard: wordCard,
			customPrompt,
			skills,
			onReasoning: () => {
				if (hasText || !isCurrentJob()) return;
				const now = Date.now();
				if (!thinkingStart) thinkingStart = now;
				if (now - lastThinkingUpdate < 300) return;
				lastThinkingUpdate = now;
				const sec = Math.max(1, Math.round((now - thinkingStart) / 1000));
				this.helper.send({ type: "translation_status", token: session.token, status: `思考中 (${sec}s)…` });
			},
			onText: (delta) => {
				if (!isCurrentJob()) return;
				hasText = true;
				this.helper.send({ type: "translation_delta", token: session.token, delta });
			},
		});

		session.job = job;
		const activeJob = job;
		const timeoutHandle = setTimeout(() => {
			if (isCurrentJob()) {
				timedOut = true;
				activeJob.cancel();
			}
		}, 45_000);

		job.result
			.then(({ text, truncated }) => {
				clearTimeout(timeoutHandle);
				if (!isCurrentJob()) return;
				session.job = undefined;
				this.helper.send({ type: "translation_done", token: session.token, text, truncated });
				this.recordDiagnostic({
					event: actionMeta.doneEvent,
					reason: truncated ? "truncated" : "ok",
					processName: session.processName,
					editability: session.editability,
				});
			})
			.catch((err) => {
				clearTimeout(timeoutHandle);
				if (!isCurrentJob()) return;
				session.job = undefined;
				if (err instanceof TranslationCancelled && !timedOut) return;
				const msg = timedOut
					? `${actionMeta.title}请求超时（45秒），请检查模型服务或重试。`
					: formatErrorMessage(err);
				this.helper.send({ type: "translation_error", token: session.token, error: msg });
				this.recordDiagnostic({
					event: "error",
					reason: timedOut ? `${session.mode}-timeout` : `${session.mode}-failed`,
					processName: session.processName,
					editability: session.editability,
				});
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
		if (!this.activeSession) return;
		if (cancelJob) {
			this.activeSession.job?.cancel();
		}
		// Immediately drop volatile in-memory selected text.
		this.activeSession.sourceText = "";
		this.activeSession = null;
	}
}
