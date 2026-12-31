import {
	Component,
	ItemView,
	MarkdownRenderer,
	Notice,
	Scope,
	WorkspaceLeaf,
	setIcon,
	type IconName,
	type ViewStateResult,
} from "obsidian";
import type { ApiKeys } from "./connection.ts";
import { neutralizeUnsafeRawHtmlInMarkdown, sanitizeRenderedDomInPlace } from "./html-sanitize.ts";
import { SUPPORTED_LANGUAGES, getLanguageLabel } from "./languages.ts";
import { groupModelsByProvider } from "./models.ts";
import { maskSecretPreview } from "./secret-guard.ts";
import { isFloatingTranslationPaused, type FloatingSessionStore } from "./session-store.ts";
import { clampTranslatedTextScalePct } from "./text-zoom.ts";
import {
	VIEW_TYPE_FLOATING_COMPANION,
	type FloatingCompanionSettings,
	type FloatingSession,
	type ModelCatalogState,
} from "./types.ts";

const STREAM_RENDER_THROTTLE_MS = 60;

export interface FloatingViewHost {
	readonly settings: FloatingCompanionSettings;
	readonly store: FloatingSessionStore;
	getApiKeys(): ApiKeys;
	getModelCatalog(): ModelCatalogState;
	subscribeModelCatalog(listener: (state: ModelCatalogState) => void): () => void;
	refreshAvailableModels(opts?: { force?: boolean; silent?: boolean }): Promise<ModelCatalogState>;
	setSelectedModel(modelId: string, opts?: { retranslateSessionId?: string }): Promise<void>;
	createNewSidebarTab(options?: {
		isIncognito?: boolean;
		prefillText?: string;
		translateClipboard?: boolean;
	}): Promise<FloatingSession>;
	floatSidebarSessionToDesktop(sessionId: string): Promise<void>;
	saveSessionToVault(sessionId: string): Promise<void>;
	speakText(text: string): void;
	openPluginSettings(tab?: "floating" | "translation"): void;
	readClipboardText(): Promise<{
		text: string;
		hasRichFormat: boolean;
		clipboardExcludedByOs: boolean;
	}>;
	writeClipboardText(text: string): Promise<void>;
	openExternalUrl(rawUrl: string): Promise<boolean>;
}

function formatSourceKindLabel(
	session: Pick<FloatingSession, "sourceKind" | "actionMode" | "visionImage" | "sourceText">,
): string {
	if (session.visionImage && !session.sourceText.trim()) {
		return "Vision";
	}
	if (session.actionMode === "explain") {
		return "Explain";
	}
	if (session.actionMode === "summary") {
		return "Summary";
	}
	if (session.actionMode === "optimize_prompt") {
		return "Optimize";
	}
	switch (session.sourceKind) {
		case "term":
			return "Dictionary";
		case "code":
			return "Code";
		case "url":
			return "URL";
		case "text":
		default:
			return "Text";
	}
}

function formatStatusLabel(session: FloatingSession): string {
	switch (session.status) {
		case "streaming":
			return "Translating…";
		case "done":
			return session.isTruncated ? "Done (Truncated)" : "Done";
		case "stopped":
			return "Stopped";
		case "gated":
			return "Secret Guard";
		case "error":
			return "Error";
		case "idle":
		default:
			return "Ready";
	}
}

function formatTabTitle(session: FloatingSession): string {
	const isProtected = session.status === "gated" || Boolean(session.secretGuard?.blocked);
	const raw = (
		(session.hasDraftOverride ? session.inputDraft : session.sourceText) ||
		session.sourceText ||
		""
	)
		.replace(/\s+/g, " ")
		.trim();
	if (isProtected) {
		const masked = (session.secretGuard?.maskedPreview || maskSecretPreview(raw || "Secret")).slice(
			0,
			14,
		);
		return `#${session.windowNumber} ${masked}`;
	}
	if (!raw) {
		return session.isIncognito ? `#${session.windowNumber} Incognito` : `Tab #${session.windowNumber}`;
	}
	const snippet = raw.length > 14 ? `${raw.slice(0, 13)}…` : raw;
	return `#${session.windowNumber} ${snippet}`;
}

export class FloatingCompanionView extends ItemView {
	private readonly host: FloatingViewHost;
	private activeSessionId: string | null = null;
	private unsubscribeStore: (() => void) | null = null;
	private unsubscribeModelCatalog: (() => void) | null = null;
	private lastModelPickerSig: string | null = null;
	private sourceCollapsed = false;

	// DOM references
	private rootEl!: HTMLElement;
	private tabListEl!: HTMLElement;
	private incognitoBadgeEl!: HTMLElement;
	private detectedLangEl!: HTMLElement;
	private targetLangSelectEl!: HTMLSelectElement;
	private swapBtnEl!: HTMLButtonElement;
	private kindBadgeEl!: HTMLElement;
	private bilingualBtnEl!: HTMLButtonElement;
	private floatBtnEl!: HTMLButtonElement;

	private sourceDrawerEl!: HTMLElement;
	private sourceToggleBtnEl!: HTMLButtonElement;
	private sourceCountEl!: HTMLElement;
	private pasteTranslateBtnEl!: HTMLButtonElement;
	private sourceTextareaEl!: HTMLTextAreaElement;
	private translateDraftBtnEl!: HTMLButtonElement;
	private clearDraftBtnEl!: HTMLButtonElement;

	private guardCardEl!: HTMLElement;
	private guardReasonEl!: HTMLElement;
	private guardPreviewEl!: HTMLElement;

	private resultAreaEl!: HTMLElement;
	private bilingualSourceEl!: HTMLElement;
	private bilingualSourceLangEl!: HTMLElement;
	private bilingualSourceTextEl!: HTMLElement;
	private reasoningDetailsEl!: HTMLDetailsElement;
	private reasoningTextEl!: HTMLElement;
	private markdownEl!: HTMLElement;
	private emptyStateEl!: HTMLElement;
	private streamingIndicatorEl!: HTMLElement;

	private errorCardEl!: HTMLElement;
	private errorTextEl!: HTMLElement;
	private errorActionBtnEl!: HTMLButtonElement;

