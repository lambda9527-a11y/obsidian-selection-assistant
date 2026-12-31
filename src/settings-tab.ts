import { App, DropdownComponent, Notice, PluginSettingTab, SecretComponent, Setting, SliderComponent, TextComponent, ToggleComponent } from "obsidian";
const IS_MAC = process.platform === "darwin";
const OS_LABEL = IS_MAC ? "macOS" : "Windows";
const ALT_MOD_LABEL = IS_MAC ? "Option" : "Alt";
const LOCAL_OCR_LABEL = IS_MAC ? "macOS Vision 本地 OCR" : "Windows 本地 OCR";
const NATIVE_SEL_DESC = IS_MAC
	? "优先使用 macOS Accessibility 原生取词（不碰剪贴板，支持 Chrome 与终端 AX）；必要时执行剪贴板快照保护式复制并立即还原（标记 TransientType；终端保持只读，严格排除密码框）。"
	: "优先使用 UI Automation 与 Win32 原生取词（不碰剪贴板）。仅对不暴露文本树的应用，在您点击「翻译 / 朗读」后执行剪贴板快照保护式复制并立即还原（严格排除终端与密码框，不写入 Win+V 历史）。";
import { DEFAULT_SCREENSHOT_HOTKEY, parseHotkeySpec, parseOptionalHotkeySpec } from "./capture-paths.ts";
import { ANTHROPIC_ENDPOINT, DEFAULT_CLAUDE_MODEL, DEFAULT_OPENAI_ENDPOINT, DEFAULT_OPENAI_MODEL, type Connection } from "./connection.ts";
import type { HelperStatusSnapshot } from "./helper-bridge.ts";
import { corsSafeFetch } from "./http.ts";
import { LANGUAGES } from "./languages.ts";
import type SelectionAssistantPlugin from "./main.ts";
import { listModels } from "./models.ts";
import { CARD_BASE_HEIGHT, CARD_BASE_WIDTH } from "./floating/cursor-position.ts";
import {
	formatKeyboardEventToHotkey,
	hotkeysShareChord,
	parseHotkeySpec as parseFloatingHotkeySpec,
} from "./floating/hotkey.ts";
import { groupModelsByProvider, parseAvailableModelsPayload } from "./floating/models.ts";
import {
	TEXT_ZOOM_DEFAULT_PCT,
	TEXT_ZOOM_MAX_PCT,
	TEXT_ZOOM_MIN_PCT,
	clampTranslatedTextScalePct,
} from "./floating/text-zoom.ts";
import {
	getSkinsForCategory,
	resolveActiveSkinPreset,
	type SkinCategory,
	type SolarSeason,
} from "./skins.ts";
import {
	getCatalogModelById,
	getRuntimeAssetForPlatform,
	inspectLocalTtsModelDir,
	listCatalogModelStatuses,
	mapTtsRateToSherpaSpeed,
	OFFLINE_TTS_CATALOG,
	SHERPA_RUNTIME_VERSION,
} from "./offline-tts.ts";
import {
	clampScale,
	DEFAULT_BLACKLIST,
	DEFAULT_BYPASS_PROCESSES,
	DEFAULT_TOOLBAR_HOVER_MAP,
	DEFAULT_TOOLBAR_ORDER,
	MAX_FONT_SCALE,
	MAX_TOOLBAR_SCALE,
	MAX_VISIBLE_TOOLBAR_BUTTONS,
	MIN_FONT_SCALE,
	MIN_TOOLBAR_SCALE,
	normalizeDownloadMirror,
	normalizeHexColor,
	normalizeProcessList,
	normalizeScreenshotTranslateEngine,
	normalizeSherpaSpeakerId,
	normalizeSherpaThreads,
	normalizeToolbarHoverMap,
	normalizeToolbarOrder,
	normalizeTtsEngine,
} from "./policy.ts";
import {
	CUSTOM_PROMPT_PRESETS,
	DEFAULT_TRANSLATION_CUSTOM_PROMPT,
	MAX_CUSTOM_PROMPT_CHARS,
	MAX_ENABLED_FILE_SKILLS,
	MAX_SKILL_BODY_CHARS,
	MAX_TOTAL_SKILL_CHARS,
	normalizeCustomPrompt,
	normalizeSkillPathList,
	skillPathKey,
	validateSkillFile,
	type DiscoveredSkill,
} from "./translation-skills.ts";
import {
	DEFAULT_SETTINGS_TAB,
	getNextSettingsTabId,
	getSettingsTabMeta,
	normalizeSettingsTabId,
	SETTINGS_TABS,
	type SettingsTabId,
} from "./settings-tabs-meta.ts";
import type {
	ApiFormat,
	CustomTranslationSkill,
	CustomTtsModelEntry,
	FloatingThemeMode,
	ReasoningEffort,
	SelectionAssistantSettings,
	ToolbarButtonId,
	ToolbarHoverMap,
	WindowAllocationPolicy,
} from "./types.ts";

interface ModelScan {
	key: string;
	models: string[];
	pending: boolean;
	error: string;
	notice: string;
}

const EMPTY_SCAN: ModelScan = { key: "", models: [], pending: false, error: "", notice: "" };
const SCAN_TIMEOUT_MS = 15_000;
const TOOLBAR_TEXT_COLOR_PRESETS: ReadonlyArray<{ label: string; hex: string }> = [
	{ label: "纯白", hex: "#FFFFFF" },
	{ label: "暖金", hex: "#FDE047" },
	{ label: "天青", hex: "#38BDF8" },
	{ label: "翡翠", hex: "#4ADE80" },
	{ label: "珊瑚", hex: "#FB7185" },
	{ label: "玄墨", hex: "#111827" },
];
const TOOLBAR_BUTTON_LABELS: Record<ToolbarButtonId, { icon: string; name: string }> = {
	translate: { icon: "译", name: "翻译" },
	copy: { icon: "⎘", name: "复制" },
	screenshot: { icon: "⛶", name: "截图" },
	explain: { icon: "？", name: "解释" },
	speak: { icon: "♪", name: "朗读" },
	summary: { icon: "≡", name: "总结" },
	optimize_prompt: { icon: "✦", name: "提示词优化" },
	screenshot_translate: { icon: "🌐", name: "截图翻译" },
};
const IGNORED_HOTKEY_KEYS = new Set(["Control", "Alt", "Shift", "Meta", "OS"]);
const NAMED_HOTKEY_KEYS = new Set(["PrintScreen", "Insert", "Home", "End", "PageUp", "PageDown"]);