	private footerModelSelectEl!: HTMLSelectElement;
	private footerRefreshModelsBtnEl!: HTMLButtonElement;
	private footerStatusEl!: HTMLElement;
	private speakBtnEl!: HTMLButtonElement;
	private stopOrRetryBtnEl!: HTMLButtonElement;
	private copyBtnEl!: HTMLButtonElement;
	private copyBilingualBtnEl!: HTMLButtonElement;
	private saveVaultBtnEl!: HTMLButtonElement;

	// Markdown streaming render state
	private renderComp: Component | null = null;
	private renderTimer: number | null = null;
	private lastRenderedSessionId: string | null = null;
	private lastRenderedMarkdown: string | null = null;
	private lastRenderAt = 0;
	private renderSeq = 0;

	constructor(leaf: WorkspaceLeaf, host: FloatingViewHost) {
		super(leaf);
		this.host = host;
		this.navigation = false;
		this.scope = new Scope(this.app.scope);
		this.registerScopeHotkeys();
	}

	getViewType(): string {
		return VIEW_TYPE_FLOATING_COMPANION;
	}

	getIcon(): IconName {
		return "languages";
	}

	getDisplayText(): string {
		return "Floating Companion";
	}

	getActiveSessionId(): string | null {
		return this.activeSessionId;
	}

	selectSession(sessionId: string): void {
		const target = this.host.store.getSession(sessionId);
		if (!target || target.surface !== "sidebar") return;
		this.activeSessionId = sessionId;
		this.lastRenderedMarkdown = null;
		this.render();
	}

	focusInput(): void {
		this.sourceTextareaEl?.focus();
	}

	/**
	 * Never persist clipboard/translation text into `.obsidian/workspace.json`.
	 */
	getState(): Record<string, unknown> {
		return {};
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const requestedId =
			state && typeof state === "object"
				? ((state as { sessionId?: string }).sessionId ?? null)
				: null;
		if (requestedId) {
			this.activeSessionId = requestedId;
		}
		this.lastRenderedMarkdown = null;
		await super.setState(state, result);
		if (this.rootEl) {
			this.ensureActiveSidebarSession();
			this.render();
		}
	}

	protected async onOpen(): Promise<void> {
		this.buildDom();
		this.ensureActiveSidebarSession();
		this.unsubscribeStore = this.host.store.subscribe((changedId) => {
			this.ensureActiveSidebarSession();
			if (changedId !== null && changedId !== this.activeSessionId) {
				// Still refresh tab bar titles/badges when background sidebar tabs change
				this.renderTabBar();
				return;
			}
			this.render();
		});
		this.unsubscribeModelCatalog = this.host.subscribeModelCatalog(() => {
			this.renderModelPicker();
			this.applySidebarFontScale();
		});
		this.render();
		if (!this.host.getModelCatalog().connectionKey && !this.host.getModelCatalog().pending) {
			void this.host.refreshAvailableModels({ silent: true });
		}
	}

	protected async onClose(): Promise<void> {
		if (this.renderTimer !== null) {
			window.clearTimeout(this.renderTimer);
			this.renderTimer = null;
		}
		this.disposeRenderComponent();
		if (this.unsubscribeModelCatalog) {
			this.unsubscribeModelCatalog();
			this.unsubscribeModelCatalog = null;
		}
		if (this.unsubscribeStore) {
			this.unsubscribeStore();
			this.unsubscribeStore = null;
		}
	}

	private ensureActiveSidebarSession(): void {
		const sidebarSessions = this.host.store.getSessionsBySurface("sidebar");
		if (
			this.activeSessionId &&
			sidebarSessions.some((s) => s.sessionId === this.activeSessionId)
		) {
			return;
		}
		if (sidebarSessions.length > 0) {
			const latest = [...sidebarSessions].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
			this.activeSessionId = latest.sessionId;
			this.lastRenderedMarkdown = null;
			return;
		}
		const created = this.host.store.createSession({
			snapshot: null,
			guard: null,
			settings: this.host.settings,
			incognito: false,
			surface: "sidebar",
		});
		this.activeSessionId = created.sessionId;
		this.lastRenderedMarkdown = null;
	}

	private getSession(): FloatingSession | undefined {
		if (!this.activeSessionId) return undefined;
		const session = this.host.store.getSession(this.activeSessionId);
		return session && session.surface === "sidebar" ? session : undefined;
	}

	private registerScopeHotkeys(): void {
		if (!this.scope) return;
		this.scope.register(["Mod"], "t", () => {
			void this.host.createNewSidebarTab({ isIncognito: false });
			return false;
		});
		this.scope.register(["Mod"], "n", () => {
			this.clearAndFocusSource();
			return false;
		});
		this.scope.register(["Mod"], "w", () => {
			if (this.activeSessionId) {
				this.closeSidebarTab(this.activeSessionId);
			}
			return false;
		});
		this.scope.register(["Mod", "Shift"], "c", () => {
			void this.copyTranslation(false);
			return false;
		});
		this.scope.register(["Alt"], "b", () => {
			this.toggleBilingual();
			return false;
		});
		this.scope.register(["Mod"], "=", () => {
			this.adjustFontScale(10);
			return false;
		});
		this.scope.register(["Mod"], "-", () => {
			this.adjustFontScale(-10);
			return false;
		});
		this.scope.register(["Mod"], "0", () => {
			this.setFontScale(100);
			return false;
		});
		this.scope.register([], "Escape", () => {
			const session = this.getSession();
			if (session?.status === "streaming") {
				this.host.store.stopStream(session.sessionId);
				return false;
			}
			return;
		});
	}

	private closeSidebarTab(sessionId: string): void {
		const sidebarSessions = this.host.store.getSessionsBySurface("sidebar");
		const idx = sidebarSessions.findIndex((s) => s.sessionId === sessionId);
		this.host.store.removeSession(sessionId);

		const remaining = this.host.store.getSessionsBySurface("sidebar");
		if (remaining.length === 0) {
			const fresh = this.host.store.createSession({
				snapshot: null,
				guard: null,
				settings: this.host.settings,
				incognito: false,
				surface: "sidebar",
			});
			this.activeSessionId = fresh.sessionId;
		} else if (this.activeSessionId === sessionId) {
			const next = remaining[Math.max(0, Math.min(idx, remaining.length - 1))];
			this.activeSessionId = next.sessionId;
		}
		this.lastRenderedMarkdown = null;
		this.render();
	}

	private buildDom(): void {
		this.contentEl.empty();
		this.contentEl.addClass("fc-view-content");

		this.rootEl = this.contentEl.createDiv({ cls: "fc-root" });

		// 0. Claudian-style Multi-Tab Bar in Right Sidebar
		const tabBarEl = this.rootEl.createDiv({ cls: "fc-tab-bar" });
		this.tabListEl = tabBarEl.createDiv({ cls: "fc-tab-list" });
		const tabBarActions = tabBarEl.createDiv({ cls: "fc-tab-actions" });

		const newTabBtn = tabBarActions.createEl("button", {
			cls: "fc-icon-btn",
			attr: {
				type: "button",
				title: "New translation tab (Ctrl+T · Shift+Click for Incognito)",
			},
		});
		setIcon(newTabBtn, "plus");
		newTabBtn.addEventListener("click", (ev) => {
			void this.host.createNewSidebarTab({ isIncognito: ev.shiftKey });
		});

		const settingsBtn = tabBarActions.createEl("button", {
			cls: "fc-icon-btn",
			attr: { type: "button", title: "Floating Companion Settings" },
		});
		setIcon(settingsBtn, "settings");
		settingsBtn.addEventListener("click", () => this.host.openPluginSettings("floating"));

		// 1. Toolbar header inside the active sidebar tab
		const headerEl = this.rootEl.createDiv({ cls: "fc-header" });
		const headerLeft = headerEl.createDiv({ cls: "fc-header-left" });
		this.incognitoBadgeEl = headerLeft.createSpan({
			cls: "fc-badge fc-incognito-badge is-hidden",
			text: "Incognito",
		});

		const langGroup = headerEl.createDiv({ cls: "fc-lang-group" });
		this.detectedLangEl = langGroup.createSpan({ cls: "fc-detected-lang", text: "Auto" });
		langGroup.createSpan({ cls: "fc-lang-arrow", text: "→" });
		this.targetLangSelectEl = langGroup.createEl("select", { cls: "fc-lang-select" });
		this.targetLangSelectEl.setAttribute("aria-label", "Target language");
		for (const lang of SUPPORTED_LANGUAGES) {
			const opt = this.targetLangSelectEl.createEl("option", {
				value: lang.code,
				text: lang.label,
			});
			opt.value = lang.code;
		}
		this.targetLangSelectEl.addEventListener("change", () => this.onTargetLangChange());

		this.swapBtnEl = langGroup.createEl("button", {
			cls: "fc-icon-btn",
			attr: { type: "button", title: "Swap languages and retranslate" },
		});
		setIcon(this.swapBtnEl, "arrow-left-right");
		this.swapBtnEl.addEventListener("click", () => this.onSwapLanguages());

		const headerRight = headerEl.createDiv({ cls: "fc-header-right" });
		this.kindBadgeEl = headerRight.createSpan({ cls: "fc-badge fc-kind-badge", text: "Text" });

		this.bilingualBtnEl = headerRight.createEl("button", {
			cls: "fc-btn fc-toggle-btn",
			text: "Bilingual",
			attr: { type: "button", title: "Toggle bilingual view (Alt+B)" },
		});
		this.bilingualBtnEl.addEventListener("click", () => this.toggleBilingual());

		this.floatBtnEl = headerRight.createEl("button", {
			cls: "fc-btn",
			text: "Float",
			attr: { type: "button", title: "Undock tab as Doubao-style desktop floating card" },
		});
		this.floatBtnEl.addEventListener("click", () => {
			if (!this.activeSessionId) return;
			void this.host.floatSidebarSessionToDesktop(this.activeSessionId);
		});

		// 2. Collapsible & editable source drawer
		this.sourceDrawerEl = this.rootEl.createDiv({ cls: "fc-source-drawer" });
		const sourceBar = this.sourceDrawerEl.createDiv({ cls: "fc-source-bar" });
		this.sourceToggleBtnEl = sourceBar.createEl("button", {
			cls: "fc-source-toggle",
			attr: { type: "button" },
		});
		this.sourceToggleBtnEl.addEventListener("click", () => {
			this.sourceCollapsed = !this.sourceCollapsed;
			this.sourceDrawerEl.classList.toggle("is-collapsed", this.sourceCollapsed);
			this.updateSourceToggleLabel();
		});

		const sourceBarActions = sourceBar.createDiv({ cls: "fc-source-bar-actions" });
		this.sourceCountEl = sourceBarActions.createSpan({ cls: "fc-char-count", text: "0 chars" });
		this.pasteTranslateBtnEl = sourceBarActions.createEl("button", {
			cls: "fc-btn fc-btn-sm",
			text: "Paste & Translate",
			attr: { type: "button" },
		});
		this.pasteTranslateBtnEl.addEventListener("click", () => {
			void this.pasteAndTranslate();
		});

		const sourceBody = this.sourceDrawerEl.createDiv({ cls: "fc-source-body" });
		this.sourceTextareaEl = sourceBody.createEl("textarea", {
			cls: "fc-source-textarea",
			attr: {
				rows: "3",
				placeholder: "Paste or type text to translate… (Ctrl+Enter to translate)",
			},
		});
		this.sourceTextareaEl.addEventListener("input", () => {
			const session = this.getSession();
			if (!session) return;
			this.host.store.patchSession(session.sessionId, {
				inputDraft: this.sourceTextareaEl.value,
				hasDraftOverride: true,
			});
			this.sourceCountEl.setText(`${this.sourceTextareaEl.value.length} chars`);
		});
		this.sourceTextareaEl.addEventListener("keydown", (ev) => {
			if (
				!ev.isComposing &&
				ev.keyCode !== 229 &&
				ev.key === "Enter" &&
				(ev.ctrlKey || ev.metaKey)
			) {
				ev.preventDefault();
				void this.translateFromDraft();
			}
		});

		const draftActions = sourceBody.createDiv({ cls: "fc-draft-actions" });
		this.translateDraftBtnEl = draftActions.createEl("button", {
			cls: "fc-btn fc-btn-primary fc-btn-sm",
			text: "Translate",
			attr: { type: "button", title: "Translate edited source (Ctrl+Enter)" },
		});
		this.translateDraftBtnEl.addEventListener("click", () => {
			void this.translateFromDraft();
		});

		this.clearDraftBtnEl = draftActions.createEl("button", {
			cls: "fc-btn fc-btn-sm",
			text: "Clear",
			attr: { type: "button", title: "Clear source (Mod+N)" },
		});
		this.clearDraftBtnEl.addEventListener("click", () => this.clearAndFocusSource());

		// 3. 3-Layer Secret Guard card
		this.guardCardEl = this.rootEl.createDiv({ cls: "fc-guard-card is-hidden" });
		const guardHeader = this.guardCardEl.createDiv({ cls: "fc-guard-header" });
		const guardIcon = guardHeader.createSpan({ cls: "fc-guard-icon" });
		setIcon(guardIcon, "shield-alert");
		guardHeader.createSpan({ cls: "fc-guard-title", text: "Clipboard Secret Guard" });
		this.guardReasonEl = this.guardCardEl.createDiv({ cls: "fc-guard-reason" });
		this.guardPreviewEl = this.guardCardEl.createEl("pre", { cls: "fc-guard-preview" });
		const guardActions = this.guardCardEl.createDiv({ cls: "fc-guard-actions" });
		const bypassBtn = guardActions.createEl("button", {
			cls: "fc-btn fc-btn-warning",
			text: "Translate Anyway",
			attr: { type: "button" },
		});
		bypassBtn.addEventListener("click", () => {
			const session = this.getSession();
			if (!session || this.refuseIfPaused()) return;
			this.host.store.startTranslation(
				session.sessionId,
				this.host.settings,
				this.host.getApiKeys(),
				undefined,
				true,
			);
		});
		const guardClearBtn = guardActions.createEl("button", {
			cls: "fc-btn",
			text: "Clear",
			attr: { type: "button" },
		});
		guardClearBtn.addEventListener("click", () => this.clearSensitiveSession());

		// 4. Result pane
		this.resultAreaEl = this.rootEl.createDiv({ cls: "fc-result-area" });
		this.bilingualSourceEl = this.resultAreaEl.createDiv({ cls: "fc-bilingual-source is-hidden" });
		this.bilingualSourceLangEl = this.bilingualSourceEl.createDiv({ cls: "fc-bilingual-label" });
		this.bilingualSourceTextEl = this.bilingualSourceEl.createDiv({ cls: "fc-bilingual-text" });

		this.reasoningDetailsEl = this.resultAreaEl.createEl("details", {
			cls: "fc-reasoning-block is-hidden",
		});
		this.reasoningDetailsEl.createEl("summary", { text: "Reasoning" });
		this.reasoningTextEl = this.reasoningDetailsEl.createEl("pre", { cls: "fc-reasoning-text" });

		this.emptyStateEl = this.resultAreaEl.createDiv({
			cls: "fc-empty-state",
			text: "Paste or type above to translate in this tab, or press Alt+A anywhere for a desktop floating card.",
		});

		this.markdownEl = this.resultAreaEl.createDiv({ cls: "fc-markdown-pane markdown-rendered" });
		this.bindMarkdownInteractions();
		this.streamingIndicatorEl = this.resultAreaEl.createDiv({
			cls: "fc-streaming-indicator is-hidden",
			text: "Streaming response…",
		});

		this.errorCardEl = this.resultAreaEl.createDiv({ cls: "fc-error-card is-hidden" });
		this.errorTextEl = this.errorCardEl.createDiv({ cls: "fc-error-text" });
		this.errorActionBtnEl = this.errorCardEl.createEl("button", {
			cls: "fc-btn fc-btn-sm",
			text: "Retry",
			attr: { type: "button" },
		});
		this.errorActionBtnEl.addEventListener("click", () => {
			const session = this.getSession();
			if (!session) return;
			if (session.errorIsConfig) {
				this.host.openPluginSettings("translation");
			} else if (!this.refuseIfPaused()) {
				this.host.store.startTranslation(
					session.sessionId,
					this.host.settings,
					this.host.getApiKeys(),
				);
			}
		});

		// 5. Footer bar
		const footerEl = this.rootEl.createDiv({ cls: "fc-footer" });
		const footerLeftEl = footerEl.createDiv({ cls: "fc-footer-left" });
		this.footerModelSelectEl = footerLeftEl.createEl("select", {
			cls: "fc-select fc-footer-model-select",
			attr: {
				"aria-label": "Select AI model",
				title: "Switch model from available model list",
			},
		});
		this.footerModelSelectEl.addEventListener("change", () => {
			const val = this.footerModelSelectEl.value;
			if (!val) return;
			const session = this.getSession();
			void this.host.setSelectedModel(val, {
				retranslateSessionId: session?.sessionId,
			});
		});

		this.footerRefreshModelsBtnEl = footerLeftEl.createEl("button", {
			cls: "fc-btn fc-btn-icon fc-btn-sm fc-model-refresh-btn",
			attr: {
				type: "button",
				title: "Refresh available model list",
				"aria-label": "Refresh available model list",
			},
		});
		setIcon(this.footerRefreshModelsBtnEl, "refresh-cw");
		this.footerRefreshModelsBtnEl.addEventListener("click", () => {
			void this.host.refreshAvailableModels({ force: true });
		});

		this.footerStatusEl = footerLeftEl.createDiv({ cls: "fc-footer-status", text: "Ready" });
		const footerActions = footerEl.createDiv({ cls: "fc-footer-actions" });

		this.speakBtnEl = footerActions.createEl("button", {
			cls: "fc-btn fc-icon-btn fc-btn-sm fc-speak-btn",
			text: "🔊",
			attr: { type: "button", title: "Read aloud (Sherpa / System TTS)", "aria-label": "Read aloud" },
		});
		this.speakBtnEl.addEventListener("click", () => {
			const session = this.getSession();
			if (!session || session.status === "gated") return;
			const text =
				session.translatedText.trim() ||
				session.sourceText.trim() ||
				session.inputDraft.trim();
			if (text) this.host.speakText(text);
		});

		this.stopOrRetryBtnEl = footerActions.createEl("button", {
			cls: "fc-btn fc-btn-sm",
			text: "Retry",
			attr: { type: "button" },
		});
		this.stopOrRetryBtnEl.addEventListener("click", () => {
			const session = this.getSession();
			if (!session) return;
			if (session.status === "streaming") {
				this.host.store.stopStream(session.sessionId);
			} else if (session.sourceText.trim() || session.visionImage) {
				if (this.refuseIfPaused()) return;
				this.host.store.startTranslation(
					session.sessionId,
					this.host.settings,
					this.host.getApiKeys(),
				);
			} else if (this.sourceTextareaEl.value.trim()) {
				void this.translateFromDraft();
			}
		});

		this.copyBtnEl = footerActions.createEl("button", {
			cls: "fc-btn fc-btn-sm",
			text: "Copy",
			attr: { type: "button", title: "Copy translation (Mod+Shift+C)" },
		});
		this.copyBtnEl.addEventListener("click", () => {
			void this.copyTranslation(false);
		});

		this.copyBilingualBtnEl = footerActions.createEl("button", {
			cls: "fc-btn fc-btn-sm",
			text: "Copy Bilingual",
			attr: { type: "button" },
		});
		this.copyBilingualBtnEl.addEventListener("click", () => {
			void this.copyTranslation(true);
		});

		this.saveVaultBtnEl = footerActions.createEl("button", {
			cls: "fc-btn fc-btn-sm",
			text: "Save",
			attr: { type: "button" },
		});
		this.saveVaultBtnEl.addEventListener("click", () => {
			const session = this.getSession();
			if (!session) return;
			void this.host.saveSessionToVault(session.sessionId);
		});

		this.updateSourceToggleLabel();
	}