type BooleanSettingKey = {
	[K in keyof SelectionAssistantSettings]: SelectionAssistantSettings[K] extends boolean ? K : never;
}[keyof SelectionAssistantSettings];

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export class SelectionAssistantSettingTab extends PluginSettingTab {
	private readonly plugin: SelectionAssistantPlugin;
	private isVisible = false;
	private activeTab: SettingsTabId = DEFAULT_SETTINGS_TAB;
	private discoveredSkillsLoaded = false;
	private headerStatusBtn?: HTMLButtonElement;
	private headerStatusTextEl?: HTMLElement;
	private headerStatusTargetTab: SettingsTabId = "diagnostics";
	private tabPanelEl?: HTMLElement;
	private tabButtons = new Map<SettingsTabId, HTMLButtonElement>();
	private tabDots = new Map<SettingsTabId, HTMLElement>();
	private generalOverviewEl?: HTMLElement;
	private scan: ModelScan = EMPTY_SCAN;
	private scanSeq = 0;
	private scanAbort?: AbortController;
	private modelText?: TextComponent;
	private modelDropdown?: DropdownComponent;
	private modelStatusEl?: HTMLElement;
	private diagContainer?: HTMLElement;
	private toolbarScaleSetting?: Setting;
	private toolbarScaleSlider?: SliderComponent;
	private fontScaleSetting?: Setting;
	private fontScaleSlider?: SliderComponent;
	private toolbarColorDescEl?: HTMLElement;
	private toolbarColorPickerEl?: HTMLInputElement;
	private toolbarColorText?: TextComponent;
	private toolbarColorStatusEl?: HTMLElement;
	private toolbarColorSwatchBtns: Array<{ hex: string; btn: HTMLButtonElement }> = [];
	private toolbarOrderDescEl?: HTMLElement;
	private toolbarOrderListEl?: HTMLElement;
	private toolbarHoverToggle?: ToggleComponent;
	private customPromptCountEl?: HTMLElement;
	private customSkillsSummaryEl?: HTMLElement;
	private customSkillsListEl?: HTMLElement;
	private editingCustomSkillId: string | null = null;
	private addingCustomSkill = false;
	private discoveredSkills: DiscoveredSkill[] = [];
	private skillSearchQuery = "";
	private showOnlyEnabledSkills = false;
	private discoveredSkillsSummaryEl?: HTMLElement;
	private discoveredSkillsMissingEl?: HTMLElement;
	private discoveredSkillsListEl?: HTMLElement;
	private skinPreviewPills: Array<{ el: HTMLElement; isAccent: boolean; skinText: string }> = [];
	private hotkeyStatusEl?: HTMLElement;
	private translateHotkeyStatusEl?: HTMLElement;
	private ocrLangWrapEl?: HTMLElement;
	private lastOcrSig = "";
	private visionProfileEl?: HTMLElement;
	private skinGalleryEl?: HTMLElement;
	private skinSummaryEl?: HTMLElement;
	private saveDirSetting?: Setting;
	private saveDirText?: TextComponent;
	private activeSolarSeason: SolarSeason = "all";
	private recordingHotkeyTarget: "screenshot" | "screenshot_translate" | "floating" | null = null;
	private unsubscribeDiag?: () => void;
	private unsubscribeUiPrefs?: () => void;
	private unsubscribeTtsDl?: () => void;
	private unsubscribeModelCatalog?: () => void;
	private floatingTextScaleSetting?: Setting;
	private floatingTextScaleSlider?: SliderComponent;
	private floatingCardSizeDescEl?: HTMLElement;
	private floatingCardPosDescEl?: HTMLElement;
	private floatingHotkeyStatusEl?: HTMLElement;
	private ttsEngineDropdown?: DropdownComponent;
	private ttsStatusBannerEl?: HTMLElement;
	private ttsStatusSubEl?: HTMLElement;
	private ttsCatalogEl?: HTMLElement;
	private ttsSpeakerWrapEl?: HTMLElement;
	private ttsCustomModelsEl?: HTMLElement;
	private ttsStorageSetting?: Setting;
	private ttsStorageText?: TextComponent;
	private ttsActiveDownloadKeys = "";
	private ttsProgressDom = new Map<string, { barEl: HTMLElement; trackEl: HTMLElement; textEl: HTMLElement }>();
	private ttsLastError = "";

	constructor(app: App, plugin: SelectionAssistantPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	openToTab(tab: SettingsTabId): void {
		const target = normalizeSettingsTabId(tab);
		if (this.isVisible) {
			if (this.activeTab === target) {
				this.scrollPanelIntoView();
			} else {
				this.selectTab(target, { scrollTop: true });
			}
		} else {
			this.activeTab = target;
		}
	}

	hide(): void {
		this.isVisible = false;
		this.cancelScan(EMPTY_SCAN);
		this.clearTabDomRefs();
		this.headerStatusBtn = undefined;
		this.headerStatusTextEl = undefined;
		this.tabPanelEl = undefined;
		this.tabButtons.clear();
		this.tabDots.clear();
		this.discoveredSkills = [];
		this.discoveredSkillsLoaded = false;
		this.plugin.dismissOverlayUi();
		this.clearSubscriptions();
		this.ttsActiveDownloadKeys = "";
		this.ttsLastError = "";
		super.hide();
	}

	private clearSubscriptions(): void {
		this.unsubscribeDiag?.();
		this.unsubscribeDiag = undefined;
		this.unsubscribeUiPrefs?.();
		this.unsubscribeUiPrefs = undefined;
		this.unsubscribeTtsDl?.();
		this.unsubscribeTtsDl = undefined;
		this.unsubscribeModelCatalog?.();
		this.unsubscribeModelCatalog = undefined;
	}

	private clearTabDomRefs(): void {
		this.stopHotkeyRecording("");
		this.addingCustomSkill = false;
		this.editingCustomSkillId = null;
		this.generalOverviewEl = undefined;
		this.modelText = undefined;
		this.modelDropdown = undefined;
		this.modelStatusEl = undefined;
		this.floatingTextScaleSetting = undefined;
		this.floatingTextScaleSlider = undefined;
		this.floatingCardSizeDescEl = undefined;
		this.floatingCardPosDescEl = undefined;
		this.floatingHotkeyStatusEl = undefined;
		this.diagContainer = undefined;
		this.toolbarScaleSetting = undefined;
		this.toolbarScaleSlider = undefined;
		this.fontScaleSetting = undefined;
		this.fontScaleSlider = undefined;
		this.toolbarColorDescEl = undefined;
		this.toolbarColorPickerEl = undefined;
		this.toolbarColorText = undefined;
		this.toolbarColorStatusEl = undefined;
		this.toolbarColorSwatchBtns = [];
		this.toolbarOrderDescEl = undefined;
		this.toolbarOrderListEl = undefined;
		this.toolbarHoverToggle = undefined;
		this.customPromptCountEl = undefined;
		this.customSkillsSummaryEl = undefined;
		this.customSkillsListEl = undefined;
		this.discoveredSkillsSummaryEl = undefined;
		this.discoveredSkillsMissingEl = undefined;
		this.discoveredSkillsListEl = undefined;
		this.skinPreviewPills = [];
		this.skinGalleryEl = undefined;
		this.skinSummaryEl = undefined;
		this.saveDirSetting = undefined;
		this.saveDirText = undefined;
		this.hotkeyStatusEl = undefined;
		this.translateHotkeyStatusEl = undefined;
		this.ocrLangWrapEl = undefined;
		this.lastOcrSig = "";
		this.visionProfileEl = undefined;
		this.ttsEngineDropdown = undefined;
		this.ttsStatusBannerEl = undefined;
		this.ttsStatusSubEl = undefined;
		this.ttsCatalogEl = undefined;
		this.ttsSpeakerWrapEl = undefined;
		this.ttsCustomModelsEl = undefined;
		this.ttsStorageSetting = undefined;
		this.ttsStorageText = undefined;
		this.ttsProgressDom.clear();
	}

	private async saveAndSyncHelper(): Promise<void> {
		await this.plugin.saveSettings();
		this.plugin.syncHelperState();
	}

	private syncOverlayAndScheduleSave(): void {
		this.plugin.syncOverlayPreferences();
		this.plugin.scheduleSaveSettings();
	}

	private addHelperToggle(parent: HTMLElement, name: string, desc: string, key: BooleanSettingKey): void {
		const s = this.plugin.settings;
		new Setting(parent)
			.setName(name)
			.setDesc(desc)
			.addToggle((t) =>
				t.setValue(s[key]).onChange(async (val) => {
					s[key] = val;
					await this.saveAndSyncHelper();
				}),
			);
	}

	private createMiniButton(
		parent: HTMLElement,
		text: string,
		onClick: () => unknown,
		variant?: "cta" | "warn",
	): HTMLButtonElement {
		const cls = variant ? `sa-skill-mini-btn mod-${variant}` : "sa-skill-mini-btn";
		const btn = parent.createEl("button", { cls, text, attr: { type: "button" } });
		btn.addEventListener("click", () => {
			void onClick();
		});
		return btn;
	}

	private renderToggleButtonGroup<T extends string>(opts: {
		parent: HTMLElement;
		groupCls: string;
		buttonCls: string;
		ariaLabel: string;
		items: ReadonlyArray<{ id: T; label: string }>;
		getActive: () => T;
		onSelect: (id: T) => void;
	}): void {
		const group = opts.parent.createDiv({
			cls: opts.groupCls,
			attr: { role: "group", "aria-label": opts.ariaLabel },
		});
		const buttons = new Map<T, HTMLButtonElement>();
		const sync = () => {
			const current = opts.getActive();
			for (const [id, b] of buttons) {
				const active = current === id;
				b.toggleClass("is-active", active);
				b.setAttr("aria-pressed", active ? "true" : "false");
			}
		};
		for (const item of opts.items) {
			const btn = group.createEl("button", {
				text: item.label,
				cls: opts.buttonCls,
				attr: { type: "button" },
			});
			buttons.set(item.id, btn);
			btn.addEventListener("click", () => {
				if (opts.getActive() === item.id) return;
				opts.onSelect(item.id);
				sync();
			});
		}
		sync();
	}

	private cancelScan(next: ModelScan): void {
		this.scanSeq++;
		this.scanAbort?.abort();
		this.scanAbort = undefined;
		this.scan = next;
		this.renderModels();
	}

	private async scanModels(force = false): Promise<void> {
		void this.plugin.refreshAvailableModels({ force, silent: true }).then(() => {
			if (this.isVisible && this.activeTab === "translation") {
				this.renderModels();
			}
		});
		let ep;
		try {
			ep = this.plugin.getEndpoint();
		} catch (err) {
			const msg = errorMessage(err);
			this.cancelScan({ ...EMPTY_SCAN, notice: `完成连接配置后会自动扫描模型列表。${msg}` });
			return;
		}
		const key = JSON.stringify([ep.format, ep.endpoint, ep.apiKey]);
		if (!force && key === this.scan.key && (this.scan.pending || !this.scan.error)) {
			this.renderModels();
			return;
		}
		this.cancelScan({ ...EMPTY_SCAN, key, pending: true });
		const seq = this.scanSeq;
		const abort = new AbortController();
		this.scanAbort = abort;
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			abort.abort();
		}, SCAN_TIMEOUT_MS);

		let next: ModelScan;
		try {
			const models = await listModels(ep, corsSafeFetch, abort.signal);
			next = { ...EMPTY_SCAN, key, models };
		} catch (err) {
			let msg = errorMessage(err);
			if (timedOut) msg = `${ep.endpoint} 在 ${SCAN_TIMEOUT_MS / 1000} 秒内未响应`;
			next = { ...EMPTY_SCAN, key, error: msg };
		} finally {
			clearTimeout(timer);
		}
		if (seq !== this.scanSeq) return;
		this.scanAbort = undefined;
		this.scan = next;
		this.renderModels();
	}

	private renderModels(): void {
		const dd = this.modelDropdown;
		const statusEl = this.modelStatusEl;
		if (!dd || !statusEl) return;
		const { key, models, pending, error, notice } = this.scan;
		const catalog = this.plugin.getModelCatalog();
		const current = this.plugin.settings.model;
		const sel = dd.selectEl;
		sel.empty();
		const catalogMap = new Map(catalog.models.map((m) => [m.id, m]));
		const parsed =
			models.length > 0 && catalogMap.size > 0
				? models.map(
						(id) =>
							catalogMap.get(id) ??
							parseAvailableModelsPayload([id], this.plugin.settings.apiFormat)[0],
					).filter(Boolean)
				: parseAvailableModelsPayload(models, this.plugin.settings.apiFormat);
		dd.addOption("", pending ? "正在扫描…" : `从 ${models.length} 个模型中选择`);
		const groups = groupModelsByProvider(parsed);
		const useGroups = groups.length > 1 || (groups.length === 1 && groups[0].provider !== "Other");
		for (const g of groups) {
			const container: HTMLElement = useGroups
				? (() => {
						const og = sel.ownerDocument.createElement("optgroup");
						og.label = `${g.provider} (${g.models.length})`;
						sel.appendChild(og);
						return og;
					})()
				: sel;
			for (const m of g.models) {
				const opt = sel.ownerDocument.createElement("option");
				opt.value = m.id;
				opt.textContent = m.displayName && m.displayName !== m.id ? `${m.id} — ${m.displayName}` : m.id;
				container.appendChild(opt);
			}
		}
		dd.setValue(models.includes(current) ? current : "");
		dd.setDisabled(pending);
		sel.toggle(pending || models.length > 0);
		statusEl.removeClass("mod-warning");
		const missingDiag = this.plugin.getMissingSecretDiagnostic();
		const missingHint = missingDiag
			? `（提示：Keychain 中未找到 Secret ID "${missingDiag.missingId}"${missingDiag.availableIds.length ? `；可用：${missingDiag.availableIds.join(", ")}` : ""}）`
			: "";
		if (pending) {
			statusEl.setText("正在扫描服务端可用模型…");
		} else if (notice) {
			statusEl.setText(`${notice}${missingHint}`);
			if (missingDiag) statusEl.addClass("mod-warning");
		} else if (error) {
			statusEl.setText(`获取模型列表失败：${error}${missingHint}`);
			statusEl.addClass("mod-warning");
		} else if (!key) {
			statusEl.setText(missingHint);
			if (missingDiag) statusEl.addClass("mod-warning");
		} else if (models.length === 0) {
			statusEl.setText(`服务端未返回模型列表，请手动输入模型名称。${missingHint}`);
		} else {
			const extra = current && !models.includes(current) ? `（当前模型 “${current}” 不在列表中）` : "";
			statusEl.setText(`已发现 ${models.length} 个可用模型。${extra}${missingHint}`);
		}
	}

	display(): void {
		const { containerEl } = this;
		this.isVisible = true;
		containerEl.empty();
		this.clearSubscriptions();
		this.clearTabDomRefs();
		this.tabButtons.clear();
		this.tabDots.clear();

		const root = containerEl.createDiv({ cls: "sa-settings-root" });

		const header = root.createDiv({ cls: "sa-settings-header" });
		header.createEl("h2", { cls: "sa-settings-title", text: "划词翻译与朗读（全局助手）" });

		const statusBtn = header.createEl("button", {
			cls: "sa-header-status-pill",
			attr: { type: "button" },
		});
		this.headerStatusBtn = statusBtn;
		statusBtn.createSpan({ cls: "sa-status-dot" });
		this.headerStatusTextEl = statusBtn.createSpan({ cls: "sa-status-text" });
		statusBtn.addEventListener("click", () => {
			this.selectTab(this.headerStatusTargetTab, { scrollTop: true });
		});

		const nav = root.createEl("nav", {
			cls: "sa-settings-nav",
			attr: { "aria-label": "Selection Assistant 设置分类" },
		});
		const tablist = nav.createDiv({
			cls: "sa-settings-tablist",
			attr: { role: "tablist", "aria-label": "设置分类标签" },
		});

		for (const tab of SETTINGS_TABS) {
			const btn = tablist.createEl("button", {
				cls: "sa-settings-tab",
				attr: {
					type: "button",
					role: "tab",
					id: `sa-tab-${tab.id}`,
					title: tab.description,
				},
			});
			btn.createSpan({ cls: "sa-settings-tab-label", text: tab.label });
			const dot = btn.createSpan({ cls: "sa-tab-dot is-hidden", attr: { "aria-hidden": "true" } });
			this.tabButtons.set(tab.id, btn);
			this.tabDots.set(tab.id, dot);

			btn.addEventListener("click", () => {
				this.selectTab(tab.id, { scrollTop: true });
			});
			btn.addEventListener("keydown", (ev) => {
				if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
				const nextId = getNextSettingsTabId(tab.id, ev.key);
				if (!nextId) return;
				ev.preventDefault();
				this.selectTab(nextId, { focusTab: true, scrollTop: true });
			});
		}

		this.tabPanelEl = root.createDiv({
			cls: "sa-tab-panel",
			attr: { role: "tabpanel" },
		});

		this.syncTabBarSelection();
		this.updateHeaderStatus();
		this.updateTabBadges();
		this.renderActiveTab();

		this.unsubscribeDiag = this.plugin.onDiagnosticsUpdated(() => {
			this.updateHeaderStatus();
			this.updateTabBadges();
			if (this.activeTab === "general") {
				this.renderGeneralOverview();
			} else if (this.activeTab === "diagnostics") {
				this.renderDiagnostics();
			} else if (this.activeTab === "tts") {
				if (this.plugin.ttsDownloader.isBusy("runtime")) {
					// Avoid tearing down the active runtime Cancel button during download ticks
					this.updateOfflineTtsStatusSubText();
				} else {
					this.renderOfflineTtsStatus();
				}
			} else if (this.activeTab === "screenshot") {
				this.refreshOcrLanguageSectionIfChanged();
			}
		});
		this.unsubscribeUiPrefs = this.plugin.onUiPrefsUpdated(() => {
			this.syncScaleControls();
			if (this.activeTab === "general") {
				this.renderGeneralOverview();
			}
		});
		this.unsubscribeTtsDl = this.plugin.ttsDownloader.onChange(() => this.handleTtsDownloadTick());
		this.unsubscribeModelCatalog = this.plugin.subscribeModelCatalog(() => {
			if (this.activeTab === "floating") {
				this.syncFloatingLiveStatus();
			}
		});
	}

	private selectTab(id: SettingsTabId, opts?: { focusTab?: boolean; scrollTop?: boolean }): void {
		const changed = this.activeTab !== id;
		this.activeTab = id;
		this.syncTabBarSelection();
		if (changed) {
			this.renderActiveTab();
			if (opts?.scrollTop) {
				this.scrollPanelIntoView();
			}
		}
		if (opts?.focusTab) {
			this.tabButtons.get(id)?.focus();
		}
	}

	private scrollPanelIntoView(): void {
		const scrollHost =
			this.containerEl.scrollHeight > this.containerEl.clientHeight
				? this.containerEl
				: this.containerEl.closest<HTMLElement>(".vertical-tab-content");
		if (scrollHost && scrollHost.scrollTop > 0) {
			scrollHost.scrollTop = 0;
		}
	}

	private syncTabBarSelection(): void {
		for (const [id, btn] of this.tabButtons) {
			const active = id === this.activeTab;
			btn.toggleClass("is-active", active);
			btn.setAttr("aria-selected", active ? "true" : "false");
			btn.setAttr("tabindex", active ? "0" : "-1");
			if (active) {
				btn.setAttr("aria-controls", `sa-tabpanel-${id}`);
			} else {
				btn.removeAttribute("aria-controls");
			}
		}
		if (this.tabPanelEl) {
			this.tabPanelEl.setAttr("id", `sa-tabpanel-${this.activeTab}`);
			this.tabPanelEl.setAttr("aria-labelledby", `sa-tab-${this.activeTab}`);
		}
	}

	private tryGetConnection(): { ok: true; conn: Connection } | { ok: false; error: string } {
		try {
			return { ok: true, conn: this.plugin.getConnection() };
		} catch (err) {
			return { ok: false, error: errorMessage(err) };
		}
	}

	private isHelperUnhealthy(st: HelperStatusSnapshot): boolean {
		return this.plugin.settings.enabled && st.state !== "starting" && !(st.state === "running" && st.mouseHookActive);
	}

	private updateHeaderStatus(): void {
		const btn = this.headerStatusBtn;
		const textEl = this.headerStatusTextEl;
		if (!btn || !textEl) return;

		const s = this.plugin.settings;
		const st = this.plugin.getHelperStatus();
		const downloading = this.computeTtsDownloadSig().length > 0;

		const applyStatus = (
			cls: "is-ok" | "is-warn" | "is-busy" | "is-paused",
			text: string,
			targetTab: SettingsTabId,
			title: string,
		) => {
			btn.removeClass("is-ok", "is-warn", "is-busy", "is-paused");
			btn.addClass(cls);
			textEl.setText(text);
			this.headerStatusTargetTab = targetTab;
			btn.setAttr("title", title);
		};

		if (!s.enabled) {
			applyStatus("is-paused", "已暂停", "diagnostics", "全局划词助手已暂停，点击查看安全与诊断");
			return;
		}

		if (st.state === "running" && st.mouseHookActive) {
			if (downloading) {
				applyStatus("is-busy", "运行中 · 下载模型中", "tts", "离线语音模型正在后台下载，点击查看离线朗读进度");
			} else {
				applyStatus("is-ok", `运行中 · PID ${st.pid}`, "diagnostics", "全局划词助手运行正常，点击查看安全与诊断");
			}
			return;
		}

		if (st.state === "starting") {
			applyStatus("is-busy", "Helper 启动中…", "diagnostics", `正在启动 ${OS_LABEL} 划词助手进程，点击查看诊断`);
			return;
		}

		applyStatus("is-warn", "Helper 异常", "diagnostics", `${st.lastError || st.state} — 点击前往安全与诊断排查`);
	}

	private updateTabBadges(): void {
		const st = this.plugin.getHelperStatus();
		const entries: ReadonlyArray<[SettingsTabId, "none" | "warn" | "busy"]> = [
			["tts", this.computeTtsDownloadSig().length > 0 ? "busy" : "none"],
			["diagnostics", this.isHelperUnhealthy(st) ? "warn" : "none"],
			["translation", !this.tryGetConnection().ok ? "warn" : "none"],
		];

		for (const [id, mode] of entries) {
			const dot = this.tabDots.get(id);
			if (!dot) continue;
			dot.toggleClass("is-hidden", mode === "none");
			dot.toggleClass("is-warn", mode === "warn");
			dot.toggleClass("is-busy", mode === "busy");
		}
	}

	private renderActiveTab(): void {
		const panel = this.tabPanelEl;
		if (!panel) return;
		this.clearTabDomRefs();
		panel.empty();

		switch (this.activeTab) {
			case "general":
				this.renderGeneralTab(panel);
				break;
			case "appearance":
				this.renderAppearanceTab(panel);
				break;
			case "floating":
				this.renderFloatingTab(panel);
				break;
			case "translation":
				this.renderTranslationTab(panel);
				break;
			case "prompts":
				this.renderPromptsTab(panel);
				break;
			case "tts":
				this.renderTtsTab(panel);
				break;
			case "screenshot":
				this.renderScreenshotTab(panel);
				break;
			case "diagnostics":
				this.renderDiagnosticsTab(panel);
				break;
		}
	}

	private renderGeneralTab(panel: HTMLElement): void {
		new Setting(panel).setName("全局划词与触发开关").setHeading();

		this.addHelperToggle(
			panel,
			"启用全局划词助手",
			`开启后，在 ${OS_LABEL} 绝大部分应用内划词/双击选中文本弹出可拖拽的「翻译 / 复制 / 截图 / 解释 / 朗读 / 总结 / 提示词优化」浮栏，也可在视频/无文本画面用快捷键或 ${ALT_MOD_LABEL}+右键呼出截图浮栏。`,
			"enabled",
		);
		this.addHelperToggle(panel, "划词拖选触发", "按住鼠标左键拖动选中文本后弹出工具栏。", "dragEnabled");
		this.addHelperToggle(panel, "双击选中触发", "双击选中单词/词组后弹出工具栏（自动兼容三击选段）。", "dblClickEnabled");
		this.addHelperToggle(
			panel,
			IS_MAC ? "输入框全选触发（⌘+A 精简浮栏）" : "输入框全选触发（Ctrl+A 精简浮栏）",
			IS_MAC
				? "在任意应用或 Obsidian 的可编辑输入框/对话框内按 ⌘+A 全选已输入文本时弹出精简工具栏，仅直接展示「翻译」与「提示词优化」（其余按钮折叠在 » 中）；网页正文、终端与空输入框不会误触发，鼠标划选与双击仍保持原布局。"
				: "在任意应用或 Obsidian 的可编辑输入框/对话框内按 Ctrl+A 全选已输入文本时弹出精简工具栏，仅直接展示「翻译」与「提示词优化」（其余按钮折叠在 » 中）；网页正文、终端与空输入框不会误触发，鼠标划选与双击仍保持原布局。",
			"selectAllToolbarEnabled",
		);
		this.addHelperToggle(
			panel,
			IS_MAC
				? "非无障碍应用兼容模式（微信 / Telegram / PDF 等）"
				: "非 UIA 应用兼容模式（微信 / Telegram / PDF 等）",
			NATIVE_SEL_DESC,
			"compatFallbackEnabled",
		);

		new Setting(panel)
			.setName("功能模块快捷概览")
			.setDesc("点击任意卡片直接跳转到对应分类标签进行调整。")
			.setHeading();

		this.generalOverviewEl = panel.createDiv({ cls: "sa-overview-grid" });
		this.renderGeneralOverview();
	}

	private renderGeneralOverview(): void {
		const root = this.generalOverviewEl;
		if (!root) return;
		root.empty();

		const s = this.plugin.settings;
		const st = this.plugin.getHelperStatus();
		const activeSkin = resolveActiveSkinPreset(s.skinCategory, s.eastSkinId, s.westSkinId);
		const enabledInlineSkills = s.customTranslationSkills.filter(
			(item) => item.enabled && item.content.trim().length > 0,
		).length;
		const totalEnabledSkills = enabledInlineSkills + s.enabledSkillPaths.length;

		const connRes = this.tryGetConnection();
		const translationWarn = !connRes.ok;
		const translationSummary = connRes.ok
			? `${connRes.conn.model} · ${s.primaryTargetLanguage} ↔ ${s.secondaryTargetLanguage}`
			: connRes.error || "未完成翻译模型配置";

		let ttsSummary: string;
		if (this.computeTtsDownloadSig().length > 0) {
			ttsSummary = "离线神经语音模型正在下载中…";
		} else if (s.ttsEngine === "sherpa") {
			const cat = getCatalogModelById(s.ttsSherpaModelId);
			const custom = s.customTtsModels.find((item) => item.id === s.ttsSherpaModelId);
			const modelName = cat?.name ?? custom?.name ?? (s.ttsSherpaModelId || "未选择模型");
			ttsSummary = `Sherpa-ONNX · ${modelName}`;
		} else {
			ttsSummary = `${OS_LABEL} 系统离线语音 · ${st.voices.length} 个人声`;
		}

		const diagWarn = this.isHelperUnhealthy(st);
		let diagSummary: string;
		if (!s.enabled) {
			diagSummary = `全局监听已暂停 · 黑名单 ${s.blacklist.length} 项`;
		} else if (st.state === "running" && st.mouseHookActive) {
			diagSummary = `Helper 运行中 (PID ${st.pid}) · 黑名单 ${s.blacklist.length} 项`;
		} else {
			const errSuffix = st.lastError ? ` · ${st.lastError}` : "";
			diagSummary = `Helper ${st.state}${errSuffix}`;
		}

		const cards: ReadonlyArray<{
			tab: SettingsTabId;
			summary: string;
			warn?: boolean;
		}> = [
			{
				tab: "appearance",
				summary: `浮栏 ${s.toolbarScale}% · 字体 ${s.translationFontScale}% · ${activeSkin ? activeSkin.name : "默认皮肤"}`,
			},
			{
				tab: "translation",
				summary: translationSummary,
				warn: translationWarn,
			},
			{
				tab: "prompts",
				summary: `自定义 Prompt ${s.translationCustomPrompt.length} 字 · 已启用 ${totalEnabledSkills} 个 Skill`,
			},
			{
				tab: "tts",
				summary: ttsSummary,
			},
			{
				tab: "screenshot",
				summary: `快捷键 ${s.screenshotHotkey || DEFAULT_SCREENSHOT_HOTKEY} · 截图翻译：${s.screenshotTranslateEngine === "vision_llm" ? "视觉模型" : "本地 OCR"}`,
			},
			{
				tab: "diagnostics",
				summary: diagSummary,
				warn: diagWarn,
			},
		];

		for (const item of cards) {
			const title = getSettingsTabMeta(item.tab).label;
			const card = root.createEl("button", {
				cls: `sa-overview-card${item.warn ? " is-warn" : ""}`,
				attr: { type: "button", title: `跳转到「${title}」标签` },
			});
			const head = card.createDiv({ cls: "sa-overview-card-head" });
			head.createSpan({ cls: "sa-overview-card-title", text: title });
			head.createSpan({ cls: "sa-overview-card-arrow", text: "→", attr: { "aria-hidden": "true" } });
			card.createDiv({ cls: "sa-overview-card-desc", text: item.summary });
			card.addEventListener("click", () => {
				this.selectTab(item.tab, { scrollTop: true });
			});
		}
	}

	private renderScreenshotTab(containerEl: HTMLElement): void {
		const s = this.plugin.settings;

		new Setting(containerEl).setName("截图与视频画面唤起").setHeading();

		const saveDirSetting = new Setting(containerEl)
			.setName("截图默认保存目录")
			.setDesc(this.formatSaveDirDesc());
		this.saveDirSetting = saveDirSetting;
		const applySaveDir = async (dir: string) => {
			s.screenshotSaveDir = dir;
			this.saveDirText?.setValue(dir);
			this.saveDirSetting?.setDesc(this.formatSaveDirDesc());
			await this.saveAndSyncHelper();
		};
		saveDirSetting
			.addText((t) => {
				this.saveDirText = t;
				t.setPlaceholder(this.plugin.getDefaultPicturesDir())
					.setValue(s.screenshotSaveDir)
					.onChange((val) => {
						s.screenshotSaveDir = val.trim();
						this.saveDirSetting?.setDesc(this.formatSaveDirDesc());
						this.syncOverlayAndScheduleSave();
					});
			})
			.addButton((btn) =>
				btn.setButtonText("选择目录").onClick(async () => {
					const picked = await this.plugin.pickScreenshotFolder();
					if (!picked) return;
					await applySaveDir(picked);
				}),
			)
			.addButton((btn) =>
				btn.setButtonText("系统默认").onClick(() => applySaveDir("")),
			);

		this.addHelperToggle(
			containerEl,
			"截图时根据鼠标移动自动聚焦窗口",
			"开启后进入全屏截图时移动鼠标会自动识别并吸附光标所在窗口范围；关闭后默认全屏选区，点击锁定或直接拖拽框选。",
			"screenshotWindowFocusEnabled",
		);

		let hotkeyText: TextComponent | undefined;
		let translateHotkeyText: TextComponent | undefined;
		const hotkeySetting = new Setting(containerEl)
			.setName("视频/无文本画面唤起快捷键")
			.setDesc("在视频播放器、图片或任意无文本区域按下此快捷键唤起精简截图浮栏（不触发播放器暂停/全屏）。支持自定义，例如 Ctrl+Shift+A、Alt+Shift+S 或 F9。")
			.addText((t) => {
				hotkeyText = t;
				t.setPlaceholder(DEFAULT_SCREENSHOT_HOTKEY)
					.setValue(s.screenshotHotkey)
					.onChange(async (val) => {
						const spec = parseHotkeySpec(val);
						if (!spec.valid) {
							this.setHotkeyStatus(spec.error || "快捷键格式无效", true);
							return;
						}
						const conflict = this.findCollidingGlobalHotkey(spec, "screenshot");
						if (conflict) {
							this.setHotkeyStatus(`不能与${conflict}冲突，请先修改或清空其中之一`, true);
							return;
						}
						s.screenshotHotkey = spec.normalized;
						this.setHotkeyStatus(`已生效：${spec.normalized}`, false);
						await this.saveAndSyncHelper();
					});
				t.inputEl.addEventListener("keydown", async (ev) => {
					if (this.recordingHotkeyTarget !== "screenshot") return;
					ev.preventDefault();
					ev.stopPropagation();
					if (ev.key === "Escape") {
						this.stopHotkeyRecording("已取消录入", "screenshot");
						return;
					}
					const combo = this.keyboardEventToHotkey(ev);
					if (!combo) return;
					const spec = parseHotkeySpec(combo);
					if (!spec.valid) {
						this.setHotkeyStatus(spec.error || "请包含修饰键与主键", true);
						return;
					}
					const conflict = this.findCollidingGlobalHotkey(spec, "screenshot");
					if (conflict) {
						this.setHotkeyStatus(`不能与${conflict}冲突，请换一个组合键`, true);
						return;
					}
					s.screenshotHotkey = spec.normalized;
					t.setValue(spec.normalized);
					this.stopHotkeyRecording(`已录入并生效：${spec.normalized}`, "screenshot");
					await this.saveAndSyncHelper();
				});
				t.inputEl.addEventListener("blur", () => {
					if (this.recordingHotkeyTarget === "screenshot") {
						this.stopHotkeyRecording("", "screenshot");
					}
				});
			})
			.addButton((btn) =>
				btn.setButtonText("按键录入").onClick(() => {
					this.startHotkeyRecording("screenshot");
					hotkeyText?.inputEl.focus();
					this.setHotkeyStatus("请直接按下目标组合键（按 Esc 取消）…", false);
				}),
			)
			.addButton((btn) =>
				btn.setButtonText("恢复默认").onClick(async () => {
					this.stopHotkeyRecording("", "screenshot");
					const defaultSpec = parseHotkeySpec(DEFAULT_SCREENSHOT_HOTKEY);
					const conflict = this.findCollidingGlobalHotkey(defaultSpec, "screenshot");
					if (conflict && conflict.startsWith("全局悬浮窗热键")) {
						this.setHotkeyStatus(`恢复失败：${DEFAULT_SCREENSHOT_HOTKEY} 当前已被${conflict}占用`, true);
						return;
					}
					s.screenshotHotkey = DEFAULT_SCREENSHOT_HOTKEY;
					if (
						s.screenshotTranslateHotkey &&
						hotkeysShareChord(defaultSpec, parseOptionalHotkeySpec(s.screenshotTranslateHotkey))
					) {
						s.screenshotTranslateHotkey = "";
						translateHotkeyText?.setValue("");
						this.setTranslateHotkeyStatus("因与默认截图快捷键冲突已自动清空禁用", true);
					}
					hotkeyText?.setValue(DEFAULT_SCREENSHOT_HOTKEY);
					this.setHotkeyStatus(`已恢复默认：${DEFAULT_SCREENSHOT_HOTKEY}`, false);
					await this.saveAndSyncHelper();
				}),
			);
		this.hotkeyStatusEl = hotkeySetting.descEl.createDiv({ cls: "sa-model-status" });

		this.addHelperToggle(
			containerEl,
			"快捷键一步直达全屏截图",
			"关闭（默认）：按快捷键先在光标旁弹出精简「截图」浮栏；开启：按快捷键直接进入全屏截图模式。",
			"screenshotHotkeyDirectCapture",
		);
		this.addHelperToggle(
			containerEl,
			`${ALT_MOD_LABEL} + 鼠标右键在视频/任意画面唤起截图浮栏`,
			`按住 ${ALT_MOD_LABEL} 并在视频或任意位置点击鼠标右键，拦截原生右键菜单并在光标旁呼出精简截图浮栏（不触发暂停或全屏）。`,
			"altRightClickToolbarEnabled",
		);

		new Setting(containerEl).setName("截图翻译").setHeading();

		new Setting(containerEl)
			.setName("截图翻译默认引擎")
			.setDesc("本地 OCR 速度极快且图像像素不出本机；多模态视觉模型对数学公式、代码块、复杂排版与混合语种更强。")
			.addDropdown((d) =>
				d
					.addOption("local_ocr", `${LOCAL_OCR_LABEL}（推荐，像素不出本机）`)
					.addOption("vision_llm", "多模态视觉大模型（公式/代码/多语种更强）")
					.setValue(s.screenshotTranslateEngine)
					.onChange(async (val) => {
						s.screenshotTranslateEngine = normalizeScreenshotTranslateEngine(val);
						await this.saveAndSyncHelper();
					}),
			);

		this.ocrLangWrapEl = containerEl.createDiv();
		this.renderOcrLanguageControl();

		const translateHotkeySetting = new Setting(containerEl)
			.setName("截图翻译独立快捷键")
			.setDesc(
				"留空表示禁用独立全局热键（仍可在截图浮栏或命令面板中发起截图翻译）。建议避开 Ctrl+Shift+T、Win+Shift+T、Alt+Shift+* 等常用系统/浏览器组合键，例如 Ctrl+Alt+Q 或 F10。",
			)
			.addText((t) => {
				translateHotkeyText = t;
				t.setPlaceholder("留空禁用（例如 Ctrl+Alt+Q）")
					.setValue(s.screenshotTranslateHotkey)
					.onChange(async (val) => {
						const spec = parseOptionalHotkeySpec(val);
						if (!spec.valid) {
							this.setTranslateHotkeyStatus(spec.error || "快捷键格式无效", true);
							return;
						}
						if (spec.normalized) {
							const conflict = this.findCollidingGlobalHotkey(spec, "screenshot_translate");
							if (conflict) {
								this.setTranslateHotkeyStatus(`不能与${conflict}相同，请更换组合键`, true);
								return;
							}
						}
						s.screenshotTranslateHotkey = spec.normalized;
						this.setTranslateHotkeyStatus(
							spec.normalized ? `已生效：${spec.normalized}` : "已清空禁用（不占用全局热键）",
							false,
						);
						await this.saveAndSyncHelper();
					});
				t.inputEl.addEventListener("keydown", async (ev) => {
					if (this.recordingHotkeyTarget !== "screenshot_translate") return;
					ev.preventDefault();
					ev.stopPropagation();
					if (ev.key === "Escape") {
						this.stopHotkeyRecording("已取消录入", "screenshot_translate");
						return;
					}
					const combo = this.keyboardEventToHotkey(ev);
					if (!combo) return;
					const spec = parseOptionalHotkeySpec(combo);
					if (!spec.valid || !spec.normalized) {
						this.setTranslateHotkeyStatus(spec.error || "请包含修饰键与主键", true);
						return;
					}
					const conflict = this.findCollidingGlobalHotkey(spec, "screenshot_translate");
					if (conflict) {
						this.setTranslateHotkeyStatus(`不能与${conflict}相同，请换一个组合键`, true);
						return;
					}
					s.screenshotTranslateHotkey = spec.normalized;
					t.setValue(spec.normalized);
					this.stopHotkeyRecording(`已录入并生效：${spec.normalized}`, "screenshot_translate");
					await this.saveAndSyncHelper();
				});
				t.inputEl.addEventListener("blur", () => {
					if (this.recordingHotkeyTarget === "screenshot_translate") {
						this.stopHotkeyRecording("", "screenshot_translate");
					}
				});
			})
			.addButton((btn) =>
				btn.setButtonText("录制快捷键").onClick(() => {
					this.startHotkeyRecording("screenshot_translate");
					translateHotkeyText?.inputEl.focus();
					this.setTranslateHotkeyStatus("请直接按下目标组合键（按 Esc 取消）…", false);
				}),
			)
			.addButton((btn) =>
				btn.setButtonText("清空禁用").onClick(async () => {
					this.stopHotkeyRecording("", "screenshot_translate");
					s.screenshotTranslateHotkey = "";
					translateHotkeyText?.setValue("");
					this.setTranslateHotkeyStatus("已清空禁用（不占用全局热键）", false);
					await this.saveAndSyncHelper();
				}),
			);
		this.translateHotkeyStatusEl = translateHotkeySetting.descEl.createDiv({ cls: "sa-model-status" });

		this.addHelperToggle(
			containerEl,
			"截图翻译时同时保存原图",
			"关闭（默认）：仅执行识别与翻译，不额外写入本地图片文件；开启：将框选区域同步保存到上方截图默认保存目录。",
			"screenshotTranslateSaveImage",
		);

		new Setting(containerEl)
			.setName("视觉模型复用主翻译连接")
			.setDesc("开启（默认）：多模态视觉引擎复用「翻译服务」中的 Endpoint、API Key 与模型（调用时自动省略 reasoning_effort）；关闭：独立配置视觉专用模型连接。")
			.addToggle((t) =>
				t.setValue(s.screenshotVisionUseMain).onChange(async (val) => {
					s.screenshotVisionUseMain = val;
					await this.plugin.saveSettings();
					this.renderVisionProfileControls();
				}),
			);

		this.visionProfileEl = containerEl.createDiv({ cls: "sa-vision-profile-section" });
		this.renderVisionProfileControls();
	}

	private computeOcrSig(): string {
		const st = this.plugin.getHelperStatus();
		return `${st.state}|${st.ocrAvailable ? "1" : "0"}|${st.ocrLanguages.join(",")}`;
	}

	private refreshOcrLanguageSectionIfChanged(): void {
		const nextSig = this.computeOcrSig();
		if (nextSig !== this.lastOcrSig) {
			this.renderOcrLanguageControl();
		}
	}

	private renderOcrLanguageControl(): void {
		const wrap = this.ocrLangWrapEl;
		if (!wrap) return;
		wrap.empty();
		this.lastOcrSig = this.computeOcrSig();

		const s = this.plugin.settings;
		const st = this.plugin.getHelperStatus();
		const langs = st.ocrLanguages;

		let desc: string;
		let warn = false;
		if (st.ocrAvailable && langs.length > 0) {
			desc = `已检测到 ${langs.length} 个 ${LOCAL_OCR_LABEL} 语言包（${langs.join("、")}）。选「自动」时优先匹配主/副目标语种。`;
		} else if (st.state !== "running") {
			desc = `Helper 当前未运行，启动后将自动检测系统已安装的 ${LOCAL_OCR_LABEL} 语言包。`;
		} else {
			desc = IS_MAC
				? "未检测到可用的 macOS Vision 本地 OCR 语言，请确认系统版本支持或切换为多模态视觉大模型。"
				: "未检测到可用的 Windows 本地 OCR 语言包。请在 Windows「设置 → 时间和语言 → 语言」中安装语言包，或切换为多模态视觉大模型。";
			warn = true;
		}

		const ocrSetting = new Setting(wrap)
			.setName(IS_MAC ? "macOS Vision OCR 语言" : "Windows OCR 语言包")
			.setDesc(desc)
			.addDropdown((d) => {
				d.addOption("auto", "自动（跟随主/副目标语种）");
				for (const lang of langs) {
					d.addOption(lang, lang);
				}
				const savedLang = (s.screenshotOcrLanguage || "auto").trim() || "auto";
				if (savedLang !== "auto" && !langs.includes(savedLang)) {
					d.addOption(savedLang, `${savedLang}（当前未检测到）`);
				}
				d.setValue(savedLang).onChange(async (val) => {
					s.screenshotOcrLanguage = val || "auto";
					await this.saveAndSyncHelper();
				});
			});
		if (warn) {
			ocrSetting.descEl.addClass("mod-warning");
		}
	}

	private renderVisionProfileControls(): void {
		const wrap = this.visionProfileEl;
		if (!wrap) return;
		wrap.empty();

		const s = this.plugin.settings;
		if (s.screenshotVisionUseMain) return;

		const isOpenAI = s.screenshotVisionApiFormat === "openai";

		new Setting(wrap)
			.setName("视觉 API 格式")
			.setDesc("独立视觉连接使用的接口协议格式（OpenAI-compatible 或 Anthropic）。")
			.addDropdown((d) =>
				d
					.addOption("openai", "OpenAI-compatible")
					.addOption("anthropic", "Anthropic")
					.setValue(s.screenshotVisionApiFormat)
					.onChange(async (val) => {
						s.screenshotVisionApiFormat = val as ApiFormat;
						await this.plugin.saveSettings();
						this.renderVisionProfileControls();
					}),
			);

		new Setting(wrap)
			.setName("视觉 Endpoint")
			.setDesc(
				isOpenAI
					? `视觉模型的 OpenAI 兼容基础 URL，例如 ${DEFAULT_OPENAI_ENDPOINT} 或 https://api.openai.com/v1`
					: `留空使用 Anthropic 官方接口 (${ANTHROPIC_ENDPOINT})，或填写兼容代理地址。`,
			)
			.addText((t) =>
				t
					.setPlaceholder(isOpenAI ? DEFAULT_OPENAI_ENDPOINT : ANTHROPIC_ENDPOINT)
					.setValue(s.screenshotVisionEndpoint)
					.onChange(async (val) => {
						s.screenshotVisionEndpoint = val.trim();
						await this.plugin.saveSettings();
					}),
			);

		new Setting(wrap)
			.setName("视觉 API Key (Secret)")
			.setDesc("保存在 Obsidian Secret Storage 中，专用于独立视觉模型请求。绝不通过明文 http:// 发往非本机地址。")
			.addComponent((el) =>
				new SecretComponent(this.app, el).setValue(s.screenshotVisionApiKeySecret).onChange(async (val) => {
					s.screenshotVisionApiKeySecret = val ?? "";
					await this.plugin.saveSettings();
				}),
			);

		new Setting(wrap)
			.setName("视觉模型名")
			.setDesc("填写支持图像输入（Vision / 多模态）的模型名称。")
			.addText((t) =>
				t
					.setPlaceholder(isOpenAI ? "例如 gpt-4o-mini / qwen2.5-vl-72b" : DEFAULT_CLAUDE_MODEL)
					.setValue(s.screenshotVisionModel)
					.onChange(async (val) => {
						s.screenshotVisionModel = val.trim();
						await this.plugin.saveSettings();
					}),
			);
	}

	private renderAppearanceTab(containerEl: HTMLElement): void {
		const s = this.plugin.settings;

		new Setting(containerEl).setName("界面尺寸与字体缩放").setHeading();

		const toolbarScaleSetting = new Setting(containerEl)
			.setName("工具栏与浮窗 UI 大小")
			.setDesc(this.formatToolbarScaleDesc(s.toolbarScale))
			.addSlider((sl) => {
				this.toolbarScaleSlider = sl;
				sl.setLimits(MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, 5)
					.setValue(s.toolbarScale)
					.setDynamicTooltip()
					.onChange((val) => {
						s.toolbarScale = clampScale(val, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, 100);
						toolbarScaleSetting.setDesc(this.formatToolbarScaleDesc(s.toolbarScale));
						this.syncOverlayAndScheduleSave();
					});
			});
		this.toolbarScaleSetting = toolbarScaleSetting;

		const presetSetting = new Setting(containerEl)
			.setName("工具栏尺寸快捷预设与预览")
			.setDesc("一键切换常用尺寸；开启实时预览后，拖动上方滑块可直接看到浮栏与卡片大小变化。");
		for (const [label, pct] of [
			["紧凑 85%", 85],
			["标准 100%", 100],
			["大号 125%", 125],
			["超大 150%", 150],
		] as const) {
			presetSetting.addButton((btn) =>
				btn.setButtonText(label).onClick(() => {
					s.toolbarScale = pct;
					this.syncScaleControls();
					this.syncOverlayAndScheduleSave();
				}),
			);
		}
		presetSetting
			.addButton((btn) =>
				btn
					.setButtonText("预览大小")
					.setCta()
					.onClick(() => {
						this.plugin.previewOverlayUi();
					}),
			)
			.addButton((btn) =>
				btn.setButtonText("关闭预览").onClick(() => {
					this.plugin.dismissOverlayUi();
				}),
			);

		const fontScaleSetting = new Setting(containerEl)
			.setName("翻译结果字体缩放")
			.setDesc(this.formatFontScaleDesc(s.translationFontScale))
			.addSlider((sl) => {
				this.fontScaleSlider = sl;
				sl.setLimits(MIN_FONT_SCALE, MAX_FONT_SCALE, 10)
					.setValue(s.translationFontScale)
					.setDynamicTooltip()
					.onChange((val) => {
						s.translationFontScale = clampScale(val, MIN_FONT_SCALE, MAX_FONT_SCALE, 100);
						fontScaleSetting.setDesc(this.formatFontScaleDesc(s.translationFontScale));
						this.syncOverlayAndScheduleSave();
					});
			})
			.addButton((btn) =>
				btn.setButtonText("重置 100%").onClick(() => {
					s.translationFontScale = 100;
					this.syncScaleControls();
					this.syncOverlayAndScheduleSave();
				}),
			);
		this.fontScaleSetting = fontScaleSetting;

		new Setting(containerEl)
			.setName("工具栏字体加粗")
			.setDesc("开启后悬浮工具栏按钮文字（翻译 / 朗读 / 复制 / 截图）以粗体显示，提升清晰度。")
			.addToggle((t) =>
				t.setValue(s.toolbarFontBold).onChange((val) => {
					s.toolbarFontBold = val;
					this.syncSkinPreviewTypography();
					this.syncOverlayAndScheduleSave();
				}),
			);

		const toolbarColorSetting = new Setting(containerEl).setName("工具栏字体颜色");
		this.toolbarColorDescEl = toolbarColorSetting.descEl.createDiv({ text: this.formatToolbarColorDesc() });

		const colorPickerEl = toolbarColorSetting.controlEl.createEl("input", {
			cls: "sa-color-picker",
			attr: {
				type: "color",
				"aria-label": "选择工具栏自定义字体颜色",
				title: "选择自定义字体颜色",
			},
		});
		this.toolbarColorPickerEl = colorPickerEl;
		colorPickerEl.value = this.resolvePickerDisplayColor();
		colorPickerEl.addEventListener("input", () => {
			const norm = normalizeHexColor(colorPickerEl.value);
			if (!norm) return;
			this.applyToolbarTextColor(norm, true);
		});

		toolbarColorSetting
			.addText((t) => {
				this.toolbarColorText = t;
				t.inputEl.setAttr("aria-label", "工具栏自定义字体颜色十六进制值");
				t.setPlaceholder("留空跟随皮肤 (如 #FFFFFF)")
					.setValue(s.toolbarTextColor)
					.onChange((val) => {
						const trimmed = val.trim();
						if (!trimmed) {
							this.applyToolbarTextColor("", false);
							return;
						}
						const norm = normalizeHexColor(trimmed);
						if (!norm) {
							this.setToolbarColorStatus("颜色格式无效，请输入如 #FFFFFF 或 #38BDF8", true);
							return;
						}
						this.applyToolbarTextColor(norm, false);
					});
				t.inputEl.addEventListener("blur", () => {
					t.setValue(s.toolbarTextColor || "");
					this.setToolbarColorStatus("", false);
				});
			})
			.addButton((btn) =>
				btn.setButtonText("跟随皮肤").onClick(() => {
					this.applyToolbarTextColor("", true);
				}),
			);

		this.toolbarColorStatusEl = toolbarColorSetting.descEl.createDiv({ cls: "sa-model-status" });
		const swatchBar = toolbarColorSetting.descEl.createDiv({
			cls: "sa-color-swatch-bar",
			attr: { role: "group", "aria-label": "常用工具栏字体颜色" },
		});
		this.toolbarColorSwatchBtns = [];
		for (const preset of TOOLBAR_TEXT_COLOR_PRESETS) {
			const sw = swatchBar.createEl("button", {
				cls: "sa-color-swatch",
				attr: {
					type: "button",
					title: `${preset.label} (${preset.hex})`,
					"aria-label": `设为${preset.label} ${preset.hex}`,
					"aria-pressed": s.toolbarTextColor === preset.hex ? "true" : "false",
				},
			});
			sw.style.background = preset.hex;
			sw.addEventListener("click", () => {
				this.applyToolbarTextColor(preset.hex, true);
			});
			this.toolbarColorSwatchBtns.push({ hex: preset.hex, btn: sw });
		}
		this.syncToolbarColorControls(false);

		new Setting(containerEl)
			.setName("启用按钮悬停次级选项")
			.setDesc("鼠标悬停在工具栏主按钮上时，上方自动弹出 90% 尺寸的配对次级按钮；右侧「»」展开按钮始终保留。")
			.addToggle((t) => {
				this.toolbarHoverToggle = t;
				t.setValue(s.toolbarHoverEnabled).onChange((val) => {
					s.toolbarHoverEnabled = val;
					this.renderToolbarOrderList();
					this.syncOverlayAndScheduleSave();
				});
			});

		const orderSetting = new Setting(containerEl)
			.setName("工具栏按钮显示顺序")
			.addButton((btn) =>
				btn.setButtonText("恢复默认顺序与配对").onClick(() => {
					s.toolbarOrder = [...DEFAULT_TOOLBAR_ORDER];
					s.toolbarHoverMap = { ...DEFAULT_TOOLBAR_HOVER_MAP };
					s.toolbarHoverEnabled = true;
					this.toolbarHoverToggle?.setValue(true);
					this.renderToolbarOrderList();
					this.syncOverlayAndScheduleSave();
				}),
			);
		this.toolbarOrderDescEl = orderSetting.descEl.createDiv({ text: this.formatToolbarOrderDesc() });
		this.toolbarOrderListEl = containerEl.createDiv({
			cls: "sa-order-list",
			attr: { role: "list", "aria-label": "工具栏按钮显示顺序" },
		});
		this.renderToolbarOrderList();

		new Setting(containerEl).setName("工具栏皮肤与主题风格").setHeading();

		new Setting(containerEl)
			.setName("皮肤风格体系（东 / 西方独立切换）")
			.setDesc("独立切换默认跟随、中国 24 节气或西方主流节日风格（东/西方不混排）。")
			.addButton((btn) =>
				btn
					.setButtonText("预览皮肤")
					.setCta()
					.onClick(() => {
						this.plugin.previewOverlayUi();
					}),
			)
			.addButton((btn) =>
				btn.setButtonText("关闭预览").onClick(() => {
					this.plugin.dismissOverlayUi();
				}),
			);

		const skinToolbarEl = containerEl.createDiv({ cls: "sa-skin-toolbar" });
		this.renderToggleButtonGroup<SkinCategory>({
			parent: skinToolbarEl,
			groupCls: "sa-skin-cat-tabs",
			buttonCls: "sa-skin-cat-btn",
			ariaLabel: "皮肤风格体系",
			items: [
				{ id: "default", label: "默认跟随" },
				{ id: "east", label: "东方 · 24节气" },
				{ id: "west", label: "西方 · 主流节日" },
			],
			getActive: () => s.skinCategory,
			onSelect: (id) => {
				s.skinCategory = id;
				this.updateSkinSummary();
				this.syncToolbarColorControls(false);
				this.renderSkinGallery();
				this.syncOverlayAndScheduleSave();
			},
		});

		this.skinSummaryEl = skinToolbarEl.createDiv({ cls: "sa-skin-active-summary" });
		this.updateSkinSummary();

		this.skinGalleryEl = containerEl.createDiv({ cls: "sa-skin-gallery-wrap" });
		this.renderSkinGallery();
	}

	private syncFloatingLiveStatus(): void {
		const s = this.plugin.settings;
		if (this.floatingTextScaleSetting && this.floatingTextScaleSlider) {
			const clamped = clampTranslatedTextScalePct(s.translationTextScalePct);
			this.floatingTextScaleSetting.setName(`译文字号缩放：${clamped}%`);
			this.floatingTextScaleSlider.setValue(clamped);
		}
		if (this.floatingCardSizeDescEl) {
			this.floatingCardSizeDescEl.setText(
				s.floatingCardCustomSize
					? `当前已记忆自定义尺寸：${s.floatingCardWidth} × ${s.floatingCardHeight} px`
					: `当前使用默认尺寸：${CARD_BASE_WIDTH} × ${CARD_BASE_HEIGHT} px`,
			);
		}
		if (this.floatingCardPosDescEl) {
			this.floatingCardPosDescEl.setText(
				s.floatingCardHasSavedPosition
					? `当前已记忆位置：(${s.floatingCardX}, ${s.floatingCardY})`
					: "当前模式：每次在鼠标光标旁打开",
			);
		}
	}

	private findCollidingGlobalHotkey(
		spec: { valid: boolean; ctrl: boolean; alt: boolean; shift: boolean; win: boolean; vk: number },
		exclude: "floating" | "screenshot" | "screenshot_translate",
	): string | null {
		if (!spec.valid || spec.vk <= 0) return null;
		const s = this.plugin.settings;
		if (exclude !== "floating") {
			const floatRaw = s.globalHotkey || "Alt+A";
			const floatSpec = parseFloatingHotkeySpec(floatRaw);
			if (hotkeysShareChord(spec, floatSpec)) {
				return `全局悬浮窗热键（${floatSpec.normalized || floatRaw}）`;
			}
		}
		if (exclude !== "screenshot") {
			const shotRaw = s.screenshotHotkey || DEFAULT_SCREENSHOT_HOTKEY;
			const shotSpec = parseHotkeySpec(shotRaw);
			if (hotkeysShareChord(spec, shotSpec)) {
				return `普通截图快捷键（${shotSpec.normalized || shotRaw}）`;
			}
		}
		if (exclude !== "screenshot_translate" && s.screenshotTranslateHotkey?.trim()) {
			const transRaw = s.screenshotTranslateHotkey.trim();
			const transSpec = parseOptionalHotkeySpec(transRaw);
			if (hotkeysShareChord(spec, transSpec)) {
				return `截图翻译快捷键（${transSpec.normalized || transRaw}）`;
			}
		}
		return null;
	}

	private updateFloatingHotkeyStatus(raw: string): { ok: boolean; normalized: string } {
		const el = this.floatingHotkeyStatusEl;
		const spec = parseFloatingHotkeySpec(raw || "Alt+A");
		if (!spec.valid) {
			if (el) {
				el.setText(`快捷键无效：“${raw}” — 需要 Ctrl/Alt/Win 修饰键+主键（例如 Alt+A）或功能键。`);
				el.addClass("mod-warning");
			}
			return { ok: false, normalized: "" };
		}
		const conflict = this.findCollidingGlobalHotkey(spec, "floating");
		if (conflict) {
			if (el) {
				el.setText(`冲突拦截：不能与${conflict}相同，请更换组合键！`);
				el.addClass("mod-warning");
			}
			return { ok: false, normalized: "" };
		}
		if (el) {
			el.removeClass("mod-warning");
			el.setText(`已规范化：${spec.normalized}（VK 0x${spec.vk.toString(16).toUpperCase()}）`);
		}
		return { ok: true, normalized: spec.normalized };
	}

	private renderFloatingTab(containerEl: HTMLElement): void {
		const s = this.plugin.settings;

		new Setting(containerEl).setName("全局剪贴板悬浮窗与右侧栏").setHeading();

		const quickRow = new Setting(containerEl)
			.setName("快捷操作")
			.setDesc("随时打开右侧栏多标签页、新建并行悬浮窗或清理未钉住窗口。");
		quickRow
			.addButton((b) =>
				b.setButtonText("打开右侧栏").onClick(() => {
					void this.plugin.activateRightSidebarView({ focusInput: true });
				}),
			)
			.addButton((b) =>
				b.setButtonText("新建悬浮窗").onClick(() => {
					void this.plugin.spawnParallelFloatingCard({ isIncognito: false });
				}),
			)
			.addButton((b) =>
				b.setButtonText("关闭未钉住").onClick(() => {
					this.plugin.desktopFloating?.closeAllUnpinnedCards();
				}),
			);

		new Setting(containerEl)
			.setName("启用全局剪贴板悬浮窗热键")
			.setDesc("开启后，在任意应用按全局热键（默认 Alt+A）呼出或收起独立无边框悬浮翻译卡。")
			.addToggle((t) =>
				t.setValue(s.globalHotkeyEnabled).onChange(async (val) => {
					s.globalHotkeyEnabled = val;
					await this.plugin.saveSettings();
					this.plugin.syncHelperState();
				}),
			);

		new Setting(containerEl)
			.setName("在本 Vault 中启用全局热键")
			.setDesc("多库同时打开时，可在辅助库关闭此项避免重复抢占 Alt+A。")
			.addToggle((t) =>
				t.setValue(s.enableGlobalHotkeyInThisVault).onChange(async (val) => {
					s.enableGlobalHotkeyInThisVault = val;
					await this.plugin.saveSettings();
					this.plugin.syncHelperState();
				}),
			);

		let floatingHotkeyText: TextComponent | undefined;
		const hotkeySetting = new Setting(containerEl)
			.setName("全局悬浮窗热键")
			.setDesc("默认 Alt+A（自动与截图快捷键及截图翻译快捷键做双向冲突拦截）。")
			.addText((t) => {
				floatingHotkeyText = t;
				t.setPlaceholder("Alt+A")
					.setValue(s.globalHotkey)
					.onChange((val) => {
						this.updateFloatingHotkeyStatus(val);
					});
				t.inputEl.addEventListener("focus", () => {
					this.plugin.setHotkeyCapturePaused(true);
				});
				t.inputEl.addEventListener("blur", async () => {
					if (this.recordingHotkeyTarget === "floating") {
						this.stopHotkeyRecording("", "floating");
					} else {
						this.plugin.setHotkeyCapturePaused(false);
					}
					const check = this.updateFloatingHotkeyStatus(t.getValue());
					if (check.ok) {
						s.globalHotkey = check.normalized;
						t.setValue(check.normalized);
						await this.plugin.saveSettings();
						this.plugin.syncHelperState();
						this.updateFloatingHotkeyStatus(s.globalHotkey);
					} else {
						t.setValue(s.globalHotkey);
					}
				});
				t.inputEl.addEventListener("keydown", async (ev) => {
					if (this.recordingHotkeyTarget === "floating") {
						ev.preventDefault();
						ev.stopPropagation();
						if (ev.key === "Escape") {
							this.stopHotkeyRecording("已取消录入", "floating");
							t.setValue(s.globalHotkey);
							this.updateFloatingHotkeyStatus(s.globalHotkey);
							return;
						}
						const combo = formatKeyboardEventToHotkey(ev);
						if (!combo) return;
						const check = this.updateFloatingHotkeyStatus(combo);
						if (!check.ok) return;
						s.globalHotkey = check.normalized;
						t.setValue(check.normalized);
						this.stopHotkeyRecording(`已录入并生效：${check.normalized}`, "floating");
						await this.plugin.saveSettings();
						this.plugin.syncHelperState();
						return;
					}
					if (ev.key === "Enter") {
						ev.preventDefault();
						t.inputEl.blur();
					}
				});
			})
			.addButton((btn) =>
				btn.setButtonText("按键录入").onClick(() => {
					this.startHotkeyRecording("floating");
					floatingHotkeyText?.inputEl.focus();
					if (this.floatingHotkeyStatusEl) {
						this.floatingHotkeyStatusEl.removeClass("mod-warning");
						this.floatingHotkeyStatusEl.setText("请直接按下目标组合键（按 Esc 取消）…");
					}
				}),
			)
			.addExtraButton((btn) =>
				btn
					.setIcon("rotate-ccw")
					.setTooltip("恢复默认 Alt+A")
					.onClick(async () => {
						this.stopHotkeyRecording("", "floating");
						const check = this.updateFloatingHotkeyStatus("Alt+A");
						if (!check.ok) return;
						s.globalHotkey = "Alt+A";
						await this.plugin.saveSettings();
						this.plugin.syncHelperState();
						if (this.isVisible && this.activeTab === "floating") {
							this.renderActiveTab();
						}
					}),
			);
		this.floatingHotkeyStatusEl = hotkeySetting.descEl.createDiv({ cls: "sa-model-status" });
		this.updateFloatingHotkeyStatus(s.globalHotkey);

		new Setting(containerEl)
			.setName("Helper 不可用时启用 Electron globalShortcut 回退")
			.setDesc("仅在原生 Helper 未运行或非 Windows 环境时使用 Electron 快捷键作为兜底。")
			.addToggle((t) =>
				t.setValue(s.fallbackElectronGlobalShortcut).onChange(async (val) => {
					s.fallbackElectronGlobalShortcut = val;
					await this.plugin.saveSettings();
					this.plugin.syncHelperState();
				}),
			);

		new Setting(containerEl).setName("窗口策略与安全").setHeading();

		new Setting(containerEl)
			.setName("多开窗口分配策略")
			.setDesc("smart-multi 会优先复用空闲未钉住卡片并在冲突/钉住/无痕时新开；always-new 每次都开新窗口。")
			.addDropdown((d) =>
				d
					.addOption("smart-multi", "智能多开（smart-multi）")
					.addOption("always-new", "总是新开（always-new）")
					.setValue(s.windowAllocationPolicy)
					.onChange(async (val) => {
						s.windowAllocationPolicy = val as WindowAllocationPolicy;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("最大并发悬浮窗数量")
			.setDesc("范围 1–20；超过上限时会保护已打开窗口并提示（Alt+Shift+N 仍可强制新开）。")
			.addSlider((sl) =>
				sl
					.setLimits(1, 20, 1)
					.setDynamicTooltip()
					.setValue(s.maxConcurrentWindows)
					.onChange(async (val) => {
						s.maxConcurrentWindows = Math.max(1, Math.min(20, Math.round(val)));
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName("新开悬浮窗默认钉住置顶")
			.setDesc("启用后新建悬浮窗默认处于 Pin 状态，不会被重复 Alt+A 自动收起。")
			.addToggle((t) =>
				t.setValue(s.defaultPinned).onChange(async (val) => {
					s.defaultPinned = val;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("默认显示双语对照")
			.setDesc("启用后悬浮窗与右侧栏新会话默认展开原文对照块。")
			.addToggle((t) =>
				t.setValue(s.defaultBilingual).onChange(async (val) => {
					s.defaultBilingual = val;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("唤起时自动翻译剪贴板")
			.setDesc("关闭后按 Alt+A 只弹出空卡片等待手动粘贴或输入。")
			.addToggle((t) =>
				t.setValue(s.autoTranslateClipboardOnOpen).onChange(async (val) => {
					s.autoTranslateClipboardOnOpen = val;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("默认跳过 URL 与代码块翻译")
			.setDesc("剪贴板内容是纯 URL 或完整代码块时直接原样格式化展示，不浪费 Token。")
			.addToggle((t) =>
				t.setValue(s.skipUrlAndCodeTranslation).onChange(async (val) => {
					s.skipUrlAndCodeTranslation = val;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName("启用剪贴板 3 层密钥安全守卫")
			.setDesc("拦截 OS 标记的敏感剪贴板内容、PEM 私钥、API Key、JWT 与高熵令牌。")
			.addToggle((t) =>
				t.setValue(s.secretGuardEnabled).onChange(async (val) => {
					s.secretGuardEnabled = val;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl).setName("外观、字号与尺寸/位置记忆").setHeading();

		new Setting(containerEl)
			.setName("悬浮窗主题")
			.setDesc("独立控制桌面悬浮窗的明暗主题。")
			.addDropdown((d) =>
				d
					.addOption("system", "跟随系统（system）")
					.addOption("dark", "深色（dark）")
					.addOption("light", "浅色（light）")
					.setValue(s.floatingThemeMode)
					.onChange(async (val) => {
						await this.plugin.setFloatingThemeMode(val as FloatingThemeMode);
					}),
			);

		new Setting(containerEl)
			.setName("默认界面与窗口缩放 (%)")
			.setDesc("范围 70%–200%，控制新建悬浮窗与右侧栏的初始缩放比例。")
			.addSlider((sl) =>
				sl
					.setLimits(70, 200, 5)
					.setDynamicTooltip()
					.setValue(s.defaultFontScalePct)
					.onChange(async (val) => {
						s.defaultFontScalePct = Math.max(70, Math.min(200, Math.round(val)));
						await this.plugin.saveSettings();
					}),
			);

		const textScaleSetting = new Setting(containerEl)
			.setName(`译文字号缩放：${clampTranslatedTextScalePct(s.translationTextScalePct)}%`)
			.setDesc("范围 80%–200%，与悬浮窗右下角 Aa 调光器实时双向同步。")
			.addSlider((sl) => {
				this.floatingTextScaleSlider = sl;
				sl.setLimits(TEXT_ZOOM_MIN_PCT, TEXT_ZOOM_MAX_PCT, 5)
					.setDynamicTooltip()
					.setValue(clampTranslatedTextScalePct(s.translationTextScalePct))
					.onChange(async (val) => {
						const applied = await this.plugin.setTranslationTextScalePct(val);
						textScaleSetting.setName(`译文字号缩放：${applied}%`);
					});
			})
			.addExtraButton((btn) =>
				btn
					.setIcon("rotate-ccw")
					.setTooltip("重置为 100%")
					.onClick(async () => {
						await this.plugin.setTranslationTextScalePct(TEXT_ZOOM_DEFAULT_PCT);
						this.syncFloatingLiveStatus();
					}),
			);
		this.floatingTextScaleSetting = textScaleSetting;

		const sizeSetting = new Setting(containerEl)
			.setName("悬浮窗尺寸记忆")
			.addButton((b) =>
				b.setButtonText(`重置尺寸 (${CARD_BASE_WIDTH} × ${CARD_BASE_HEIGHT})`).onClick(async () => {
					await this.plugin.resetFloatingCardSize();
					this.syncFloatingLiveStatus();
				}),
			);
		this.floatingCardSizeDescEl = sizeSetting.descEl.createDiv({ cls: "sa-model-status" });

		const posSetting = new Setting(containerEl)
			.setName("悬浮窗位置记忆")
			.addButton((b) =>
				b.setButtonText("重置位置（下次在光标旁打开）").onClick(async () => {
					await this.plugin.resetFloatingCardPosition();
					this.syncFloatingLiveStatus();
				}),
			);
		this.floatingCardPosDescEl = posSetting.descEl.createDiv({ cls: "sa-model-status" });
		this.syncFloatingLiveStatus();

		new Setting(containerEl).setName("进程放行与 Vault 保存").setHeading();

		new Setting(containerEl)
			.setName("全局热键放行进程（Bypass）")
			.setDesc("每行或逗号分隔填写进程名（如 blender），当这些软件处于前台时直接放行 Alt+A 给软件本身。")
			.addTextArea((ta) => {
				ta.setPlaceholder(DEFAULT_BYPASS_PROCESSES.join("\n"))
					.setValue(s.bypassProcesses.join("\n"))
					.onChange(async (val) => {
						const parts = val.split(/[\r\n,;]+/);
						s.bypassProcesses = normalizeProcessList(parts);
						await this.plugin.saveSettings();
						this.plugin.syncHelperState();
					});
				ta.inputEl.rows = 3;
			});

		new Setting(containerEl)
			.setName("译文保存目录（Vault 相对路径）")
			.setDesc("点击悬浮窗或右侧栏 Save 按钮时将译文 Markdown 保存到此文件夹。")
			.addText((t) => {
				t.setPlaceholder("inbox")
					.setValue(s.saveFolder)
					.onChange(async (val) => {
						s.saveFolder = val.trim() || "inbox";
						await this.plugin.saveSettings();
					});
			});
	}

	private renderTranslationTab(containerEl: HTMLElement): void {
		const s = this.plugin.settings;
		const isOpenAI = s.apiFormat === "openai";

		new Setting(containerEl).setName("翻译服务与语言").setHeading();

		new Setting(containerEl)
			.setName("API 格式")
			.setDesc("默认复用本机 OpenAI 兼容代理（127.0.0.1:8318/v1）；也可切换 Anthropic 格式。")
			.addDropdown((d) =>
				d
					.addOption("openai", "OpenAI-compatible")
					.addOption("anthropic", "Anthropic")
					.setValue(s.apiFormat)
					.onChange(async (val) => {
						s.apiFormat = val as "openai" | "anthropic";
						if (s.apiFormat === "openai" && s.model === DEFAULT_CLAUDE_MODEL) s.model = "";
						await this.plugin.saveSettings();
						this.updateTabBadges();
						if (this.isVisible && this.activeTab === "translation") {
							this.renderActiveTab();
						}
					}),
			);

		new Setting(containerEl)
			.setName("Endpoint")
			.setDesc(
				isOpenAI
					? `OpenAI 兼容基础 URL，例如 ${DEFAULT_OPENAI_ENDPOINT} 或 https://api.deepseek.com/v1`
					: `留空使用 Anthropic 官方接口 (${ANTHROPIC_ENDPOINT})，或填写兼容代理地址。`,
			)
			.addText((t) => {
				t.setPlaceholder(isOpenAI ? DEFAULT_OPENAI_ENDPOINT : ANTHROPIC_ENDPOINT)
					.setValue(s.endpoint)
					.onChange(async (val) => {
						s.endpoint = val.trim();
						this.cancelScan({ ...EMPTY_SCAN, notice: "按 Enter 或移出输入框以扫描模型列表。" });
						await this.plugin.saveSettings();
						this.updateTabBadges();
					});
				t.inputEl.addEventListener("blur", () => {
					void this.scanModels();
				});
				t.inputEl.addEventListener("keydown", (ev) => {
					if (ev.key === "Enter") void this.scanModels();
				});
			});

		if (!isOpenAI) {
			new Setting(containerEl)
				.setName("Anthropic API Key")
				.setDesc("保存在 Obsidian Secret Storage，仅在 Endpoint 留空时用于官方 Anthropic API。")
				.addComponent((el) =>
					new SecretComponent(this.app, el).setValue(s.apiKeySecret).onChange(async (val) => {
						s.apiKeySecret = val ?? "";
						await this.plugin.saveSettings();
						this.updateTabBadges();
						void this.scanModels();
					}),
				);
		}

		new Setting(containerEl)
			.setName("自定义 Endpoint API Key")
			.setDesc("保存在 Obsidian Secret Storage（如 localcliproxyapi）。绝不通过明文 http:// 发往非本机地址。")
			.addComponent((el) =>
				new SecretComponent(this.app, el).setValue(s.customApiKeySecret).onChange(async (val) => {
					s.customApiKeySecret = val ?? "";
					await this.plugin.saveSettings();
					this.updateTabBadges();
					void this.scanModels();
				}),
			);

		const modelSetting = new Setting(containerEl)
			.setName("翻译模型")
			.setDesc(`推荐使用快速模型（如 ${DEFAULT_OPENAI_MODEL}）保证划词秒出译文。`)
			.addText((t) => {
				this.modelText = t;
				t.setPlaceholder(isOpenAI ? DEFAULT_OPENAI_MODEL : DEFAULT_CLAUDE_MODEL)
					.setValue(s.model)
					.onChange(async (val) => {
						s.model = val.trim();
						await this.plugin.saveSettings();
						this.renderModels();
						this.updateTabBadges();
					});
			})
			.addDropdown((d) => {
				this.modelDropdown = d;
				d.onChange(async (val) => {
					if (!val) return;
					s.model = val;
					this.modelText?.setValue(val);
					await this.plugin.saveSettings();
					this.renderModels();
					this.updateTabBadges();
				});
			})
			.addExtraButton((btn) =>
				btn
					.setIcon("refresh-cw")
					.setTooltip("重新扫描模型列表")
					.onClick(() => {
						void this.scanModels(true);
					}),
			);
		this.modelStatusEl = modelSetting.descEl.createDiv({ cls: "sa-model-status" });
		void this.scanModels();

		if (isOpenAI) {
			new Setting(containerEl)
				.setName("Reasoning effort")
				.setDesc("关闭思考模式可大幅降低划词翻译首字延迟；若服务端不支持会自动回退省略。")
				.addDropdown((d) =>
					d
						.addOption("none", "Off (最快)")
						.addOption("low", "Low")
						.addOption("medium", "Medium")
						.addOption("high", "High")
						.addOption("default", "Server default")
						.setValue(s.reasoningEffort ?? "none")
						.onChange(async (val) => {
							s.reasoningEffort = val as ReasoningEffort;
							await this.plugin.saveSettings();
						}),
				);
		}

		const targetLangFields: ReadonlyArray<{
			key: "primaryTargetLanguage" | "secondaryTargetLanguage";
			name: string;
			desc: string;
		}> = [
			{
				key: "primaryTargetLanguage",
				name: "主目标语言（外文 → 此语言）",
				desc: "划选外文文本时自动翻译为此语言。",
			},
			{
				key: "secondaryTargetLanguage",
				name: "互译副目标语言（中文输入框 → 此语言）",
				desc: "当选中文本已属于主目标语言（例如输入框里的中文问题）时，自动反向翻译为此语言以便一键替换。",
			},
		];
		for (const field of targetLangFields) {
			new Setting(containerEl)
				.setName(field.name)
				.setDesc(field.desc)
				.addDropdown((d) => {
					for (const lang of LANGUAGES) d.addOption(lang.code, lang.label);
					d.setValue(s[field.key]).onChange(async (val) => {
						s[field.key] = val;
						await this.saveAndSyncHelper();
					});
				});
		}
	}

	private renderPromptsTab(containerEl: HTMLElement): void {
		const s = this.plugin.settings;

		new Setting(containerEl).setName("翻译提示词与 Skill").setHeading();

		new Setting(containerEl)
			.setName("单词 / 术语豆包词典卡片样式")
			.setDesc(
				"划选或双击单个英文单词/技术短语时，自动按“释义 + 词性 + 音标 + 常见搭配 + 例句”的词典卡片结构输出（句子与段落仍保持流畅直译并支持替换原文）。",
			)
			.addToggle((t) =>
				t.setValue(s.wordDictionaryCardEnabled).onChange(async (val) => {
					s.wordDictionaryCardEnabled = val;
					await this.plugin.saveSettings();
				}),
			);

		let promptArea: HTMLTextAreaElement | undefined;
		const applyPrompt = (next: string, syncTextarea = true) => {
			s.translationCustomPrompt = next;
			if (syncTextarea && promptArea) promptArea.value = next;
			this.updateCustomPromptCounter();
			this.plugin.scheduleSaveSettings();
		};

		const promptSetting = new Setting(containerEl).setName("自定义翻译提示词（Prompt）");
		promptSetting.descEl.createDiv({
			text: "附加到翻译系统指令中，用于约束术语表、译文风格、领域语境或格式偏好（选区内容仍严格隔离防提示词注入）。",
		});
		this.customPromptCountEl = promptSetting.descEl.createDiv({ cls: "sa-model-status" });
		promptSetting.addButton((btn) =>
			btn.setButtonText("恢复默认").onClick(() => {
				applyPrompt(DEFAULT_TRANSLATION_CUSTOM_PROMPT);
			}),
		);
		promptSetting.addButton((btn) =>
			btn.setButtonText("清空").onClick(() => {
				applyPrompt("");
			}),
		);

		const presetBar = containerEl.createDiv({
			cls: "sa-prompt-preset-bar",
			attr: { role: "group", "aria-label": "常用翻译提示词预设" },
		});
		for (const preset of CUSTOM_PROMPT_PRESETS) {
			const chip = presetBar.createEl("button", {
				cls: "sa-skin-season-btn",
				text: `套用：${preset.label}`,
				attr: { type: "button", title: `点击套用预设（替换当前输入框内容）：${preset.prompt}` },
			});
			chip.addEventListener("click", () => {
				applyPrompt(normalizeCustomPrompt(preset.prompt));
			});
		}

		const promptWrap = containerEl.createDiv({ cls: "sa-prompt-wrap" });
		const promptAreaEl = promptWrap.createEl("textarea", {
			cls: "sa-prompt-area",
			attr: {
				rows: "4",
				maxlength: String(MAX_CUSTOM_PROMPT_CHARS),
				placeholder: "例如：技术术语保留英文原文；输出自然流畅的技术中文，不要翻译腔；保留 Markdown 链接与 LaTeX 公式。",
				"aria-label": "自定义翻译提示词",
			},
		});
		promptAreaEl.value = s.translationCustomPrompt;
		promptArea = promptAreaEl;
		this.updateCustomPromptCounter();
		promptAreaEl.addEventListener("input", () => {
			applyPrompt(normalizeCustomPrompt(promptAreaEl.value), false);
		});

		const inlineSkillSetting = new Setting(containerEl)
			.setName("插件内置自定义翻译 Skill")
			.addButton((btn) =>
				btn
					.setButtonText("+ 新建自定义 Skill")
					.setCta()
					.onClick(() => {
						this.addingCustomSkill = true;
						this.editingCustomSkillId = null;
						this.renderCustomSkillsSection();
					}),
			);
		this.customSkillsSummaryEl = inlineSkillSetting.descEl.createDiv();
		this.customSkillsListEl = containerEl.createDiv({ cls: "sa-skill-section-wrap" });
		this.renderCustomSkillsSection();

		const extraSkillSetting = new Setting(containerEl).setName("挂载本地 / Vault Skill 文件（SKILL.md 或 Markdown 笔记）");
		extraSkillSetting.descEl.createDiv({
			text: "支持直接勾选自动扫描到的本地/Vault SKILL.md，或输入任意 Vault 相对路径（如 prompts/翻译规范.md）/ 绝对路径挂载。",
		});
		let extraPathInput: TextComponent | null = null;
		extraSkillSetting
			.addText((t) => {
				extraPathInput = t;
				t.inputEl.setAttr("aria-label", "自定义 Skill 文件路径");
				t.setPlaceholder("prompts/翻译规范.md 或 D:\\skills\\my-skill\\SKILL.md");
			})
			.addButton((btn) =>
				btn.setButtonText("添加并启用").onClick(async () => {
					const raw = extraPathInput?.getValue().trim() ?? "";
					const vaultBase = this.plugin.getVaultBasePath();
					const check = validateSkillFile(raw, vaultBase);
					if (!check.ok) {
						new Notice(check.error, 4500);
						return;
					}
					s.enabledSkillPaths = normalizeSkillPathList(s.enabledSkillPaths, { vaultBasePath: vaultBase });
					s.extraSkillPaths = normalizeSkillPathList(s.extraSkillPaths, { vaultBasePath: vaultBase });
					const targetKey = skillPathKey(check.resolvedPath, vaultBase);
					const alreadyEnabled = s.enabledSkillPaths.some((p) => skillPathKey(p, vaultBase) === targetKey);
					if (!alreadyEnabled && s.enabledSkillPaths.length >= MAX_ENABLED_FILE_SKILLS) {
						new Notice(`最多同时启用 ${MAX_ENABLED_FILE_SKILLS} 个文件 Skill，请先取消其他 Skill。`, 4000);
						return;
					}
					if (!s.extraSkillPaths.some((p) => skillPathKey(p, vaultBase) === targetKey)) {
						s.extraSkillPaths = normalizeSkillPathList([...s.extraSkillPaths, raw], { vaultBasePath: vaultBase });
					}
					if (!alreadyEnabled) {
						s.enabledSkillPaths = normalizeSkillPathList([...s.enabledSkillPaths, check.resolvedPath], {
							vaultBasePath: vaultBase,
						});
					}
					extraPathInput?.setValue("");
					this.discoveredSkills = this.plugin.discoverAvailableSkills();
					this.discoveredSkillsLoaded = true;
					this.renderDiscoveredSkillsSection();
					await this.plugin.saveSettings();
					new Notice(`已挂载并启用 Skill：${check.parsed.name}`);
				}),
			);

		if (!this.discoveredSkillsLoaded) {
			this.discoveredSkills = this.plugin.discoverAvailableSkills();
			this.discoveredSkillsLoaded = true;
		}
		const skillFilterBar = containerEl.createDiv({ cls: "sa-skill-filter-bar" });
		const searchInput = skillFilterBar.createEl("input", {
			cls: "sa-skill-search-input",
			attr: {
				type: "search",
				placeholder: "搜索已发现的 Skill（名称 / 描述 / 路径）…",
				"aria-label": "搜索已发现的 Skill",
			},
		});
		searchInput.value = this.skillSearchQuery;
		searchInput.addEventListener("input", () => {
			this.skillSearchQuery = searchInput.value.trim().toLowerCase();
			this.renderDiscoveredSkillsSection();
		});

		const onlyEnabledBtn = skillFilterBar.createEl("button", {
			cls: "sa-skin-season-btn",
			text: "仅看已启用",
			attr: { type: "button", "aria-pressed": this.showOnlyEnabledSkills ? "true" : "false" },
		});
		onlyEnabledBtn.toggleClass("is-active", this.showOnlyEnabledSkills);
		onlyEnabledBtn.addEventListener("click", () => {
			this.showOnlyEnabledSkills = !this.showOnlyEnabledSkills;
			onlyEnabledBtn.toggleClass("is-active", this.showOnlyEnabledSkills);
			onlyEnabledBtn.setAttr("aria-pressed", this.showOnlyEnabledSkills ? "true" : "false");
			this.renderDiscoveredSkillsSection();
		});

		const refreshBtn = skillFilterBar.createEl("button", {
			cls: "sa-skin-season-btn",
			text: "刷新扫描",
			attr: { type: "button" },
		});
		refreshBtn.addEventListener("click", () => {
			this.discoveredSkills = this.plugin.discoverAvailableSkills();
			this.discoveredSkillsLoaded = true;
			this.renderDiscoveredSkillsSection();
			new Notice(`已扫描到 ${this.discoveredSkills.length} 个本地 / Vault Skill`);
		});

		this.discoveredSkillsSummaryEl = containerEl.createDiv({ cls: "sa-model-status" });
		this.discoveredSkillsMissingEl = containerEl.createDiv();
		this.discoveredSkillsListEl = containerEl.createDiv({ cls: "sa-skill-list" });
		this.renderDiscoveredSkillsSection();
	}

	private renderTtsTab(containerEl: HTMLElement): void {
		const s = this.plugin.settings;

		new Setting(containerEl).setName("本地离线朗读 (TTS)").setHeading();

		const voices = this.plugin.getHelperStatus().voices;
		new Setting(containerEl)
			.setName("朗读引擎（100% 本地纯 CPU 离线）")
			.setDesc(`可选 ${OS_LABEL} 系统离线语音（免下载）或 Sherpa-ONNX 离线神经模型（点击下方模型列表即可下载，无需手动部署服务）。`)
			.addDropdown((d) => {
				this.ttsEngineDropdown = d;
				d.addOption("system", `${OS_LABEL} 系统离线语音（免下载兜底）`);
				d.addOption("sherpa", "Sherpa-ONNX 本地纯 CPU 神经模型");
				d.setValue(s.ttsEngine).onChange(async (val) => {
					s.ttsEngine = normalizeTtsEngine(val);
					await this.saveAndSyncHelper();
					this.refreshTtsUiAfterMutation();
				});
			})
			.addButton((btn) =>
				btn.setButtonText("试听").onClick(() => {
					this.plugin.testSpeak();
				}),
			)
			.addButton((btn) =>
				btn.setButtonText("停止").onClick(() => {
					this.plugin.stopSpeak();
				}),
			);

		this.ttsStatusBannerEl = containerEl.createDiv({ cls: "sa-tts-status-banner" });
		this.renderOfflineTtsStatus();

		this.ttsCatalogEl = containerEl.createDiv({ cls: "sa-tts-catalog" });
		this.renderOfflineTtsCatalog();
		this.ttsActiveDownloadKeys = this.computeTtsDownloadSig();

		this.ttsSpeakerWrapEl = containerEl.createDiv({ cls: "sa-tts-speaker-wrap" });
		this.renderOfflineTtsSpeakerControl();

		new Setting(containerEl)
			.setName("神经模型 CPU 线程数")
			.setDesc("纯 CPU 推理并发线程。默认「自动」按本机核心数使用 2–4 线程，兼顾首句速度与低占用。")
			.addDropdown((d) => {
				d.addOption("0", "自动（推荐，2–4 线程）");
				for (const n of [1, 2, 4, 6, 8]) {
					d.addOption(String(n), `${n} 线程`);
				}
				d.setValue(String(s.ttsSherpaThreads)).onChange(async (val) => {
					s.ttsSherpaThreads = normalizeSherpaThreads(Number(val));
					await this.saveAndSyncHelper();
				});
			});

		const customTtsImportSetting = new Setting(containerEl)
			.setName("自定义本地离线模型目录（免重复下载）")
			.setDesc("已有本地 Sherpa-ONNX 兼容模型（Kokoro / VITS / Piper / MeloTTS / Matcha / Kitten）可直接指定目录导入。");
		customTtsImportSetting.settingEl.addClass("sa-tts-import-header");

		const importRow = containerEl.createDiv({ cls: "sa-tts-import-row" });
		const importNameInput = importRow.createEl("input", {
			cls: "sa-skill-input sa-tts-import-name",
			attr: { type: "text", placeholder: "显示名称（留空取文件夹名）", "aria-label": "自定义模型显示名称" },
		});
		const importDirInput = importRow.createEl("input", {
			cls: "sa-skill-input sa-tts-import-dir",
			attr: { type: "text", placeholder: "本地模型文件夹路径，例如 D:\\ai-models\\kokoro-int8-multi-lang-v1_1", "aria-label": "自定义模型文件夹路径" },
		});
		const importLangSelect = importRow.createEl("select", {
			cls: "dropdown sa-tts-import-lang",
			attr: { "aria-label": "自定义模型语种" },
		});
		for (const [code, label] of [
			["zh-en", "中英双语"],
			["zh", "中文"],
			["en", "英语"],
			["other", "其他"],
		] as const) {
			const opt = importLangSelect.createEl("option", { text: label });
			opt.value = code;
		}
		this.createMiniButton(importRow, "浏览…", async () => {
			const picked = await this.plugin.pickFolder(importDirInput.value.trim() || this.plugin.getTtsStorageDir());
			if (picked) {
				importDirInput.value = picked;
				if (!importNameInput.value.trim()) {
					importNameInput.value = picked.split(/[\\/]/).pop() ?? "";
				}
			}
		});
		this.createMiniButton(
			importRow,
			"验证并导入",
			async () => {
				const res = await this.plugin.importCustomTtsModel(
					importNameInput.value,
					importDirInput.value,
					importLangSelect.value as CustomTtsModelEntry["language"],
				);
				if (!res.ok) {
					new Notice(`导入失败：${res.error}`);
					return;
				}
				importNameInput.value = "";
				importDirInput.value = "";
				new Notice(`已导入本地模型：${res.entry.name}`);
				this.renderCustomTtsModels();
			},
			"cta",
		);

		this.ttsCustomModelsEl = containerEl.createDiv({ cls: "sa-tts-custom-list" });
		this.renderCustomTtsModels();

		new Setting(containerEl)
			.setName("系统离线语音（未启用神经模型或失败时自动兜底）")
			.setDesc("选择「自动按语言切换」时，中文走中文人声，英文走英文人声。")
			.addDropdown((d) => {
				d.addOption("auto", "自动按语言切换（推荐）");
				for (const v of voices) {
					d.addOption(v.name, `${v.name} (${v.culture})`);
				}
				d.setValue(s.ttsVoice).onChange(async (val) => {
					s.ttsVoice = val;
					await this.saveAndSyncHelper();
				});
			});

		const ttsRateSetting = new Setting(containerEl)
			.setName("朗读语速")
			.setDesc(this.formatTtsRateDesc(s.ttsRate))
			.addSlider((sl) =>
				sl
					.setLimits(-5, 5, 1)
					.setValue(s.ttsRate)
					.setDynamicTooltip()
					.onChange(async (val) => {
						s.ttsRate = val;
						ttsRateSetting.setDesc(this.formatTtsRateDesc(val));
						await this.saveAndSyncHelper();
					}),
			);

		new Setting(containerEl)
			.setName("朗读音量")
			.setDesc("10% – 100%（对系统语音与 Sherpa-ONNX 神经模型同时生效）")
			.addSlider((sl) =>
				sl
					.setLimits(10, 100, 5)
					.setValue(s.ttsVolume)
					.setDynamicTooltip()
					.onChange(async (val) => {
						s.ttsVolume = val;
						await this.saveAndSyncHelper();
					}),
			);

		let mirrorInput: TextComponent | undefined;
		let mirrorStatusEl: HTMLElement | undefined;
		const mirrorSetting = new Setting(containerEl)
			.setName("模型下载加速镜像（可选）")
			.setDesc("留空默认直连 GitHub Releases（自动遵循系统代理）。如 GitHub 较慢，可填 HTTPS 镜像前缀（如 https://gh-proxy.org/）。")
			.addText((t) => {
				mirrorInput = t;
				t.setPlaceholder("留空使用 GitHub 官方源")
					.setValue(s.ttsDownloadMirror)
					.onChange((val) => {
						const trimmed = val.trim();
						if (!trimmed) {
							s.ttsDownloadMirror = "";
							mirrorStatusEl?.setText("");
							this.plugin.scheduleSaveSettings();
							return;
						}
						const normalized = normalizeDownloadMirror(trimmed);
						if (!normalized) {
							s.ttsDownloadMirror = "";
							mirrorStatusEl?.setText("无效镜像地址：仅支持 https:// 或本机 loopback http:// 地址，当前将回退官方源。");
						} else {
							s.ttsDownloadMirror = normalized;
							mirrorStatusEl?.setText("");
						}
						this.plugin.scheduleSaveSettings();
					});
			})
			.addButton((btn) =>
				btn.setButtonText("清空").onClick(async () => {
					s.ttsDownloadMirror = "";
					mirrorInput?.setValue("");
					mirrorStatusEl?.setText("");
					await this.plugin.saveSettings();
				}),
			);
		mirrorStatusEl = mirrorSetting.descEl.createDiv({ cls: "sa-tts-error-line" });

		const formatTtsStorageDesc = (): string =>
			`默认存放在系统本地缓存目录（不在 Vault 内，避免撑爆笔记同步）：${this.plugin.getTtsStorageDir()}`;
		const applyStorageDir = async (dir: string, syncInput: boolean) => {
			s.ttsModelStorageDir = dir;
			if (syncInput) this.ttsStorageText?.setValue(dir);
			this.ttsStorageSetting?.setDesc(formatTtsStorageDesc());
			await this.saveAndSyncHelper();
			this.refreshTtsUiAfterMutation();
		};
		const ttsStorageSetting = new Setting(containerEl)
			.setName("离线模型缓存目录")
			.setDesc(formatTtsStorageDesc());
		this.ttsStorageSetting = ttsStorageSetting;
		ttsStorageSetting
			.addText((t) => {
				this.ttsStorageText = t;
				t.setPlaceholder("留空使用系统本地缓存目录")
					.setValue(s.ttsModelStorageDir)
					.onChange((val) => applyStorageDir(val.trim(), false));
			})
			.addButton((btn) =>
				btn.setButtonText("浏览…").onClick(async () => {
					const picked = await this.plugin.pickFolder(this.plugin.getTtsStorageDir());
					if (!picked) return;
					await applyStorageDir(picked, true);
				}),
			)
			.addButton((btn) =>
				btn.setButtonText("恢复默认").onClick(() => applyStorageDir("", true)),
			);
	}

	private renderDiagnosticsTab(containerEl: HTMLElement): void {
		const s = this.plugin.settings;

		new Setting(containerEl).setName("安全边界与黑名单").setHeading();

		let ta!: HTMLTextAreaElement;
		const blSetting = new Setting(containerEl)
			.setName(
				IS_MAC
					? "禁用应用进程黑名单（每行一个进程名，不含 .app / .exe）"
					: "禁用应用进程黑名单（每行一个进程名，不含 .exe）",
			)
			.setDesc("黑名单应用与密码框会严格拒绝弹栏与取词。终端软件默认禁止注入 Ctrl+C/Ctrl+V。")
			.addButton((btn) =>
				btn.setButtonText("恢复默认").onClick(async () => {
					s.blacklist = [...DEFAULT_BLACKLIST];
					ta.value = s.blacklist.join("\n");
					await this.saveAndSyncHelper();
				}),
			);
		ta = blSetting.controlEl.createEl("textarea", { cls: "sa-blacklist-area" });
		ta.value = s.blacklist.join("\n");
		ta.addEventListener("change", async () => {
			s.blacklist = normalizeProcessList(ta.value.split(/[\r\n,]+/));
			ta.value = s.blacklist.join("\n");
			await this.saveAndSyncHelper();
		});

		new Setting(containerEl).setName("诊断面板（Hermes P0 标准：仅记录元数据，绝不记录选文）").setHeading();
		this.diagContainer = containerEl.createDiv({ cls: "sa-diag-panel" });
		this.renderDiagnostics();
	}

	private formatTtsRateDesc(rate: number): string {
		const speed = mapTtsRateToSherpaSpeed(rate).toFixed(1);
		return `当前：${rate}（系统语音 -5..+5；神经模型对应 ${speed}x 语速）`;
	}

	private formatDownloadStatusText(p: {
		stage: "downloading" | "extracting" | "verifying";
		downloadedBytes: number;
		totalBytes: number;
		percent: number | null;
	}): string {
		if (p.stage === "extracting") return "正在解压模型包…";
		if (p.stage === "verifying") return "正在校验文件完整性…";
		if (p.percent === null && p.downloadedBytes === 0) return "正在准备运行时环境…";
		const dlMb = (p.downloadedBytes / 1048576).toFixed(1);
		if (p.totalBytes > 0) {
			const totMb = (p.totalBytes / 1048576).toFixed(1);
			return `下载中 ${dlMb} / ${totMb} MB${p.percent !== null ? ` (${p.percent}%)` : ""}`;
		}
		return `下载中 ${dlMb} MB…`;
	}

	private applyProgressDom(
		dom: { barEl: HTMLElement; trackEl: HTMLElement; textEl: HTMLElement },
		text: string,
		percent: number | null,
	): void {
		dom.textEl.setText(text);
		dom.barEl.style.width = percent !== null ? `${percent}%` : "100%";
		dom.barEl.toggleClass("is-indeterminate", percent === null);
		if (percent !== null) {
			dom.trackEl.setAttr("aria-valuenow", String(percent));
		} else {
			dom.trackEl.removeAttribute("aria-valuenow");
		}
	}

	private mountTtsProgressBar(
		parent: HTMLElement,
		key: string,
		ariaLabel: string,
		text: string,
		percent: number | null,
	): void {
		const pWrap = parent.createDiv({ cls: "sa-tts-progress-wrap" });
		const pText = pWrap.createDiv({ cls: "sa-tts-progress-text" });
		const track = pWrap.createDiv({
			cls: "sa-tts-progress-track",
			attr: { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": ariaLabel },
		});
		const bar = track.createDiv({ cls: "sa-tts-progress-bar" });
		const dom = { barEl: bar, trackEl: track, textEl: pText };
		this.applyProgressDom(dom, text, percent);
		this.ttsProgressDom.set(key, dom);
	}

	private async activateTtsModelWithRuntime(modelId: string): Promise<void> {
		if (!this.plugin.getSherpaRuntimeInspection().installed) {
			await this.plugin.ensureSherpaRuntime();
		}
		await this.plugin.activateSherpaModel(modelId);
	}

	private async runTtsAction(
		action: () => Promise<unknown>,
		opts: {
			successNotice: string;
			errorPrefix: string;
			cancelNotice?: string;
			syncEngineDropdown?: boolean;
		},
	): Promise<void> {
		this.ttsLastError = "";
		try {
			await action();
			if (opts.syncEngineDropdown) {
				this.ttsEngineDropdown?.setValue(this.plugin.settings.ttsEngine);
			}
			new Notice(opts.successNotice);
		} catch (err) {
			const msg = errorMessage(err);
			if (opts.cancelNotice && msg.includes("取消")) {
				new Notice(opts.cancelNotice);
			} else {
				if (this.isVisible) this.ttsLastError = msg;
				new Notice(`${opts.errorPrefix}：${msg}`);
			}
		} finally {
			this.refreshTtsUiAfterMutation();
		}
	}

	private computeTtsDownloadSig(): string {
		// Use static OFFLINE_TTS_CATALOG IDs — zero synchronous filesystem scans on the UI thread.
		const activeKeys: string[] = [];
		const rtProg = this.plugin.ttsDownloader.getProgress("runtime");
		if (rtProg) activeKeys.push(`runtime:${rtProg.stage}`);
		for (const m of OFFLINE_TTS_CATALOG) {
			const prog = this.plugin.ttsDownloader.getProgress(m.id);
			if (prog) activeKeys.push(`${m.id}:${prog.stage}`);
		}
		return activeKeys.join("|");
	}

	private refreshTtsUiAfterMutation(): void {
		this.updateHeaderStatus();
		this.updateTabBadges();
		if (this.activeTab === "general") {
			this.renderGeneralOverview();
		}
		if (this.activeTab === "tts") {
			this.renderOfflineTtsStatus();
			this.renderOfflineTtsCatalog();
			this.renderOfflineTtsSpeakerControl();
			this.renderCustomTtsModels();
			this.ttsActiveDownloadKeys = this.computeTtsDownloadSig();
		}
	}

	private handleTtsDownloadTick(): void {
		const sig = this.computeTtsDownloadSig();
		const sigChanged = sig !== this.ttsActiveDownloadKeys;
		if (sigChanged) {
			this.ttsActiveDownloadKeys = sig;
			this.updateHeaderStatus();
			this.updateTabBadges();
			if (this.activeTab === "general") {
				this.renderGeneralOverview();
			}
		}
		if (this.activeTab !== "tts") {
			return;
		}
		if (sigChanged) {
			this.renderOfflineTtsStatus();
			this.renderOfflineTtsCatalog();
			this.renderOfflineTtsSpeakerControl();
			return;
		}
		// In-place progress update without tearing down buttons (preserves click & focus)
		for (const m of OFFLINE_TTS_CATALOG) {
			const prog = this.plugin.ttsDownloader.getProgress(m.id);
			const dom = this.ttsProgressDom.get(m.id);
			if (prog && dom) {
				this.applyProgressDom(dom, this.formatDownloadStatusText(prog), prog.percent);
			}
		}
		const rtProg = this.plugin.ttsDownloader.getProgress("runtime");
		if (rtProg) {
			const dom = this.ttsProgressDom.get("runtime");
			if (dom) {
				this.applyProgressDom(dom, `${rtProg.label} · ${this.formatDownloadStatusText(rtProg)}`, rtProg.percent);
			}
		}
	}

	private computeOfflineTtsStatusSubText(): string {
		const s = this.plugin.settings;
		const resolved = this.plugin.getActiveSherpaResolution();
		const helperSherpa = this.plugin.getHelperStatus().sherpaStatus;
		if (s.ttsEngine === "sherpa") {
			if (resolved.payload) {
				const memText = helperSherpa.loaded
					? `已常驻内存 (${helperSherpa.sampleRate || 24000} Hz · ${helperSherpa.numSpeakers || 1} 说话人，空闲 5 分钟自动释放)`
					: "待命（首次点击朗读时自动加载，空闲 5 分钟自动释放）";
				return `当前生效：${resolved.payload.modelName} · ${memText}`;
			}
			return `当前未满足运行条件（${resolved.reason}），朗读将自动回退到 ${OS_LABEL} 系统语音。`;
		}
		return `当前使用 ${OS_LABEL} 系统离线语音；在下方任意模型点「下载并启用」即可一键切到离线神经人声。`;
	}

	private updateOfflineTtsStatusSubText(): void {
		if (!this.ttsStatusSubEl) return;
		this.ttsStatusSubEl.setText(this.computeOfflineTtsStatusSubText());
	}

	private renderOfflineTtsStatus(): void {
		const root = this.ttsStatusBannerEl;
		if (!root) return;
		root.empty();
		this.ttsProgressDom.delete("runtime");

		const rt = this.plugin.getSherpaRuntimeInspection();
		const rtAsset = getRuntimeAssetForPlatform();
		const helperSherpa = this.plugin.getHelperStatus().sherpaStatus;
		const rtProg = this.plugin.ttsDownloader.getProgress("runtime");

		const topRow = root.createDiv({ cls: "sa-tts-status-row" });
		const info = topRow.createDiv({ cls: "sa-tts-status-info" });
		const rtBadge = rt.installed
			? `Sherpa-ONNX ${SHERPA_RUNTIME_VERSION} 运行时：已就绪`
			: `Sherpa-ONNX ${SHERPA_RUNTIME_VERSION} 运行时：未安装（约 ${rtAsset?.sizeMb ?? 8} MB，首次下载模型自动安装）`;
		info.createDiv({ cls: "sa-tts-status-title", text: rtBadge });
		this.ttsStatusSubEl = info.createDiv({ cls: "sa-tts-status-sub", text: this.computeOfflineTtsStatusSubText() });

		const ops = topRow.createDiv({ cls: "sa-skill-row-ops" });
		if (!rt.installed && !rtProg) {
			this.createMiniButton(ops, "仅下载运行时", () =>
				this.runTtsAction(() => this.plugin.ensureSherpaRuntime(), {
					successNotice: `Sherpa-ONNX ${SHERPA_RUNTIME_VERSION} 运行时已就绪`,
					errorPrefix: "运行时下载失败",
				}),
			);
		}
		if (rtProg) {
			this.createMiniButton(ops, "取消", () => this.plugin.ttsDownloader.cancel("runtime"), "warn");
		}
		if (helperSherpa.loaded) {
			this.createMiniButton(ops, "释放内存", () => {
				this.plugin.unloadSherpaModel();
				new Notice("已释放 Sherpa-ONNX 模型内存");
			});
		}

		if (rtProg) {
			this.mountTtsProgressBar(
				root,
				"runtime",
				rtProg.label,
				`${rtProg.label} · ${this.formatDownloadStatusText(rtProg)}`,
				rtProg.percent,
			);
		}

		const errText = this.ttsLastError || helperSherpa.error;
		if (errText) {
			root.createDiv({ cls: "sa-tts-error-line", text: `提示：${errText}` });
		}
	}

	private renderOfflineTtsCatalog(): void {
		const root = this.ttsCatalogEl;
		if (!root) return;
		root.empty();
		for (const key of Array.from(this.ttsProgressDom.keys())) {
			if (key !== "runtime") this.ttsProgressDom.delete(key);
		}

		const statuses = listCatalogModelStatuses(this.plugin.settings);
		for (const item of statuses) {
			const m = item.model;
			const prog = this.plugin.ttsDownloader.getProgress(m.id);
			const card = root.createDiv({ cls: "sa-tts-model-card" });
			if (item.isActive) card.addClass("is-active");

			const head = card.createDiv({ cls: "sa-tts-model-head" });
			const titleGroup = head.createDiv({ cls: "sa-tts-model-title-group" });
			titleGroup.createSpan({ cls: "sa-tts-model-name", text: m.name });
			titleGroup.createSpan({ cls: "sa-tts-badge", text: m.languageLabel });
			titleGroup.createSpan({ cls: "sa-tts-badge", text: `${m.sizeMb.toFixed(1)} MB` });
			titleGroup.createSpan({
				cls: m.recommended ? "sa-tts-badge is-accent" : "sa-tts-badge",
				text: m.cpuTag,
			});
			if (item.isActive) {
				titleGroup.createSpan({ cls: "sa-tts-badge is-active", text: "使用中" });
			} else if (item.installed) {
				titleGroup.createSpan({ cls: "sa-tts-badge is-installed", text: "已下载" });
			}

			const ops = head.createDiv({ cls: "sa-skill-row-ops" });
			if (prog) {
				this.createMiniButton(ops, "取消", () => this.plugin.ttsDownloader.cancel(m.id), "warn");
			} else if (item.installed) {
				if (!item.isActive) {
					this.createMiniButton(
						ops,
						"启用",
						() =>
							this.runTtsAction(() => this.activateTtsModelWithRuntime(m.id), {
								successNotice: `已启用离线语音模型：${m.name}`,
								errorPrefix: "启用失败",
								syncEngineDropdown: true,
							}),
						"cta",
					);
				} else {
					this.createMiniButton(ops, "试听", () => this.plugin.testSpeak());
				}
				this.createMiniButton(
					ops,
					"删除",
					() =>
						this.runTtsAction(() => this.plugin.deleteCatalogTtsModel(m.id), {
							successNotice: `已删除模型文件：${m.name}`,
							errorPrefix: "删除模型失败",
							syncEngineDropdown: true,
						}),
					"warn",
				);
			} else {
				this.createMiniButton(
					ops,
					"下载并启用",
					() =>
						this.runTtsAction(() => this.plugin.downloadAndActivateCatalogModel(m.id), {
							successNotice: `下载完成并已启用：${m.name}`,
							errorPrefix: "下载失败",
							cancelNotice: `已取消下载：${m.name}`,
							syncEngineDropdown: true,
						}),
					"cta",
				);
			}

			card.createDiv({ cls: "sa-tts-model-desc", text: m.shortDesc });

			if (prog) {
				this.mountTtsProgressBar(card, m.id, m.name, this.formatDownloadStatusText(prog), prog.percent);
			}
		}
	}

	private renderOfflineTtsSpeakerControl(): void {
		const root = this.ttsSpeakerWrapEl;
		if (!root) return;
		root.empty();

		const s = this.plugin.settings;
		if (s.ttsEngine !== "sherpa" || !s.ttsSherpaModelId) return;

		const catalog = getCatalogModelById(s.ttsSherpaModelId);

		if (catalog && catalog.speakerPresets.length > 1) {
			const presetIds = new Set(catalog.speakerPresets.map((p) => p.sid));
			const isCustomSid = !presetIds.has(s.ttsSherpaSpeakerId);
			let customSidInput: TextComponent | undefined;

			new Setting(root)
				.setName("神经模型说话人音色 (Speaker)")
				.setDesc(`当前模型共有 ${catalog.numSpeakers} 个内置说话人（ID 0–${catalog.numSpeakers - 1}），可选精选音色或输入任意编号。`)
				.addDropdown((d) => {
					for (const p of catalog.speakerPresets) {
						d.addOption(String(p.sid), p.label);
					}
					d.addOption("custom", "自定义 Speaker ID…");
					d.setValue(isCustomSid ? "custom" : String(s.ttsSherpaSpeakerId)).onChange(async (val) => {
						if (val === "custom") {
							const cur = s.ttsSherpaSpeakerId >= 0 ? s.ttsSherpaSpeakerId : 0;
							s.ttsSherpaSpeakerId = cur;
							customSidInput?.setValue(String(cur));
						} else {
							s.ttsSherpaSpeakerId = normalizeSherpaSpeakerId(Number(val));
							customSidInput?.setValue(s.ttsSherpaSpeakerId >= 0 ? String(s.ttsSherpaSpeakerId) : "");
						}
						await this.saveAndSyncHelper();
					});
				})
				.addText((t) => {
					customSidInput = t;
					t.setPlaceholder(`0–${catalog.numSpeakers - 1}`)
						.setValue(s.ttsSherpaSpeakerId >= 0 ? String(s.ttsSherpaSpeakerId) : "")
						.onChange((val) => {
							const trimmed = val.trim();
							if (!trimmed) {
								s.ttsSherpaSpeakerId = -1;
							} else {
								const n = Math.max(0, Math.min(catalog.numSpeakers - 1, Math.trunc(Number(trimmed) || 0)));
								s.ttsSherpaSpeakerId = n;
							}
							this.plugin.scheduleSaveSettings();
							this.plugin.syncHelperState();
						});
					t.inputEl.style.width = "74px";
					t.inputEl.setAttr("aria-label", `自定义 Speaker ID（0 到 ${catalog.numSpeakers - 1}）`);
				});
		} else if (!catalog) {
			const helperSherpa = this.plugin.getHelperStatus().sherpaStatus;
			const maxSpeakers =
				helperSherpa.modelId === s.ttsSherpaModelId && helperSherpa.numSpeakers > 0
					? helperSherpa.numSpeakers
					: 1;
			new Setting(root)
				.setName("自定义模型 Speaker ID")
				.setDesc(`单说话人模型填 0；多说话人模型可填 0–${Math.max(0, maxSpeakers - 1)}。`)
				.addText((t) => {
					t.setPlaceholder("0")
						.setValue(String(Math.max(0, s.ttsSherpaSpeakerId)))
						.onChange((val) => {
							s.ttsSherpaSpeakerId = Math.max(0, normalizeSherpaSpeakerId(Number(val.trim() || "0")));
							this.plugin.scheduleSaveSettings();
							this.plugin.syncHelperState();
						});
					t.inputEl.style.width = "74px";
					t.inputEl.setAttr("aria-label", "自定义模型 Speaker ID");
				});
		}
	}

	private renderCustomTtsModels(): void {
		const root = this.ttsCustomModelsEl;
		if (!root) return;
		root.empty();

		const s = this.plugin.settings;
		if (s.customTtsModels.length === 0) return;

		for (const entry of s.customTtsModels) {
			const check = inspectLocalTtsModelDir(entry.dirPath);
			const isActive = s.ttsEngine === "sherpa" && s.ttsSherpaModelId === entry.id;
			const row = root.createDiv({ cls: "sa-tts-model-card" });
			if (isActive) row.addClass("is-active");

			const head = row.createDiv({ cls: "sa-tts-model-head" });
			const tg = head.createDiv({ cls: "sa-tts-model-title-group" });
			tg.createSpan({ cls: "sa-tts-model-name", text: entry.name });
			tg.createSpan({
				cls: "sa-tts-badge",
				text: check.ok ? `本地 · ${check.family.toUpperCase()}` : "目录异常",
			});
			if (isActive) {
				tg.createSpan({ cls: "sa-tts-badge is-active", text: "使用中" });
			}

			const ops = head.createDiv({ cls: "sa-skill-row-ops" });
			if (check.ok && !isActive) {
				this.createMiniButton(
					ops,
					"启用",
					() =>
						this.runTtsAction(() => this.activateTtsModelWithRuntime(entry.id), {
							successNotice: `已启用自定义离线模型：${entry.name}`,
							errorPrefix: "启用失败",
							syncEngineDropdown: true,
						}),
					"cta",
				);
			}
			this.createMiniButton(
				ops,
				"移除",
				async () => {
					await this.plugin.removeCustomTtsModel(entry.id);
					this.ttsEngineDropdown?.setValue(this.plugin.settings.ttsEngine);
					new Notice(`已移除自定义模型条目（本地文件未删除）：${entry.name}`);
					this.refreshTtsUiAfterMutation();
				},
				"warn",
			);

			row.createDiv({
				cls: check.ok ? "sa-skill-path" : "sa-tts-error-line",
				text: check.ok ? entry.dirPath : `${entry.dirPath} — ${check.error}`,
			});
		}
	}

	private formatToolbarScaleDesc(pct: number): string {
		return `当前：${pct}%（范围 ${MIN_TOOLBAR_SCALE}%–${MAX_TOOLBAR_SCALE}%，等比缩放划词浮栏与结果卡片尺寸）`;
	}

	private formatFontScaleDesc(pct: number): string {
		return `当前：${pct}%（范围 ${MIN_FONT_SCALE}%–${MAX_FONT_SCALE}%，也可直接在翻译结果卡底部点击 A- / 100% / A+ 随时调整并自动保存）`;
	}

	private updateSkinSummary(): void {
		if (!this.skinSummaryEl) return;
		const text = this.formatSkinDesc();
		this.skinSummaryEl.setText(text);
		this.skinSummaryEl.setAttr("title", text);
	}

	private formatSkinDesc(): string {
		const s = this.plugin.settings;
		const active = resolveActiveSkinPreset(s.skinCategory, s.eastSkinId, s.westSkinId);
		if (!active) {
			return "当前：默认主题（自动跟随 Obsidian 浅色 / 深色）";
		}
		const groupLabel = active.category === "east" ? "东方节气" : "西方节日";
		return `当前：${groupLabel} · ${active.name}（${active.subtitle}）`;
	}

	private renderSkinGallery(): void {
		const root = this.skinGalleryEl;
		if (!root) return;
		root.empty();

		const s = this.plugin.settings;
		this.skinPreviewPills = [];
		if (s.skinCategory === "default") {
			root.createDiv({
				cls: "sa-skin-empty-hint",
				text: "当前使用默认皮肤（自动跟随 Obsidian 浅色/深色模式）。点击上方「东方 · 24节气」或「西方 · 主流节日」可展开对应的专属皮肤预设。",
			});
			return;
		}

		let gridHost!: HTMLElement;
		if (s.skinCategory === "east") {
			this.renderToggleButtonGroup<SolarSeason>({
				parent: root,
				groupCls: "sa-skin-season-bar",
				buttonCls: "sa-skin-season-btn",
				ariaLabel: "按四季筛选节气",
				items: [
					{ id: "all", label: "全部 24 节气" },
					{ id: "spring", label: "春 (6)" },
					{ id: "summer", label: "夏 (6)" },
					{ id: "autumn", label: "秋 (6)" },
					{ id: "winter", label: "冬 (6)" },
				],
				getActive: () => this.activeSolarSeason,
				onSelect: (id) => {
					this.activeSolarSeason = id;
					this.renderSkinGrid(gridHost);
				},
			});
		}

		gridHost = root.createDiv();
		this.renderSkinGrid(gridHost);
	}

	private renderSkinGrid(gridHost: HTMLElement): void {
		const s = this.plugin.settings;
		gridHost.empty();
		this.skinPreviewPills = [];
		const presets = getSkinsForCategory(s.skinCategory, s.skinCategory === "east" ? this.activeSolarSeason : "all");
		const selectedId = s.skinCategory === "east" ? s.eastSkinId : s.westSkinId;
		const grid = gridHost.createDiv({
			cls: "sa-skin-grid",
			attr: { role: "group", "aria-label": s.skinCategory === "east" ? "中国 24 节气皮肤列表" : "西方主流节日皮肤列表" },
		});
		const cardEntries: Array<{ id: string; name: string; btn: HTMLButtonElement; nameEl: HTMLElement }> = [];

		const syncCardSelection = (nextId: string) => {
			for (const entry of cardEntries) {
				const selected = entry.id === nextId;
				entry.btn.toggleClass("is-selected", selected);
				entry.btn.setAttr("aria-pressed", selected ? "true" : "false");
				entry.nameEl.setText(selected ? `${entry.name} ✓` : entry.name);
			}
		};

		const pillWeight = s.toolbarFontBold ? "700" : "400";
		const customColor = normalizeHexColor(s.toolbarTextColor);

		for (const preset of presets) {
			const isSelected = preset.id === selectedId;
			const card = grid.createEl("button", {
				cls: `sa-skin-card${isSelected ? " is-selected" : ""}`,
				attr: {
					type: "button",
					"aria-pressed": isSelected ? "true" : "false",
					"aria-label": `${preset.name} ${preset.subtitle}`,
				},
			});
			const c = preset.colors;

			const preview = card.createDiv({ cls: "sa-skin-preview" });
			preview.style.background = `linear-gradient(180deg, ${c.surfaceTop}, ${c.surfaceBottom})`;
			preview.style.borderColor = c.border;

			const stripe = preview.createDiv({ cls: "sa-skin-preview-stripe" });
			stripe.style.background = c.accentBg;

			const dots = preview.createDiv({ cls: "sa-skin-preview-pills" });
			const previewTextColor = customColor || c.textPrimary;
			const addPill = (text: string, bg: string, color: string, isAccent: boolean, skinText: string) => {
				const pill = dots.createSpan({ cls: "sa-skin-mini-pill", text });
				pill.style.background = bg;
				pill.style.color = color;
				pill.style.fontWeight = pillWeight;
				this.skinPreviewPills.push({ el: pill, isAccent, skinText });
			};
			addPill(preset.badge, c.accentBg, c.accentText, true, c.accentText);
			addPill("译", c.hoverBg, previewTextColor, false, c.textPrimary);
			addPill("⛶", c.hoverBg, previewTextColor, false, c.textPrimary);

			const meta = card.createDiv({ cls: "sa-skin-meta" });
			const nameEl = meta.createDiv({ cls: "sa-skin-name", text: isSelected ? `${preset.name} ✓` : preset.name });
			meta.createDiv({ cls: "sa-skin-sub", text: preset.subtitle });

			cardEntries.push({ id: preset.id, name: preset.name, btn: card, nameEl });
			card.addEventListener("click", () => {
				if (s.skinCategory === "east") {
					s.eastSkinId = preset.id;
				} else {
					s.westSkinId = preset.id;
				}
				syncCardSelection(preset.id);
				this.updateSkinSummary();
				this.syncToolbarColorControls(false);
				this.syncOverlayAndScheduleSave();
			});
		}
	}

	private formatSaveDirDesc(): string {
		const resolved = this.plugin.getResolvedScreenshotDir();
		const isCustom = Boolean(this.plugin.settings.screenshotSaveDir.trim());
		return `留空自动使用系统默认图片目录（跨平台适配 Pictures）。当前生效目录：${resolved}${isCustom ? "（自定义）" : "（系统默认）"}`;
	}

	private resolvePickerDisplayColor(): string {
		const s = this.plugin.settings;
		const custom = normalizeHexColor(s.toolbarTextColor);
		if (custom) return custom.toLowerCase();
		const activeSkin = resolveActiveSkinPreset(s.skinCategory, s.eastSkinId, s.westSkinId);
		if (activeSkin?.colors.textPrimary) return activeSkin.colors.textPrimary.toLowerCase();
		return document.body.classList.contains("theme-light") ? "#111827" : "#f5f7fa";
	}

	private formatToolbarColorDesc(): string {
		const custom = normalizeHexColor(this.plugin.settings.toolbarTextColor);
		return custom
			? `自定义工具栏按钮文字颜色（当前：${custom}）。点击「跟随皮肤」可恢复当前皮肤/主题默认色。`
			: "自定义工具栏按钮文字颜色（当前：跟随皮肤/主题默认）。开启上方「预览大小/预览皮肤」后可实时调色。";
	}

	private setToolbarColorStatus(msg: string, warn: boolean): void {
		if (!this.toolbarColorStatusEl) return;
		this.toolbarColorStatusEl.setText(msg);
		this.toolbarColorStatusEl.toggleClass("mod-warning", warn);
	}

	private syncToolbarColorControls(syncTextInput: boolean): void {
		const custom = normalizeHexColor(this.plugin.settings.toolbarTextColor);
		this.toolbarColorDescEl?.setText(this.formatToolbarColorDesc());
		if (this.toolbarColorPickerEl) {
			this.toolbarColorPickerEl.value = this.resolvePickerDisplayColor();
		}
		if (syncTextInput && this.toolbarColorText) {
			this.toolbarColorText.setValue(custom);
		}
		for (const item of this.toolbarColorSwatchBtns) {
			const active = custom === item.hex;
			item.btn.toggleClass("is-active", active);
			item.btn.setAttr("aria-pressed", active ? "true" : "false");
		}
	}

	private updateCustomPromptCounter(): void {
		if (!this.customPromptCountEl) return;
		const len = this.plugin.settings.translationCustomPrompt.length;
		this.customPromptCountEl.setText(
			len > 0
				? `已生效：${len} / ${MAX_CUSTOM_PROMPT_CHARS} 字符（每次划词翻译自动附带）`
				: `当前留空（使用默认极简译文提示词，上限 ${MAX_CUSTOM_PROMPT_CHARS} 字符）`,
		);
	}

	private updateCustomSkillsSummary(): void {
		const list = this.plugin.settings.customTranslationSkills;
		const enabledCount = list.filter((item) => item.enabled && item.content.trim().length > 0).length;
		this.customSkillsSummaryEl?.setText(
			list.length > 0
				? `已创建 ${list.length} 个内置 Skill（当前启用 ${enabledCount} 个）。修改后即时生效。`
				: "无需新建外部文件，可直接在插件内编写可开关的翻译 Skill（如术语表、润色规范、双语输出规则）。",
		);
	}

	private renderCustomSkillEditor(root: HTMLElement, existing?: CustomTranslationSkill): HTMLInputElement {
		const s = this.plugin.settings;
		const editor = root.createDiv({ cls: "sa-skill-editor" });
		editor.createDiv({
			cls: "sa-skill-editor-title",
			text: existing ? `编辑自定义 Skill：${existing.name}` : "新建自定义翻译 Skill",
		});

		const nameInput = editor.createEl("input", {
			cls: "sa-skill-input",
			attr: {
				type: "text",
				maxlength: "80",
				placeholder: "Skill 名称（例如：AI 论文术语规范）",
				"aria-label": "自定义 Skill 名称",
			},
		});
		nameInput.value = existing?.name ?? "";

		const descInput = editor.createEl("input", {
			cls: "sa-skill-input",
			attr: {
				type: "text",
				maxlength: "200",
				placeholder: "简短说明（可选，例如：保留 Transformer / LoRA 等术语不翻译）",
				"aria-label": "自定义 Skill 描述",
			},
		});
		descInput.value = existing?.description ?? "";

		const contentArea = editor.createEl("textarea", {
			cls: "sa-prompt-area",
			attr: {
				rows: "5",
				maxlength: String(MAX_SKILL_BODY_CHARS),
				placeholder: "填写 Skill 规则内容（Markdown 文本，将在翻译时作为独立 <translation_skill> 指令注入）…",
				"aria-label": "自定义 Skill 内容",
			},
		});
		contentArea.value = existing?.content ?? "";

		const footer = editor.createDiv({ cls: "sa-skill-editor-actions" });
		const saveBtn = footer.createEl("button", {
			cls: "mod-cta",
			text: "保存 Skill",
			attr: { type: "button" },
		});
		saveBtn.addEventListener("click", async () => {
			const name = nameInput.value.trim();
			const description = descInput.value.trim();
			const content = contentArea.value.trim().slice(0, MAX_SKILL_BODY_CHARS);
			if (!name) {
				new Notice("请填写 Skill 名称。");
				nameInput.focus();
				return;
			}
			if (!content) {
				new Notice("请填写 Skill 规则内容。");
				contentArea.focus();
				return;
			}
			let savedId: string;
			if (existing) {
				savedId = existing.id;
				s.customTranslationSkills = s.customTranslationSkills.map((item) =>
					item.id === existing.id ? { ...item, name, description, content } : item,
				);
			} else {
				savedId = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
				const next: CustomTranslationSkill = {
					id: savedId,
					name,
					description,
					content,
					enabled: true,
				};
				s.customTranslationSkills = [...s.customTranslationSkills, next];
			}
			this.addingCustomSkill = false;
			this.editingCustomSkillId = null;
			await this.plugin.saveSettings();
			this.renderCustomSkillsSection(savedId);
		});

		const cancelBtn = footer.createEl("button", {
			text: "取消",
			attr: { type: "button" },
		});
		cancelBtn.addEventListener("click", () => {
			const returnId = existing?.id;
			this.addingCustomSkill = false;
			this.editingCustomSkillId = null;
			this.renderCustomSkillsSection(returnId);
		});

		return nameInput;
	}

	private renderCustomSkillsSection(focusTargetId?: string): void {
		const root = this.customSkillsListEl;
		if (!root) return;
		const s = this.plugin.settings;
		const list = s.customTranslationSkills;
		this.updateCustomSkillsSummary();
		root.empty();

		let editorNameToFocus: HTMLInputElement | null = null;
		let restoreCheckboxFocus: HTMLInputElement | null = null;

		if (this.addingCustomSkill) {
			editorNameToFocus = this.renderCustomSkillEditor(root);
		}

		for (let idx = 0; idx < list.length; idx++) {
			const item = list[idx];
			if (this.editingCustomSkillId === item.id) {
				editorNameToFocus = this.renderCustomSkillEditor(root, item);
				continue;
			}
			const row = root.createDiv({ cls: `sa-skill-row${item.enabled ? " is-enabled" : ""}` });
			const checkbox = row.createEl("input", {
				cls: "sa-skill-checkbox",
				attr: {
					type: "checkbox",
					"aria-label": `启用自定义 Skill ${item.name}`,
				},
			});
			checkbox.checked = item.enabled;
			if (focusTargetId && focusTargetId === item.id) {
				restoreCheckboxFocus = checkbox;
			}
			checkbox.addEventListener("change", async () => {
				// Update row state & summary in place so focus and any open inline editor stay intact.
				item.enabled = checkbox.checked;
				row.toggleClass("is-enabled", item.enabled);
				this.updateCustomSkillsSummary();
				await this.plugin.saveSettings();
			});

			const body = row.createDiv({ cls: "sa-skill-row-body" });
			const titleLine = body.createDiv({ cls: "sa-skill-row-title" });
			titleLine.createSpan({ cls: "sa-skill-name", text: item.name });
			titleLine.createSpan({ cls: "sa-skill-badge", text: "插件内置" });
			titleLine.createSpan({ cls: "sa-skill-chars", text: `${item.content.length} 字符` });
			if (item.description) {
				body.createDiv({ cls: "sa-skill-desc", text: item.description });
			}

			const ops = row.createDiv({ cls: "sa-skill-row-ops" });
			this.createMiniButton(ops, "编辑", () => {
				this.addingCustomSkill = false;
				this.editingCustomSkillId = item.id;
				this.renderCustomSkillsSection();
			});
			this.createMiniButton(
				ops,
				"删除",
				async () => {
					const neighborId = list[idx + 1]?.id ?? list[idx - 1]?.id;
					s.customTranslationSkills = s.customTranslationSkills.filter((x) => x.id !== item.id);
					await this.plugin.saveSettings();
					this.renderCustomSkillsSection(neighborId);
				},
				"warn",
			);
		}

		(editorNameToFocus ?? restoreCheckboxFocus)?.focus();
	}

	private updateDiscoveredSkillsSummary(filteredCount: number): void {
		const s = this.plugin.settings;
		const isFiltered = Boolean(this.skillSearchQuery) || this.showOnlyEnabledSkills;
		const countText = isFiltered
			? `显示 ${filteredCount} / ${this.discoveredSkills.length} 个 Skill`
			: `已发现 ${this.discoveredSkills.length} 个 Skill`;
		this.discoveredSkillsSummaryEl?.setText(
			`${countText} · 当前启用 ${s.enabledSkillPaths.length} / ${MAX_ENABLED_FILE_SKILLS} 个文件 Skill（总注入预算 ${MAX_TOTAL_SKILL_CHARS.toLocaleString()} 字符）`,
		);
	}

	private renderDiscoveredSkillsSection(focusKey?: string): void {
		const root = this.discoveredSkillsListEl;
		if (!root) return;
		const prevScrollTop = root.scrollTop;
		const s = this.plugin.settings;
		const vaultBase = this.plugin.getVaultBasePath();
		s.enabledSkillPaths = normalizeSkillPathList(s.enabledSkillPaths, { vaultBasePath: vaultBase });
		const enabledKeys = new Set(s.enabledSkillPaths.map((p) => skillPathKey(p, vaultBase)));
		const discoveredKeys = new Set(this.discoveredSkills.map((sk) => skillPathKey(sk.path, vaultBase)));
		const missingEnabled = s.enabledSkillPaths.filter((p) => !discoveredKeys.has(skillPathKey(p, vaultBase)));

		const filtered = this.discoveredSkills.filter((sk) => {
			const isEnabled = enabledKeys.has(skillPathKey(sk.path, vaultBase));
			if (this.showOnlyEnabledSkills && !isEnabled) return false;
			if (!this.skillSearchQuery) return true;
			const hay = `${sk.name} ${sk.description} ${sk.displayPath} ${sk.sourceLabel}`.toLowerCase();
			return hay.includes(this.skillSearchQuery);
		});

		this.updateDiscoveredSkillsSummary(filtered.length);

		if (this.discoveredSkillsMissingEl) {
			this.discoveredSkillsMissingEl.empty();
			if (missingEnabled.length > 0) {
				const warn = this.discoveredSkillsMissingEl.createDiv({ cls: "sa-skill-missing-banner" });
				warn.createSpan({ text: `有 ${missingEnabled.length} 个已启用的文件 Skill 路径当前不存在，翻译时会自动跳过。` });
				this.createMiniButton(warn, "移除失效项", async () => {
					const missingSet = new Set(missingEnabled.map((p) => skillPathKey(p, vaultBase)));
					s.enabledSkillPaths = s.enabledSkillPaths.filter((p) => !missingSet.has(skillPathKey(p, vaultBase)));
					s.extraSkillPaths = s.extraSkillPaths.filter((p) => !missingSet.has(skillPathKey(p, vaultBase)));
					await this.plugin.saveSettings();
					this.renderDiscoveredSkillsSection();
				});
			}
		}

		root.empty();

		if (filtered.length === 0) {
			root.createDiv({
				cls: "sa-skin-empty-hint",
				text: this.showOnlyEnabledSkills
					? "尚未启用任何文件 Skill。取消「仅看已启用」可浏览全部本地与 Vault Skill。"
					: "未匹配到符合条件的 Skill。可调整关键词，或在上方输入自定义 .md / SKILL.md 路径添加。",
			});
			return;
		}

		let restoreFocusEl: HTMLInputElement | null = null;

		for (let idx = 0; idx < filtered.length; idx++) {
			const sk = filtered[idx];
			const skKey = skillPathKey(sk.path, vaultBase);
			const isEnabled = enabledKeys.has(skKey);
			const row = root.createDiv({ cls: `sa-skill-row${isEnabled ? " is-enabled" : ""}` });
			const checkbox = row.createEl("input", {
				cls: "sa-skill-checkbox",
				attr: {
					type: "checkbox",
					"aria-label": `启用 Skill ${sk.name}`,
				},
			});
			checkbox.checked = isEnabled;
			if (focusKey && focusKey === skKey) {
				restoreFocusEl = checkbox;
			}
			checkbox.addEventListener("change", async () => {
				if (checkbox.checked) {
					if (s.enabledSkillPaths.length >= MAX_ENABLED_FILE_SKILLS) {
						checkbox.checked = false;
						new Notice(`最多同时启用 ${MAX_ENABLED_FILE_SKILLS} 个文件 Skill，请先取消其他 Skill。`, 4000);
						return;
					}
					s.enabledSkillPaths = normalizeSkillPathList([...s.enabledSkillPaths, sk.path], {
						vaultBasePath: vaultBase,
					});
					row.addClass("is-enabled");
					this.updateDiscoveredSkillsSummary(filtered.length);
					await this.plugin.saveSettings();
				} else {
					s.enabledSkillPaths = s.enabledSkillPaths.filter((p) => skillPathKey(p, vaultBase) !== skKey);
					await this.plugin.saveSettings();
					if (this.showOnlyEnabledSkills) {
						const neighbor = filtered[idx + 1] ?? filtered[idx - 1];
						this.renderDiscoveredSkillsSection(neighbor ? skillPathKey(neighbor.path, vaultBase) : undefined);
					} else {
						row.removeClass("is-enabled");
						this.updateDiscoveredSkillsSummary(filtered.length);
					}
				}
			});

			const body = row.createDiv({ cls: "sa-skill-row-body" });
			const titleLine = body.createDiv({ cls: "sa-skill-row-title" });
			titleLine.createSpan({ cls: "sa-skill-name", text: sk.name });
			titleLine.createSpan({ cls: "sa-skill-badge", text: sk.sourceLabel });
			if (sk.description) {
				body.createDiv({ cls: "sa-skill-desc", text: sk.description });
			}
			body.createDiv({ cls: "sa-skill-path", text: sk.displayPath });

			if (sk.source === "custom-file") {
				const ops = row.createDiv({ cls: "sa-skill-row-ops" });
				this.createMiniButton(
					ops,
					"移除",
					async () => {
						const neighbor = filtered[idx + 1] ?? filtered[idx - 1];
						s.extraSkillPaths = s.extraSkillPaths.filter((p) => skillPathKey(p, vaultBase) !== skKey);
						s.enabledSkillPaths = s.enabledSkillPaths.filter((p) => skillPathKey(p, vaultBase) !== skKey);
						this.discoveredSkills = this.plugin.discoverAvailableSkills();
						await this.plugin.saveSettings();
						this.renderDiscoveredSkillsSection(neighbor ? skillPathKey(neighbor.path, vaultBase) : undefined);
					},
					"warn",
				);
			}
		}

		root.scrollTop = prevScrollTop;
		restoreFocusEl?.focus();
	}

	private formatToolbarOrderDesc(): string {
		const s = this.plugin.settings;
		const order = normalizeToolbarOrder(s.toolbarOrder);
		const hoverMap = normalizeToolbarHoverMap(s.toolbarHoverMap);
		const formatVisibleBtn = (id: ToolbarButtonId): string => {
			const name = TOOLBAR_BUTTON_LABELS[id].name;
			const paired = s.toolbarHoverEnabled ? hoverMap[id] : undefined;
			return paired ? `${name}(悬停:${TOOLBAR_BUTTON_LABELS[paired].name})` : name;
		};
		const visible = order
			.slice(0, MAX_VISIBLE_TOOLBAR_BUTTONS)
			.map(formatVisibleBtn)
			.join(" → ");
		const overflow = order
			.slice(MAX_VISIBLE_TOOLBAR_BUTTONS)
			.map((id) => TOOLBAR_BUTTON_LABELS[id].name)
			.join(" → ");
		const layoutSummary = overflow
			? `常显前 ${MAX_VISIBLE_TOOLBAR_BUTTONS} 项：${visible}｜折叠到「»」：${overflow}`
			: `当前：${visible}`;
		return `支持拖拽或点击 ← / → 调整顺序，超过 ${MAX_VISIBLE_TOOLBAR_BUTTONS} 个按钮时默认折叠其余项到右侧「»」扩展按钮（${layoutSummary}）。`;
	}

	private renderToolbarOrderList(focusTarget?: { id: ToolbarButtonId; dir: "left" | "right" }): void {
		const root = this.toolbarOrderListEl;
		if (!root) return;
		const s = this.plugin.settings;
		const order = normalizeToolbarOrder(s.toolbarOrder);
		const hoverMap = normalizeToolbarHoverMap(s.toolbarHoverMap);
		s.toolbarOrder = order;
		s.toolbarHoverMap = hoverMap;
		this.toolbarOrderDescEl?.setText(this.formatToolbarOrderDesc());
		root.empty();

		let draggingId: ToolbarButtonId | null = null;
		const commitOrder = (next: ToolbarButtonId[], nextFocus?: { id: ToolbarButtonId; dir: "left" | "right" }) => {
			s.toolbarOrder = normalizeToolbarOrder(next);
			this.renderToolbarOrderList(nextFocus);
			this.syncOverlayAndScheduleSave();
		};

		let focusBtnToRestore: HTMLButtonElement | null = null;

		for (let i = 0; i < order.length; i++) {
			const id = order[i];
			const meta = TOOLBAR_BUTTON_LABELS[id];
			const isOverflow = i >= MAX_VISIBLE_TOOLBAR_BUTTONS;
			const itemEl = root.createDiv({
				cls: isOverflow ? "sa-order-item is-overflow" : "sa-order-item",
				attr: {
					role: "listitem",
					draggable: "true",
					"data-btn-id": id,
					title: isOverflow
						? `默认折叠在「»」扩展按钮内；拖拽或使用左右箭头移至前 ${MAX_VISIBLE_TOOLBAR_BUTTONS} 位即可直接显示`
						: `拖拽或使用左右箭头调整「${meta.name}」位置`,
				},
			});

			itemEl.createSpan({ cls: "sa-order-index", text: String(i + 1) });
			itemEl.createSpan({ cls: "sa-order-label", text: `${meta.icon} ${meta.name}` });
			if (isOverflow) {
				itemEl.createSpan({ cls: "sa-order-fold-tag", text: "折叠" });
			}

			const hoverWrap = itemEl.createSpan({
				cls: s.toolbarHoverEnabled ? "sa-order-hover-wrap" : "sa-order-hover-wrap is-disabled",
			});
			hoverWrap.createSpan({ cls: "sa-order-hover-label", text: "悬停" });
			const hoverSelect = hoverWrap.createEl("select", {
				cls: "sa-order-hover-select",
				attr: {
					"aria-label": `「${meta.name}」悬停次级按钮`,
					title: s.toolbarHoverEnabled
						? `设置鼠标悬停在「${meta.name}」上方弹出的次级按钮`
						: "开启「启用按钮悬停次级选项」后生效",
				},
			});
			hoverSelect.disabled = !s.toolbarHoverEnabled;
			const noneOpt = hoverSelect.createEl("option", { text: "无" });
			noneOpt.value = "";
			for (const optId of DEFAULT_TOOLBAR_ORDER) {
				if (optId === id) continue;
				const opt = hoverSelect.createEl("option", { text: TOOLBAR_BUTTON_LABELS[optId].name });
				opt.value = optId;
			}
			hoverSelect.value = hoverMap[id] ?? "";

			const stopEvt = (ev: Event) => {
				ev.stopPropagation();
			};
			hoverWrap.addEventListener("mouseenter", () => {
				itemEl.draggable = false;
			});
			hoverWrap.addEventListener("mouseleave", () => {
				itemEl.draggable = true;
			});
			hoverWrap.addEventListener("mousedown", stopEvt);
			hoverWrap.addEventListener("pointerdown", stopEvt);
			hoverWrap.addEventListener("dragstart", (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
			});
			hoverSelect.addEventListener("dragstart", (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
			});
			hoverSelect.addEventListener("change", () => {
				const chosen = hoverSelect.value as ToolbarButtonId | "";
				const nextMap: ToolbarHoverMap = { ...normalizeToolbarHoverMap(s.toolbarHoverMap) };
				if (!chosen) {
					delete nextMap[id];
				} else {
					nextMap[id] = chosen;
				}
				s.toolbarHoverMap = normalizeToolbarHoverMap(nextMap);
				this.toolbarOrderDescEl?.setText(this.formatToolbarOrderDesc());
				this.syncOverlayAndScheduleSave();
			});

			const actionsEl = itemEl.createDiv({ cls: "sa-order-actions" });
			const addMoveBtn = (dir: "left" | "right") => {
				const isLeft = dir === "left";
				const targetIdx = isLeft ? i - 1 : i + 1;
				const atEdge = isLeft ? i === 0 : i === order.length - 1;
				const btn = actionsEl.createEl("button", {
					cls: "sa-order-move-btn",
					text: isLeft ? "←" : "→",
					attr: {
						type: "button",
						"aria-label": `将「${meta.name}」向${isLeft ? "左" : "右"}移动`,
						title: isLeft ? "左移" : "右移",
					},
				});
				btn.disabled = atEdge;
				btn.addEventListener("click", () => {
					if (atEdge) return;
					const next = [...order];
					[next[i], next[targetIdx]] = [next[targetIdx], next[i]];
					const oppositeDir = isLeft ? "right" : "left";
					const hitBoundary = isLeft ? targetIdx === 0 : targetIdx === order.length - 1;
					commitOrder(next, { id, dir: hitBoundary ? oppositeDir : dir });
				});
				return btn;
			};
			const leftBtn = addMoveBtn("left");
			const rightBtn = addMoveBtn("right");

			if (focusTarget && focusTarget.id === id) {
				if (focusTarget.dir === "left" && !leftBtn.disabled) {
					focusBtnToRestore = leftBtn;
				} else if (!rightBtn.disabled) {
					focusBtnToRestore = rightBtn;
				} else {
					focusBtnToRestore = leftBtn;
				}
			}

			itemEl.addEventListener("dragstart", (ev) => {
				if (ev.target instanceof HTMLElement && ev.target.closest(".sa-order-hover-wrap, select, button")) {
					ev.preventDefault();
					return;
				}
				draggingId = id;
				itemEl.addClass("is-dragging");
				ev.dataTransfer?.setData("text/plain", id);
				if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
			});
			itemEl.addEventListener("dragend", () => {
				draggingId = null;
				itemEl.removeClass("is-dragging");
				root.querySelectorAll(".sa-order-item.is-drag-over").forEach((el) => el.removeClass("is-drag-over"));
			});
			itemEl.addEventListener("dragover", (ev) => {
				if (!draggingId || draggingId === id) return;
				ev.preventDefault();
				if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
				itemEl.addClass("is-drag-over");
			});
			itemEl.addEventListener("dragleave", () => {
				itemEl.removeClass("is-drag-over");
			});
			itemEl.addEventListener("drop", (ev) => {
				ev.preventDefault();
				itemEl.removeClass("is-drag-over");
				const sourceId = draggingId ?? ((ev.dataTransfer?.getData("text/plain") || "") as ToolbarButtonId);
				if (!sourceId || sourceId === id) return;
				const fromIdx = order.indexOf(sourceId);
				const toIdx = order.indexOf(id);
				if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
				const next = [...order];
				const [moved] = next.splice(fromIdx, 1);
				next.splice(toIdx, 0, moved);
				commitOrder(next);
			});
		}

		focusBtnToRestore?.focus();
	}

	private syncSkinPreviewTypography(): void {
		const s = this.plugin.settings;
		const weight = s.toolbarFontBold ? "700" : "400";
		const custom = normalizeHexColor(s.toolbarTextColor);
		for (const item of this.skinPreviewPills) {
			item.el.style.fontWeight = weight;
			if (!item.isAccent) {
				item.el.style.color = custom || item.skinText;
			}
		}
	}

	private applyToolbarTextColor(nextHex: string, syncTextInput: boolean): void {
		this.plugin.settings.toolbarTextColor = nextHex;
		this.setToolbarColorStatus("", false);
		this.syncToolbarColorControls(syncTextInput);
		this.syncSkinPreviewTypography();
		this.syncOverlayAndScheduleSave();
	}

	private setHotkeyStatus(msg: string, warn: boolean): void {
		if (!this.hotkeyStatusEl) return;
		this.hotkeyStatusEl.setText(msg);
		this.hotkeyStatusEl.toggleClass("mod-warning", warn);
	}

	private setTranslateHotkeyStatus(msg: string, warn: boolean): void {
		if (!this.translateHotkeyStatusEl) return;
		this.translateHotkeyStatusEl.setText(msg);
		this.translateHotkeyStatusEl.toggleClass("mod-warning", warn);
	}

	private startHotkeyRecording(target: "screenshot" | "screenshot_translate" | "floating"): void {
		const wasRecording = this.recordingHotkeyTarget !== null;
		this.recordingHotkeyTarget = target;
		if (!wasRecording) {
			this.plugin.setHotkeyCapturePaused(true);
		}
	}

	private stopHotkeyRecording(msg: string, target?: "screenshot" | "screenshot_translate" | "floating"): void {
		const active = this.recordingHotkeyTarget;
		if (active !== null && (!target || active === target)) {
			this.recordingHotkeyTarget = null;
			this.plugin.setHotkeyCapturePaused(false);
		}
		if (!msg) return;
		if (target === "floating") {
			if (this.floatingHotkeyStatusEl) {
				this.floatingHotkeyStatusEl.removeClass("mod-warning");
				this.floatingHotkeyStatusEl.setText(msg);
			}
		} else if (target === "screenshot_translate") {
			this.setTranslateHotkeyStatus(msg, false);
		} else {
			this.setHotkeyStatus(msg, false);
		}
	}

	private keyboardEventToHotkey(ev: KeyboardEvent): string | null {
		if (IGNORED_HOTKEY_KEYS.has(ev.key)) return null;
		const mods: string[] = [];
		if (ev.ctrlKey) mods.push("Ctrl");
		if (ev.altKey) mods.push("Alt");
		if (ev.shiftKey) mods.push("Shift");
		if (ev.metaKey) mods.push("Win");
		let mainKey = "";
		if (/^Key([A-Z])$/.test(ev.code)) {
			mainKey = ev.code.slice(3);
		} else if (/^Digit([0-9])$/.test(ev.code)) {
			mainKey = ev.code.slice(5);
		} else if (/^F([1-9]|1[0-2])$/.test(ev.key)) {
			mainKey = ev.key;
		} else if (ev.code === "Space") {
			mainKey = "Space";
		} else if (ev.code === "Backquote") {
			mainKey = "`";
		} else if (NAMED_HOTKEY_KEYS.has(ev.key)) {
			mainKey = ev.key;
		} else if (ev.key.length === 1) {
			mainKey = ev.key.toUpperCase();
		} else {
			new Notice(`暂不支持录制按键：${ev.key}`);
			return null;
		}
		return [...mods, mainKey].join("+");
	}

	private syncScaleControls(): void {
		const tb = this.plugin.settings.toolbarScale;
		const fn = this.plugin.settings.translationFontScale;
		this.toolbarScaleSlider?.setValue(tb);
		this.toolbarScaleSetting?.setDesc(this.formatToolbarScaleDesc(tb));
		this.fontScaleSlider?.setValue(fn);
		this.fontScaleSetting?.setDesc(this.formatFontScaleDesc(fn));
	}

	private renderDiagnostics(): void {
		const root = this.diagContainer;
		if (!root) return;
		root.empty();

		const st = this.plugin.getHelperStatus();
		const s = this.plugin.settings;
		const connRes = this.tryGetConnection();
		const modelSummary = connRes.ok
			? `${connRes.conn.format} → ${connRes.conn.endpoint} / ${connRes.conn.model}`
			: connRes.error;

		const grid = root.createDiv({ cls: "sa-diag-grid" });
		const addRow = (k: string, v: string, status?: "ok" | "warn") => {
			grid.createDiv({ cls: "sa-diag-key", text: k });
			const valEl = grid.createDiv({ cls: "sa-diag-val", text: v });
			if (status === "ok") valEl.addClass("is-ok");
			if (status === "warn") valEl.addClass("is-warn");
		};

		addRow(
			"监听总开关",
			s.enabled ? "已开启（拖选 + 双击）" : "已暂停",
			s.enabled ? "ok" : "warn",
		);
		let helperText: string;
		if (st.state === "running") {
			const mouseState = st.mouseHookActive ? "OK" : "OFF";
			const kbdState = st.kbdHookActive ? "OK" : "OFF";
			helperText = `运行中 (PID ${st.pid}, MouseHook=${mouseState}, KbdHook=${kbdState})`;
		} else {
			const errSuffix = st.lastError ? ` — ${st.lastError}` : "";
			helperText = `${st.state}${errSuffix}`;
		}
		addRow("Helper 状态", helperText, st.state === "running" && st.mouseHookActive ? "ok" : "warn");
		addRow("绑定翻译目的地", modelSummary, connRes.ok ? "ok" : "warn");
		addRow(
			LOCAL_OCR_LABEL,
			st.ocrAvailable
				? `可用（${st.ocrLanguages.length} 个语言包：${st.ocrLanguages.join(", ")}）`
				: "未检测到语言包",
			st.ocrAvailable ? "ok" : "warn",
		);
		if (IS_MAC) {
			addRow(
				"macOS 跨应用辅助功能 (AX)",
				st.accessibilityTrusted
					? "已授权（全系统跨应用划词与替换已就绪）"
					: "未授权（Obsidian 内划词、全局热键、朗读与截图 OCR 已就绪；跨外部应用取词需在「系统设置 → 隐私与安全性 → 辅助功能」中启用 Obsidian，若列表中显示 selection-helper-darwin 也请一并开启）",
				st.accessibilityTrusted ? "ok" : "warn",
			);
			addRow(
				"macOS 屏幕录制权限",
				st.screenCaptureTrusted ? "已授权" : "按需使用系统交互式截屏",
				st.screenCaptureTrusted ? "ok" : undefined,
			);
		}
		addRow("本地 TTS 人声数", `${st.voices.length} 个（系统离线）`, st.voices.length > 0 ? "ok" : "warn");
		const sherpaRes = this.plugin.getActiveSherpaResolution();
		let sherpaText = "未启用（使用系统语音）";
		let sherpaStatus: "ok" | "warn" | undefined;
		if (s.ttsEngine === "sherpa") {
			if (sherpaRes.payload) {
				const loadState = st.sherpaStatus.loaded ? `已加载 ${st.sherpaStatus.sampleRate}Hz` : "待命";
				sherpaText = `${sherpaRes.payload.modelName}（${loadState}）`;
				sherpaStatus = "ok";
			} else {
				sherpaText = `未就绪（${sherpaRes.reason}，已回退系统语音）`;
				sherpaStatus = "warn";
			}
		}
		addRow("离线神经 TTS (Sherpa)", sherpaText, sherpaStatus);

		if (st.lastSelfTest) {
			addRow(
				"最近自检前台",
				`${st.lastSelfTest.foregroundProcess || "(none)"} | 黑名单=${st.lastSelfTest.foregroundBlacklisted} | 终端=${st.lastSelfTest.foregroundTerminal} | 锁屏=${st.lastSelfTest.locked}`,
			);
		}

		const latest = this.plugin.diagnostics.latest();
		addRow(
			"最近一次事件",
			latest
				? `${new Date(latest.timestamp).toLocaleTimeString()} [${latest.event}] app=${latest.processName || "-"} trigger=${latest.trigger} strategy=${latest.strategy} edit=${latest.editability} reason=${latest.reason}`
				: "尚无划词记录",
		);

		const diagOps = new Setting(root).setName("诊断操作");
		if (IS_MAC && !st.accessibilityTrusted) {
			diagOps.addButton((b) =>
				b
					.setButtonText("请求跨应用辅助功能权限")
					.setCta()
					.onClick(() => {
						this.plugin.requestHelperAccessibility();
					}),
			);
		}
		diagOps
			.addButton((b) =>
				b.setButtonText("运行自检").onClick(() => {
					this.plugin.runHelperSelfTest();
				}),
			)
			.addButton((b) =>
				b.setButtonText("重启 Helper").onClick(() => {
					this.plugin.restartHelper();
				}),
			)
			.addButton((b) =>
				b.setButtonText("清空日志").onClick(() => {
					this.plugin.clearDiagnostics();
				}),
			);

		const list = this.plugin.diagnostics.list();
		if (list.length > 0) {
			const box = root.createDiv({ cls: "sa-diag-events" });
			for (const item of list.slice(0, 12)) {
				const ts = new Date(item.timestamp).toLocaleTimeString();
				box.createDiv({
					cls: "sa-diag-event-row",
					text: `${ts}  [${item.event}]  app=${item.processName || "-"}  trigger=${item.trigger}  via=${item.strategy}  edit=${item.editability}  → ${item.reason}`,
				});
			}
		}
	}
}