	private updateSourceToggleLabel(): void {
		this.sourceToggleBtnEl.setText(this.sourceCollapsed ? "▸ Source" : "▾ Source");
	}

	private applySidebarFontScale(sessionOverride?: FloatingSession): void {
		if (!this.rootEl) return;
		const session = sessionOverride ?? this.getSession();
		const uiScale = Math.max(70, Math.min(200, session?.fontScalePct || 100));
		const textScale = clampTranslatedTextScalePct(
			this.host.settings.translationTextScalePct,
		);
		this.rootEl.style.setProperty(
			"--fc-font-scale",
			String(((uiScale / 100) * (textScale / 100)).toFixed(4)),
		);
	}

	private renderModelPicker(): void {
		if (!this.footerModelSelectEl || !this.footerRefreshModelsBtnEl) return;
		const active = this.host.settings.model.trim();
		const catalog = this.host.getModelCatalog();
		const sig = `${active}|${catalog.pending ? 1 : 0}|${catalog.updatedAt}|${catalog.models.length}`;

		if (sig !== this.lastModelPickerSig) {
			this.lastModelPickerSig = sig;
			const groups = groupModelsByProvider(catalog.models);
			const sel = this.footerModelSelectEl;
			const doc = sel.ownerDocument;
			sel.empty();

			const hasActive = Boolean(active && catalog.models.some((m) => m.id === active));
			if (!active) {
				const ph = doc.createElement("option");
				ph.value = "";
				ph.textContent = catalog.pending
					? "Scanning models…"
					: catalog.models.length > 0
						? `Select model (${catalog.models.length})…`
						: "No model selected";
				sel.appendChild(ph);
			} else if (!hasActive) {
				const customOpt = doc.createElement("option");
				customOpt.value = active;
				customOpt.textContent = active;
				sel.appendChild(customOpt);
			}

			const useGroups =
				groups.length > 1 || (groups.length === 1 && groups[0].provider !== "Other");
			for (const g of groups) {
				const container: HTMLElement = useGroups
					? (() => {
							const og = doc.createElement("optgroup");
							og.label = `${g.provider} (${g.models.length})`;
							sel.appendChild(og);
							return og;
						})()
					: sel;
				for (const m of g.models) {
					const opt = doc.createElement("option");
					opt.value = m.id;
					opt.textContent =
						m.displayName && m.displayName !== m.id
							? `${m.id} — ${m.displayName}`
							: m.id;
					container.appendChild(opt);
				}
			}
			sel.value = active || "";
		}

		this.footerModelSelectEl.disabled = catalog.pending && !active;
		this.footerRefreshModelsBtnEl.disabled = catalog.pending;
		this.footerRefreshModelsBtnEl.toggleClass("is-spinning", catalog.pending);
	}

	private renderTabBar(): void {
		if (!this.tabListEl) return;
		this.tabListEl.empty();

		const tabs = this.host.store
			.getSessionsBySurface("sidebar")
			.sort((a, b) => a.windowNumber - b.windowNumber);

		for (const tab of tabs) {
			const isActive = tab.sessionId === this.activeSessionId;
			const pill = this.tabListEl.createDiv({
				cls: `fc-tab-pill${isActive ? " is-active" : ""}${tab.status === "streaming" ? " is-streaming" : ""}`,
			});
			const labelBtn = pill.createEl("button", {
				cls: "fc-tab-label",
				text: formatTabTitle(tab),
				attr: { type: "button" },
			});
			labelBtn.addEventListener("click", () => {
				if (this.activeSessionId !== tab.sessionId) {
					this.activeSessionId = tab.sessionId;
					this.lastRenderedMarkdown = null;
					this.render();
				}
			});
			pill.addEventListener("auxclick", (ev) => {
				if (ev.button === 1) {
					ev.preventDefault();
					this.closeSidebarTab(tab.sessionId);
				}
			});

			const closeBtn = pill.createEl("button", {
				cls: "fc-tab-close",
				text: "×",
				attr: { type: "button", title: "Close tab" },
			});
			closeBtn.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.closeSidebarTab(tab.sessionId);
			});
		}
	}

	private render(): void {
		if (!this.rootEl) return;
		this.ensureActiveSidebarSession();
		this.renderTabBar();

		const session = this.getSession();
		if (!session) return;

		const scale = Math.max(70, Math.min(200, session.fontScalePct || 100));
		this.applySidebarFontScale(session);

		this.incognitoBadgeEl.toggleClass("is-hidden", !session.isIncognito);
		this.detectedLangEl.setText(
			session.visionImage && !session.sourceText.trim()
				? "Image"
				: session.detectedLang
					? getLanguageLabel(session.detectedLang)
					: "Auto",
		);
		if (session.targetLang && this.targetLangSelectEl.value !== session.targetLang) {
			if (
				!Array.from(this.targetLangSelectEl.options).some((o) => o.value === session.targetLang)
			) {
				this.targetLangSelectEl.createEl("option", {
					value: session.targetLang,
					text: getLanguageLabel(session.targetLang),
				});
			}
			this.targetLangSelectEl.value = session.targetLang;
		}
		this.kindBadgeEl.setText(formatSourceKindLabel(session));
		this.bilingualBtnEl.toggleClass("is-active", session.bilingualView);

		const isGated = session.status === "gated";
		this.sourceTextareaEl.placeholder = isGated
			? "Protected clipboard content hidden — use Translate Anyway below or type new text"
			: "Paste or type text to translate… (Ctrl+Enter to translate)";
		const displaySource = session.hasDraftOverride
			? session.inputDraft
			: isGated
				? ""
				: session.sourceText;
		const switchedTab = this.lastRenderedSessionId !== session.sessionId;
		const activeDoc = this.sourceTextareaEl.ownerDocument;
		const isEditing = activeDoc.activeElement === this.sourceTextareaEl;
		if ((!isEditing || switchedTab) && this.sourceTextareaEl.value !== displaySource) {
			this.sourceTextareaEl.value = displaySource;
		}
		this.sourceCountEl.setText(
			isGated && !session.hasDraftOverride ? "Protected" : `${displaySource.length} chars`,
		);

		this.guardCardEl.toggleClass("is-hidden", !isGated);
		if (isGated) {
			this.guardReasonEl.setText(
				session.secretGuard?.reason ||
					"Potential secret or restricted clipboard source detected.",
			);
			this.guardPreviewEl.setText(session.secretGuard?.maskedPreview || "(masked)");
		}

		const showBilingual = session.bilingualView && Boolean(session.sourceText.trim()) && !isGated;
		this.bilingualSourceEl.toggleClass("is-hidden", !showBilingual);
		if (showBilingual) {
			const srcLang = session.detectedLang ? getLanguageLabel(session.detectedLang) : "Source";
			this.bilingualSourceLangEl.setText(srcLang);
			this.bilingualSourceTextEl.setText(session.sourceText);
		}

		const hasReasoning = Boolean(session.reasoningText.trim()) && !isGated;
		this.reasoningDetailsEl.toggleClass("is-hidden", !hasReasoning);
		if (hasReasoning) {
			this.reasoningTextEl.setText(session.reasoningText);
		}

		const isError =
			session.status === "error" ||
			(Boolean(session.errorMessage) && session.status !== "streaming");
		this.errorCardEl.toggleClass("is-hidden", !isError || isGated);
		if (isError && !isGated) {
			this.errorTextEl.setText(session.errorMessage || "Translation failed.");
			this.errorActionBtnEl.setText(session.errorIsConfig ? "Open Settings" : "Retry");
		}

		const markdown = isGated ? "" : session.translatedText;
		const showEmpty = !isGated && !markdown && session.status !== "streaming" && !isError;
		this.emptyStateEl.toggleClass("is-hidden", !showEmpty);
		this.streamingIndicatorEl.toggleClass("is-hidden", session.status !== "streaming");

		this.lastRenderedSessionId = session.sessionId;
		this.scheduleMarkdownRender(markdown, session.status === "streaming");

		this.renderModelPicker();
		const zoomLabel = scale !== 100 ? ` · ${scale}%` : "";
		this.footerStatusEl.setText(`${formatStatusLabel(session)}${zoomLabel}`);

		const isStreaming = session.status === "streaming";
		this.stopOrRetryBtnEl.setText(isStreaming ? "Stop" : "Retry");
		this.stopOrRetryBtnEl.disabled =
			!isStreaming &&
			!session.sourceText.trim() &&
			!session.inputDraft.trim() &&
			!session.visionImage;

		const hasOutput = Boolean(session.translatedText.trim());
		this.speakBtnEl.disabled =
			isGated || (!hasOutput && !session.sourceText.trim() && !session.inputDraft.trim());
		this.copyBtnEl.disabled = !hasOutput;
		this.copyBilingualBtnEl.disabled = !hasOutput || !session.sourceText.trim();
		this.saveVaultBtnEl.disabled = !hasOutput || session.isIncognito;
		this.saveVaultBtnEl.title = session.isIncognito
			? "Disabled in Incognito tab"
			: "Save translation note to Vault";
	}

	private scheduleMarkdownRender(markdown: string, isStreaming: boolean): void {
		if (this.lastRenderedMarkdown === markdown) {
			if (!isStreaming && this.renderTimer !== null) {
				window.clearTimeout(this.renderTimer);
				this.renderTimer = null;
			}
			return;
		}

		if (!isStreaming) {
			if (this.renderTimer !== null) {
				window.clearTimeout(this.renderTimer);
				this.renderTimer = null;
			}
			void this.renderMarkdownNow(markdown);
			return;
		}

		const elapsed = Date.now() - this.lastRenderAt;
		if (elapsed >= STREAM_RENDER_THROTTLE_MS) {
			if (this.renderTimer !== null) {
				window.clearTimeout(this.renderTimer);
				this.renderTimer = null;
			}
			void this.renderMarkdownNow(markdown);
			return;
		}

		if (this.renderTimer === null) {
			const delay = Math.max(10, STREAM_RENDER_THROTTLE_MS - elapsed);
			this.renderTimer = window.setTimeout(() => {
				this.renderTimer = null;
				const currentSession = this.getSession();
				if (!currentSession || currentSession.status === "gated") return;
				void this.renderMarkdownNow(currentSession.translatedText);
			}, delay);
		}
	}

	private disposeRenderComponent(): void {
		if (this.renderComp) {
			this.renderComp.unload();
			this.renderComp = null;
		}
	}

	private async renderMarkdownNow(markdown: string): Promise<void> {
		const seq = ++this.renderSeq;
		this.lastRenderedMarkdown = markdown;
		this.lastRenderAt = Date.now();

		if (!markdown) {
			this.disposeRenderComponent();
			this.markdownEl.empty();
			return;
		}

		const comp = new Component();
		comp.load();
		const stagingEl = this.markdownEl.ownerDocument.createElement("div");
		try {
			const safeMd = neutralizeUnsafeRawHtmlInMarkdown(markdown);
			await MarkdownRenderer.render(this.app, safeMd, stagingEl, "", comp);
			sanitizeRenderedDomInPlace(stagingEl);
		} catch {
			stagingEl.textContent = markdown;
		}

		if (seq !== this.renderSeq) {
			comp.unload();
			return;
		}

		this.disposeRenderComponent();
		this.renderComp = comp;
		this.markdownEl.empty();
		while (stagingEl.firstChild) {
			this.markdownEl.appendChild(stagingEl.firstChild);
		}
		this.enhanceRenderedMarkdownDom();
	}

	private extractPreCodeText(preEl: HTMLElement): string {
		const codeEl = preEl.querySelector("code");
		if (codeEl) {
			return (codeEl.textContent ?? "").replace(/\n$/, "");
		}
		let raw = "";
		for (const node of Array.from(preEl.childNodes)) {
			if (
				node.nodeType === 1 &&
				(node as HTMLElement).classList?.contains("fc-code-copy-btn")
			) {
				continue;
			}
			raw += node.textContent ?? "";
		}
		return raw.replace(/\n$/, "");
	}

	private enhanceRenderedMarkdownDom(): void {
		const doc = this.markdownEl.ownerDocument;
		for (const pre of Array.from(this.markdownEl.querySelectorAll("pre"))) {
			for (const existingBtn of Array.from(
				pre.querySelectorAll(".copy-code-button, .fc-code-copy-btn"),
			)) {
				existingBtn.remove();
			}
			const btn = doc.createElement("button");
			btn.type = "button";
			btn.className = "fc-code-copy-btn";
			btn.textContent = "Copy";
			btn.title = "Copy code block";
			pre.appendChild(btn);
		}
		for (const table of Array.from(this.markdownEl.querySelectorAll("table"))) {
			if (!table.parentElement?.classList.contains("fc-table-wrap")) {
				const wrap = doc.createElement("div");
				wrap.className = "fc-table-wrap";
				table.parentNode?.insertBefore(wrap, table);
				wrap.appendChild(table);
			}
			const rows = Array.from(table.querySelectorAll("tr"));
			if (rows.length > 0) {
				const colCount = rows[0].children.length;
				table.classList.toggle("is-wide-table", colCount >= 4);
				for (let col = 0; col < colCount; col++) {
					let maxLen = 0;
					for (const tr of rows) {
						const cell = tr.children[col];
						if (!cell) continue;
						const len = (cell.textContent ?? "").trim().length;
						if (len > maxLen) maxLen = len;
					}
					const cls =
						col === 0 && maxLen <= 4
							? "is-col-index"
							: maxLen > 0 && maxLen <= (col === 1 ? 60 : 42)
								? "is-col-compact"
								: "";
					if (cls) {
						for (const tr of rows) {
							tr.children[col]?.classList.add(cls);
						}
					}
				}
			}
		}
		for (const anchor of Array.from(this.markdownEl.querySelectorAll("a[href]"))) {
			const href = (anchor.getAttribute("href") ?? "").trim();
			if (/^file:\/\//i.test(href)) {
				anchor.classList.add("fc-file-link");
				anchor.setAttribute("title", "Left-click: Copy file link");
			} else {
				anchor.setAttribute("title", "Left-click: Copy URL · Ctrl+Click: Open in browser");
			}
		}
	}

	private bindMarkdownInteractions(): void {
		this.markdownEl.addEventListener(
			"click",
			(ev: MouseEvent) => {
				const target = ev.target instanceof Element ? ev.target : null;
				if (!target) return;

				const copyBtn = target.closest(".fc-code-copy-btn") as HTMLButtonElement | null;
				if (copyBtn) {
					ev.preventDefault();
					ev.stopPropagation();
					ev.stopImmediatePropagation();
					const pre = copyBtn.closest("pre");
					const codeText = pre ? this.extractPreCodeText(pre) : "";
					if (!codeText) return;
					void this.host.writeClipboardText(codeText).then(
						() => {
							new Notice("Copied code block.");
							copyBtn.textContent = "Copied!";
							copyBtn.classList.add("is-copied");
							window.setTimeout(() => {
								if (copyBtn.isConnected) {
									copyBtn.textContent = "Copy";
									copyBtn.classList.remove("is-copied");
								}
							}, 1400);
						},
						(err) => {
							new Notice(
								`Failed to copy: ${err instanceof Error ? err.message : String(err)}`,
							);
						},
					);
					return;
				}

				const anchor = target.closest("a") as HTMLAnchorElement | null;
				if (anchor) {
					const href = (anchor.getAttribute("href") ?? "").trim();
					if (!href) return;
					ev.preventDefault();
					ev.stopPropagation();
					ev.stopImmediatePropagation();
					const isFileLink = /^file:\/\//i.test(href);
					if ((ev.ctrlKey || ev.metaKey) && !isFileLink) {
						void this.host.openExternalUrl(href);
					} else {
						void this.host.writeClipboardText(href).then(
							() => new Notice(isFileLink ? "Copied file link." : "Copied URL."),
							(err) =>
								new Notice(
									`Failed to copy URL: ${err instanceof Error ? err.message : String(err)}`,
								),
						);
					}
				}
			},
			{ capture: true },
		);

		this.markdownEl.addEventListener(
			"auxclick",
			(ev: MouseEvent) => {
				const target = ev.target instanceof Element ? ev.target : null;
				if (target?.closest("a")) {
					ev.preventDefault();
					ev.stopPropagation();
					ev.stopImmediatePropagation();
				}
			},
			{ capture: true },
		);
	}

	private clearAndFocusSource(): void {
		const session = this.getSession();
		if (session) {
			if (session.status === "streaming") {
				this.host.store.stopStream(session.sessionId);
			}
			this.host.store.patchSession(session.sessionId, {
				dedupKey: null,
				detectedLang: "unknown",
				inputDraft: "",
				hasDraftOverride: false,
				clipboardExcludedByOs: false,
				hasRichFormat: false,
				sourceText: "",
				translatedText: "",
				reasoningText: "",
				isTruncated: false,
				errorMessage: "",
				errorIsConfig: false,
				secretGuard: null,
				actionMode: "translate",
				visionImage: undefined,
				visionExplicitTarget: undefined,
				status: "idle",
			});
		}
		if (this.sourceCollapsed) {
			this.sourceCollapsed = false;
			this.sourceDrawerEl.removeClass("is-collapsed");
			this.updateSourceToggleLabel();
		}
		this.sourceTextareaEl.value = "";
		this.sourceTextareaEl.focus();
	}

	private clearSensitiveSession(): void {
		const session = this.getSession();
		if (!session) return;
		this.host.store.patchSession(session.sessionId, {
			dedupKey: null,
			detectedLang: "unknown",
			inputDraft: "",
			hasDraftOverride: false,
			clipboardExcludedByOs: false,
			hasRichFormat: false,
			sourceText: "",
			translatedText: "",
			reasoningText: "",
			isTruncated: false,
			errorMessage: "",
			errorIsConfig: false,
			secretGuard: null,
			actionMode: "translate",
			visionImage: undefined,
			visionExplicitTarget: undefined,
			status: "idle",
		});
		this.sourceTextareaEl.value = "";
	}

	private toggleBilingual(): void {
		const session = this.getSession();
		if (!session) return;
		this.host.store.patchSession(session.sessionId, {
			bilingualView: !session.bilingualView,
		});
	}

	private adjustFontScale(delta: number): void {
		const session = this.getSession();
		if (!session) return;
		this.setFontScale((session.fontScalePct || 100) + delta);
	}

	private setFontScale(nextPct: number): void {
		const session = this.getSession();
		if (!session) return;
		const clamped = Math.max(70, Math.min(200, nextPct));
		this.host.store.patchSession(session.sessionId, { fontScalePct: clamped });
	}

	private refuseIfPaused(): boolean {
		if (!isFloatingTranslationPaused(this.host.settings)) {
			return false;
		}
		new Notice("划词助手当前已暂停，请先开启后再使用。");
		return true;
	}

	private onTargetLangChange(): void {
		const session = this.getSession();
		if (!session) return;
		const nextTarget = this.targetLangSelectEl.value;
		if (!nextTarget || nextTarget === session.targetLang) return;
		if (
			!this.host.store.changeTargetLanguageAndRetranslate(
				session.sessionId,
				nextTarget,
				this.host.settings,
				this.host.getApiKeys(),
			)
		) {
			this.targetLangSelectEl.value = session.targetLang;
			this.refuseIfPaused();
		}
	}

	private onSwapLanguages(): void {
		const session = this.getSession();
		if (!session) return;
		if (
			!this.host.store.swapLanguagesAndRetranslate(
				session.sessionId,
				this.host.settings,
				this.host.getApiKeys(),
			)
		) {
			this.refuseIfPaused();
		}
	}

	private async translateFromDraft(): Promise<void> {
		const session = this.getSession();
		if (!session || this.refuseIfPaused()) return;
		const rawInput = session.hasDraftOverride
			? this.sourceTextareaEl.value
			: session.status === "gated"
				? session.sourceText
				: this.sourceTextareaEl.value;
		const text = rawInput.trim();
		if (!text) {
			new Notice("Enter or paste text to translate.");
			return;
		}
		const matchesOriginalSource = text === session.sourceText.trim();
		const preserveExcluded = matchesOriginalSource ? session.clipboardExcludedByOs : false;
		const preserveRich = matchesOriginalSource ? session.hasRichFormat : false;
		const { snapshot, guard } = this.host.store.buildSnapshot(
			rawInput,
			this.host.settings,
			preserveExcluded,
			preserveRich,
		);
		if (
			!this.host.store.replaceSourceAndTranslate(
				session.sessionId,
				snapshot,
				guard,
				this.host.settings,
				this.host.getApiKeys(),
			)
		) {
			this.refuseIfPaused();
		}
	}

	private async pasteAndTranslate(): Promise<void> {
		const session = this.getSession();
		if (!session || this.refuseIfPaused()) return;
		const { text, hasRichFormat, clipboardExcludedByOs } = await this.host.readClipboardText();
		if (this.refuseIfPaused()) return;
		if (!text.trim()) {
			new Notice("Clipboard is empty.");
			return;
		}
		const { snapshot, guard } = this.host.store.buildSnapshot(
			text,
			this.host.settings,
			clipboardExcludedByOs,
			hasRichFormat,
		);
		if (
			!this.host.store.replaceSourceAndTranslate(
				session.sessionId,
				snapshot,
				guard,
				this.host.settings,
				this.host.getApiKeys(),
			)
		) {
			this.refuseIfPaused();
		}
	}

	private async copyTranslation(bilingual: boolean): Promise<void> {
		const session = this.getSession();
		if (!session || !session.translatedText.trim()) return;
		const payload = bilingual
			? `${session.sourceText.trim()}\n\n${session.translatedText.trim()}`
			: session.translatedText.trim();
		try {
			await this.host.writeClipboardText(payload);
			new Notice(bilingual ? "Copied bilingual text." : "Copied translation.");
		} catch (err) {
			new Notice(`Failed to copy: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
}
