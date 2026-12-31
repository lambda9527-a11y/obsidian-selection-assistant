import type { App } from "obsidian";
import { detectLanguage } from "./detect.ts";
import { getLanguage, QUICK_CARD_LANGUAGES } from "./languages.ts";
import { readObsidianSelection, type ObsidianSelectionTargetSnapshot } from "./obsidian-bridge.ts";
import { MAX_VISIBLE_TOOLBAR_BUTTONS } from "./policy.ts";
import {
	BUILTIN_TOOLBAR_META,
	IN_APP_EXCLUDED_BUTTONS,
	MAX_SELECT_ALL_VISIBLE_BUTTONS,
	SELECT_ALL_PRIMARY_BUTTONS,
	clampDraggedPosition,
	clampHoverPillPosition,
	clampOverlayPosition,
	computeImageScaleDimensions,
	getBuiltInToolbarButtons,
	getCardModeTitle,
	getCardResultNoun,
	getSelectAllBuiltInToolbarButtons,
	isInAppToolbarButton,
	isPureModifierKey,
	isSelectAllKeyEvent,
	mapTtsRateToSpeechRate,
	mapTtsVolumeToSpeechVolume,
	parseInlineMarkdown,
	parseMarkdownCardBlocks,
	pickWebSpeechLang,
	resolveBuiltInHoverSubAction,
	resolveInAppSkinCssVars,
	splitCollapsibleButtons,
	stripMarkdownForSpeech,
	type AnchorBox,
	type BuiltInToolbarButtonId,
	type ImageScaleDimensions,
	type InAppCardErrorAction,
	type InAppSettingsTabTarget,
	type InAppSpeechTarget,
	type InlineSegment,
	type MarkdownBlock,
	type Point2D,
	type SizeBox,
} from "./in-app-overlay-utils.ts";
import type { CardActionMode, SelectionAssistantSettings } from "./types.ts";

export {
	BUILTIN_TOOLBAR_META,
	IN_APP_EXCLUDED_BUTTONS,
	MAX_SELECT_ALL_VISIBLE_BUTTONS,
	SELECT_ALL_PRIMARY_BUTTONS,
	clampDraggedPosition,
	clampHoverPillPosition,
	clampOverlayPosition,
	computeImageScaleDimensions,
	getBuiltInToolbarButtons,
	getCardModeTitle,
	getCardResultNoun,
	getSelectAllBuiltInToolbarButtons,
	isInAppToolbarButton,
	isPureModifierKey,
	isSelectAllKeyEvent,
	mapTtsRateToSpeechRate,
	mapTtsVolumeToSpeechVolume,
	parseInlineMarkdown,
	parseMarkdownCardBlocks,
	pickWebSpeechLang,
	resolveBuiltInHoverSubAction,
	resolveInAppSkinCssVars,
	splitCollapsibleButtons,
	stripMarkdownForSpeech,
	type AnchorBox,
	type BuiltInToolbarButtonId,
	type ImageScaleDimensions,
	type InAppCardErrorAction,
	type InAppSettingsTabTarget,
	type InAppSpeechTarget,
	type InlineSegment,
	type MarkdownBlock,
	type Point2D,
	type SizeBox,
};

export interface InAppSpeechState {
	speaking: boolean;
	target: InAppSpeechTarget | null;
}

export interface InAppSpeechControllerCallbacks {
	onStateChange?: (state: InAppSpeechState) => void;
	onError?: (message: string) => void;
}

export interface InAppOverlayHost {
	app: App;
	getSettings: () => SelectionAssistantSettings;
	isDarkTheme: () => boolean;
	isYieldedToCompanion: () => boolean;
	onStartAiAction: (req: {
		mode: CardActionMode;
		text: string;
		editable: boolean;
		targetLangCode?: string;
		targetSnapshot?: ObsidianSelectionTargetSnapshot;
	}) => void;
	onRetry: () => void;
	onRetranslate: (targetLangCode: string) => void;
	onOpenSettings: (tab: InAppSettingsTabTarget) => void;
	onCancelAiAction: () => void;
	onReplaceText: (text: string) => { ok: boolean; reason: string };
	onDiagnostic: (event: string, reason: string) => void;
	onPinToFloatingCard?: (info: {
		sourceText: string;
		translatedText: string;
		targetLangCode: string;
		mode: CardActionMode;
		isImage: boolean;
		isStreaming: boolean;
		isComplete: boolean;
		isTruncated: boolean;
	}) => boolean | void;
}

export interface BeginCardStreamInfo {
	mode: CardActionMode;
	sourceText: string;
	sourceLangCode: string | null;
	targetLangCode: string;
	targetLangLabel: string;
	editable: boolean;
	isImage?: boolean;
	targetWindow?: Window;
}

interface ManagedTimer {
	win: Window;
	id: number;
}

interface WindowWithSpeech extends Window {
	SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
}

interface PointerDownRecord {
	x: number;
	y: number;
	button: number;
	startedInsideOverlay: boolean;
}

const SELECTION_PROBE_DELAY_MS = 30;
const SELECT_ALL_PROBE_DELAY_MS = 65;
const MAX_SELECT_ALL_ANCHOR_HEIGHT = 44;
const SELECTION_DRAG_THRESHOLD_PX = 4;
const PILL_BUTTON_DRAG_THRESHOLD_PX = 6;
const PILL_GRIP_DRAG_THRESHOLD_PX = 2;
const PILL_COPY_FEEDBACK_MS = 500;
const CARD_COPY_FEEDBACK_MS = 900;
const SPEAK_MENU_LEAVE_DEBOUNCE_MS = 150;
const HOVER_OPEN_DELAY_MS = 120;
const HOVER_CLOSE_DELAY_MS = 120;
const RETRY_WATCHDOG_MS = 3000;

function clearManagedTimer(timer: ManagedTimer | null): null {
	if (timer) {
		timer.win.clearTimeout(timer.id);
	}
	return null;
}

function asEventNode(target: EventTarget | null): Node | null {
	if (target !== null && typeof target === "object" && "nodeType" in target) {
		return target as Node;
	}
	return null;
}

function asHtmlElement(node: Node | null): HTMLElement | null {
	if (!node) return null;
	if (node.nodeType === 1) return node as HTMLElement;
	return node.parentElement;
}

function isCardActionMode(id: BuiltInToolbarButtonId): id is CardActionMode {
	return id === "translate" || id === "explain" || id === "summary" || id === "optimize_prompt";
}

function getCardRunningStatus(mode: CardActionMode): string {
	switch (mode) {
		case "translate":
			return "翻译中…";
		case "explain":
			return "解释中…";
		case "summary":
			return "总结中…";
		case "optimize_prompt":
			return "优化中…";
	}
}

function getCardTruncatedStatus(mode: CardActionMode): string {
	switch (mode) {
		case "translate":
			return "译文被截断";
		case "explain":
			return "解释被截断";
		case "summary":
			return "总结被截断";
		case "optimize_prompt":
			return "结果被截断";
	}
}

function appendInlineMarkdownSegments(parent: HTMLElement, segments: readonly InlineSegment[]): void {
	for (const seg of segments) {
		if (!seg.text) continue;
		if (seg.kind === "bold") {
			parent.createEl("strong", { cls: "sa-md-bold", text: seg.text });
		} else if (seg.kind === "code") {
			parent.createEl("code", { cls: "sa-md-code", text: seg.text });
		} else {
			parent.createSpan({ text: seg.text });
		}
	}
}

function renderMarkdownCardBody(containerEl: HTMLElement, markdown: string): void {
	containerEl.empty();
	const blocks = parseMarkdownCardBlocks(markdown);
	let prevKind: MarkdownBlock["kind"] | null = null;

	for (const block of blocks) {
		if (block.kind === "blank") {
			if (prevKind !== null && prevKind !== "blank") {
				containerEl.createDiv({ cls: "sa-md-spacer" });
			}
			prevKind = "blank";
			continue;
		}

		if (block.kind === "heading") {
			const headingEl = containerEl.createDiv({ cls: "sa-md-heading" });
			appendInlineMarkdownSegments(headingEl, block.segments);
		} else if (block.kind === "bullet" || block.kind === "sub-bullet") {
			const isSub = block.kind === "sub-bullet";
			const cls = isSub
				? "sa-md-sub-bullet"
				: prevKind === "paragraph"
					? "sa-md-bullet is-after-lead"
					: "sa-md-bullet";
			const row = containerEl.createDiv({ cls });
			row.createSpan({
				cls: "sa-md-bullet-marker",
				text: isSub ? "◦" : "•",
				attr: { "aria-hidden": "true" },
			});
			const contentEl = row.createSpan({ cls: "sa-md-bullet-content" });
			appendInlineMarkdownSegments(contentEl, block.segments);
		} else {
			const paraEl = containerEl.createDiv({ cls: "sa-md-p" });
			appendInlineMarkdownSegments(paraEl, block.segments);
		}

		prevKind = block.kind;
	}
}

function getDefaultActiveWindow(): Window {
	if (typeof activeWindow !== "undefined" && activeWindow.document) {
		return activeWindow;
	}
	return window;
}

function isInteractiveHeaderControl(target: EventTarget | null): boolean {
	const el = asHtmlElement(asEventNode(target));
	return Boolean(el && el.closest("button, select, option, input, textarea, a"));
}

async function writeClipboardText(win: Window, text: string): Promise<boolean> {
	try {
		if (!win.navigator?.clipboard?.writeText) return false;
		await win.navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}

function pickBestSpeechVoice(
	voices: SpeechSynthesisVoice[],
	langTag: string,
	preferredVoiceName?: string,
): SpeechSynthesisVoice | null {
	if (voices.length === 0) return null;
	const cleanPref = preferredVoiceName?.trim();
	if (cleanPref && cleanPref.toLowerCase() !== "auto") {
		const exact = voices.find((v) => v.name === cleanPref);
		if (exact) return exact;
		const prefLower = cleanPref.toLowerCase();
		const fuzzy = voices.find((v) => v.name.toLowerCase().includes(prefLower));
		if (fuzzy) return fuzzy;
	}
	if (!langTag) return null;
	const targetLower = langTag.toLowerCase();
	const exactLang = voices.find((v) => v.lang.toLowerCase() === targetLower);
	if (exactLang) return exactLang;
	const primary = targetLower.split("-")[0];
	return voices.find((v) => v.lang.toLowerCase().startsWith(`${primary}-`) || v.lang.toLowerCase() === primary) ?? null;
}

/**
 * Mutually-exclusive Web Speech API controller for cross-platform in-Obsidian read-aloud.
 */
export class InAppSpeechController {
	private readonly callbacks: InAppSpeechControllerCallbacks;
	private activeWin: Window | null = null;
	private activeUtterance: SpeechSynthesisUtterance | null = null;
	private speaking = false;
	private currentTarget: InAppSpeechTarget | null = null;
	private generation = 0;

	constructor(callbacks: InAppSpeechControllerCallbacks = {}) {
		this.callbacks = callbacks;
	}

	speak(
		win: Window,
		text: string,
		target: InAppSpeechTarget,
		langHint: string | null,
		rate: number,
		volume: number,
		preferredVoiceName?: string,
	): boolean {
		const cleanText = text.trim();
		if (!cleanText) {
			this.callbacks.onError?.("没有可朗读的文本内容。");
			return false;
		}

		const synth = win.speechSynthesis;
		const speechWin = win as WindowWithSpeech;
		const UtteranceCtor =
			speechWin.SpeechSynthesisUtterance ??
			(typeof SpeechSynthesisUtterance !== "undefined" ? SpeechSynthesisUtterance : undefined);
		if (!synth || !UtteranceCtor) {
			this.callbacks.onError?.("当前环境不支持 Web Speech 语音朗读。");
			return false;
		}

		// Strictly mutually exclusive: cancel any active speech before starting a new utterance.
		this.stop();
		try {
			synth.cancel();
		} catch {
			// Ignore synth cancel errors on idle engines.
		}

		this.generation += 1;
		const gen = this.generation;

		const utterance = new UtteranceCtor(cleanText);
		utterance.rate = mapTtsRateToSpeechRate(rate);
		utterance.volume = mapTtsVolumeToSpeechVolume(volume);

		const langTag = pickWebSpeechLang(langHint);
		if (langTag) {
			utterance.lang = langTag;
		}

		try {
			const voices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
			const matchedVoice = pickBestSpeechVoice(voices, langTag, preferredVoiceName);
			if (matchedVoice) {
				utterance.voice = matchedVoice;
			}
		} catch {
			// Fall back to default OS voice when voice enumeration is unavailable.
		}

		utterance.onend = () => {
			if (this.generation !== gen) return;
			this.activeUtterance = null;
			this.activeWin = null;
			this.speaking = false;
			this.currentTarget = null;
			this.emitState();
		};

		utterance.onerror = (ev) => {
			if (this.generation !== gen) return;
			this.activeUtterance = null;
			this.activeWin = null;
			this.speaking = false;
			this.currentTarget = null;
			this.emitState();
			if (ev.error !== "canceled" && ev.error !== "interrupted") {
				this.callbacks.onError?.(`朗读失败：${ev.error || "unknown"}`);
			}
		};

		this.activeWin = win;
		this.activeUtterance = utterance;
		this.speaking = true;
		this.currentTarget = target;
		this.emitState();

		try {
			synth.speak(utterance);
			return true;
		} catch (err) {
			this.activeUtterance = null;
			this.activeWin = null;
			this.speaking = false;
			this.currentTarget = null;
			this.emitState();
			const detail = err instanceof Error ? err.message : String(err);
			this.callbacks.onError?.(`朗读启动失败：${detail}`);
			return false;
		}
	}

	stop(): void {
		this.generation += 1;
		const wasActive = this.speaking || this.currentTarget !== null;
		const win = this.activeWin;
		if (this.activeUtterance) {
			this.activeUtterance.onend = null;
			this.activeUtterance.onerror = null;
			this.activeUtterance = null;
		}
		this.activeWin = null;
		this.speaking = false;
		this.currentTarget = null;

		if (win?.speechSynthesis) {
			try {
				win.speechSynthesis.cancel();
			} catch {
				// Ignore cancellation errors during teardown.
			}
		}

		if (wasActive) {
			this.emitState();
		}
	}

	stopIfWindow(win: Window): void {
		if (this.activeWin === win) {
			this.stop();
		}
	}

	isSpeaking(target?: InAppSpeechTarget): boolean {
		if (!this.speaking) return false;
		if (target === undefined) return true;
		return this.currentTarget === target;
	}

	private emitState(): void {
		this.callbacks.onStateChange?.({
			speaking: this.speaking,
			target: this.currentTarget,
		});
	}
}

/**
 * Zero-binary, cross-platform in-Obsidian floating selection toolbar,
 * streaming AI result card, and Web Speech TTS overlay manager.
 */
export class InAppOverlayManager {
	private readonly host: InAppOverlayHost;
	private readonly speech: InAppSpeechController;
	private readonly attachedWindows = new Map<Window, () => void>();
	private readonly pointerState = new Map<Window, PointerDownRecord>();

	private activeOverlayWin: Window | null = null;

	// Floating toolbar DOM refs
	private pillEl: HTMLDivElement | null = null;
	private pillPrimaryEl: HTMLDivElement | null = null;
	private pillOverflowEl: HTMLDivElement | null = null;
	private pillMoreBtnEl: HTMLButtonElement | null = null;
	private readonly pillActionButtons = new Map<BuiltInToolbarButtonId, HTMLButtonElement>();
	private pillPrimaryIds: BuiltInToolbarButtonId[] = [];
	private pillVisible = false;
	private pillExpanded = false;
	private pillDragging = false;
	private pillPreviewMode = false;
	private pillDisplayMode: "standard" | "select_all" = "standard";
	private pendingProbeMode: "standard" | "select_all" = "standard";
	private pillPos: Point2D = { x: 0, y: 0 };
	private suppressNextPillClick = false;

	// 90%-size floating hover sub-action pill DOM refs & state
	private hoverPillEl: HTMLDivElement | null = null;
	private hoverPillBtnEl: HTMLButtonElement | null = null;
	private hoverPillVisible = false;
	private hoverActiveHostId: BuiltInToolbarButtonId | null = null;
	private hoverActiveSubId: BuiltInToolbarButtonId | null = null;
	private hoverPendingHostId: BuiltInToolbarButtonId | null = null;
	private hoverPinnedForSpeaking = false;
	private hoverPinnedForCopyToast = false;
	private hoverCopyHostId: BuiltInToolbarButtonId | null = null;
	private hoverCorridorCleanup: (() => void) | null = null;

	// Streaming AI result card DOM refs
	private cardEl: HTMLDivElement | null = null;
	private cardTitleEl: HTMLSpanElement | null = null;
	private cardHeaderStatusEl: HTMLSpanElement | null = null;
	private cardLangSelectEl: HTMLSelectElement | null = null;
	private cardBodyEl: HTMLDivElement | null = null;
	private cardStatusEl: HTMLDivElement | null = null;
	private cardStatusTextEl: HTMLSpanElement | null = null;
	private cardTextEl: HTMLDivElement | null = null;
	private cardErrorEl: HTMLDivElement | null = null;
	private cardNoteEl: HTMLDivElement | null = null;
	private cardCopyBtnEl: HTMLButtonElement | null = null;
	private cardReplaceBtnEl: HTMLButtonElement | null = null;
	private cardSpeakWrapEl: HTMLDivElement | null = null;
	private cardSpeakBtnEl: HTMLButtonElement | null = null;
	private cardSpeakMenuEl: HTMLDivElement | null = null;
	private cardSpeakSourceItemEl: HTMLButtonElement | null = null;
	private cardSpeakTransItemEl: HTMLButtonElement | null = null;
	private cardErrorActionBtnEl: HTMLButtonElement | null = null;

	// Streaming card runtime state (volatile RAM only; wiped on dismissAll / destroy)
	private cardVisible = false;
	private cardHasManualPos = false;
	private cardPos: Point2D = { x: 0, y: 0 };
	private cardState: "idle" | "streaming" | "done" | "error" = "idle";
	private cardTruncated = false;
	private cardMode: CardActionMode = "translate";
	private cardEditable = false;
	private cardIsImage = false;
	private cardErrorAction: InAppCardErrorAction = "none";
	private cardErrorSettingsTab: InAppSettingsTabTarget = "translation";
	private retryPending = false;
	private sourceText = "";
	private resultText = "";
	private sourceLangCode: string | null = null;
	private targetLangCode = "";

	private lastAnchor: AnchorBox | null = null;
	private savedFocusEl: HTMLElement | null = null;
	private savedEditableRange: Range | null = null;
	private activeDragCleanup: (() => void) | null = null;

	// Managed timers (always owned by a Window, never bare setTimeout)
	private probeTimer: ManagedTimer | null = null;
	private pillCopyTimer: ManagedTimer | null = null;
	private cardCopyTimer: ManagedTimer | null = null;
	private speakMenuHideTimer: ManagedTimer | null = null;
	private clickSuppressTimer: ManagedTimer | null = null;
	private hoverOpenTimer: ManagedTimer | null = null;
	private hoverCloseTimer: ManagedTimer | null = null;
	private retryWatchdogTimer: ManagedTimer | null = null;

	constructor(host: InAppOverlayHost) {
		this.host = host;
		this.speech = new InAppSpeechController({
			onStateChange: () => {
				this.syncSpeechButtonStates();
			},
			onError: (message) => {
				this.host.onDiagnostic("inapp_tts_error", message);
				if (this.cardVisible && this.cardErrorEl) {
					this.cardErrorEl.setText(message);
					this.cardErrorEl.removeClass("is-hidden");
				}
			},
		});
	}

	attachWindow(win: Window): () => void {
		const existing = this.attachedWindows.get(win);
		if (existing) return existing;

		const doc = win.document;

		const onMouseDown = (ev: MouseEvent) => {
			const insideOverlay = this.isEventInsideOverlay(ev);
			this.pointerState.set(win, {
				x: ev.clientX,
				y: ev.clientY,
				button: ev.button,
				startedInsideOverlay: insideOverlay,
			});

			if (!insideOverlay && (this.pillVisible || this.cardVisible)) {
				const insideSettingsPreview = Boolean(
					this.pillPreviewMode && asHtmlElement(asEventNode(ev.target))?.closest(".sa-settings-root"),
				);
				if (!insideSettingsPreview) {
					this.dismissFromOutsideInteraction();
				}
			}
		};

		const onMouseUp = (ev: MouseEvent) => {
			const down = this.pointerState.get(win);
			this.pointerState.delete(win);

			if (ev.button !== 0) return;
			if (down?.startedInsideOverlay || this.isEventInsideOverlay(ev)) return;
			if (this.pillPreviewMode && asHtmlElement(asEventNode(ev.target))?.closest(".sa-settings-root")) return;

			const settings = this.host.getSettings();
			if (!settings.enabled) return;
			if (this.host.isYieldedToCompanion()) {
				this.hidePill();
				return;
			}

			// Double-click is handled by the dedicated dblclick listener.
			if (ev.detail === 2) return;

			// Triple-click selects an entire paragraph/line.
			if (ev.detail >= 3) {
				if (!settings.dblClickEnabled) return;
				this.scheduleSelectionProbe(win, { x: ev.clientX, y: ev.clientY });
				return;
			}

			if (!settings.dragEnabled) return;
			const movedDist = down ? Math.hypot(ev.clientX - down.x, ev.clientY - down.y) : 0;
			if (movedDist < SELECTION_DRAG_THRESHOLD_PX && !ev.shiftKey) return;

			this.scheduleSelectionProbe(win, { x: ev.clientX, y: ev.clientY });
		};

		const onDblClick = (ev: MouseEvent) => {
			if (ev.button !== 0) return;
			if (this.isEventInsideOverlay(ev)) return;
			if (this.pillPreviewMode && asHtmlElement(asEventNode(ev.target))?.closest(".sa-settings-root")) return;

			const settings = this.host.getSettings();
			if (!settings.enabled || !settings.dblClickEnabled) return;
			if (this.host.isYieldedToCompanion()) {
				this.hidePill();
				return;
			}

			this.scheduleSelectionProbe(win, { x: ev.clientX, y: ev.clientY });
		};

		const onKeyDown = (ev: KeyboardEvent) => {
			if (ev.key === "Escape") {
				if (!this.pillVisible && !this.cardVisible) return;

				ev.preventDefault();
				if (this.cardVisible) {
					this.host.onCancelAiAction();
				}
				if (this.speech.isSpeaking()) {
					this.speech.stop();
				}
				this.dismissAll();
				return;
			}

			const isMac = typeof process !== "undefined" && process.platform === "darwin";
			const isPrimarySelectAllKey =
				!ev.altKey &&
				!ev.shiftKey &&
				(isMac ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey) &&
				(ev.code === "KeyA" || (typeof ev.key === "string" && ev.key.toLowerCase() === "a"));
			if (isPrimarySelectAllKey && ev.repeat) return;
			if (isSelectAllKeyEvent(ev, isMac)) {
				if (this.pillPreviewMode && asHtmlElement(asEventNode(ev.target))?.closest(".sa-settings-root")) return;
				const settings = this.host.getSettings();
				if (settings.enabled && settings.selectAllToolbarEnabled && !this.host.isYieldedToCompanion()) {
					this.scheduleSelectAllProbe(win);
				}
				return;
			}

			if (!isPureModifierKey(ev.key)) {
				if (this.probeTimer && this.pendingProbeMode === "select_all") {
					this.probeTimer = clearManagedTimer(this.probeTimer);
					this.pendingProbeMode = "standard";
				}
				if (this.pillVisible && !this.cardVisible && !this.pillPreviewMode && this.pillDisplayMode === "select_all") {
					this.hidePill();
				}
			}
		};

		const onScroll = (ev: Event) => {
			if (!this.pillVisible && !this.hoverPillVisible) return;
			if (this.isEventInsideOverlay(ev)) return;
			if (this.pillPreviewMode) {
				this.closeHoverPill(true);
				return;
			}
			this.hidePill();
		};

		const onWheel = (ev: Event) => {
			if (!this.hoverPillVisible && !this.hoverOpenTimer && !this.hoverCloseTimer) return;
			const node = asEventNode(ev.target);
			if (node && this.cardEl?.contains(node)) return;
			if (!this.hoverPinnedForSpeaking && !this.hoverPinnedForCopyToast) {
				this.closeHoverPill(true);
			}
		};

		doc.addEventListener("mousedown", onMouseDown, true);
		doc.addEventListener("mouseup", onMouseUp);
		doc.addEventListener("dblclick", onDblClick);
		doc.addEventListener("keydown", onKeyDown, true);
		win.addEventListener("scroll", onScroll, true);
		win.addEventListener("wheel", onWheel, { capture: true, passive: true });

		const cleanup = () => {
			doc.removeEventListener("mousedown", onMouseDown, true);
			doc.removeEventListener("mouseup", onMouseUp);
			doc.removeEventListener("dblclick", onDblClick);
			doc.removeEventListener("keydown", onKeyDown, true);
			win.removeEventListener("scroll", onScroll, true);
			win.removeEventListener("wheel", onWheel, true);
			this.pointerState.delete(win);
			this.attachedWindows.delete(win);
			if (this.probeTimer?.win === win) {
				this.probeTimer = clearManagedTimer(this.probeTimer);
			}
			if (this.retryWatchdogTimer?.win === win) {
				this.retryWatchdogTimer = clearManagedTimer(this.retryWatchdogTimer);
				this.retryPending = false;
			}
			this.speech.stopIfWindow(win);
			if (this.activeOverlayWin === win) {
				if (this.cardVisible) {
					this.host.onCancelAiAction();
				}
				this.speech.stop();
				this.dismissAll();
				this.unmountOverlayDom();
			}
		};

		this.attachedWindows.set(win, cleanup);
		return cleanup;
	}

	refreshAppearance(): void {
		const settings = this.host.getSettings();
		const cssVars = resolveInAppSkinCssVars(settings, this.host.isDarkTheme());
		if (this.hoverPillEl) {
			this.hoverPillEl.setCssProps(cssVars);
		}
		if (this.pillEl) {
			this.pillEl.setCssProps(cssVars);
			if (this.pillVisible) {
				const prevHost = this.hoverActiveHostId;
				const wasHoverVisible = this.hoverPillVisible;
				const wasPinnedSpeaking = this.hoverPinnedForSpeaking;
				const wasPinnedCopy = this.hoverPinnedForCopyToast;

				this.renderPillButtons();
				this.reclampPillInViewport();

				if (!settings.toolbarHoverEnabled || this.pillExpanded || this.pillDisplayMode === "select_all") {
					this.closeHoverPill(true);
				} else if (wasHoverVisible && !wasPinnedSpeaking && !wasPinnedCopy && prevHost) {
					const nextSub = this.pillPrimaryIds.includes(prevHost)
						? resolveBuiltInHoverSubAction(prevHost, settings)
						: null;
					if (nextSub) {
						this.showHoverPillForHost(prevHost, nextSub);
					} else {
						this.closeHoverPill(true);
					}
				}
				this.syncSpeechButtonStates();
				this.repositionActiveHoverPill();
			}
		}
		if (this.cardEl) {
			this.cardEl.setCssProps(cssVars);
			if (this.cardVisible) {
				if (this.pillPreviewMode && this.cardTextEl) {
					this.resultText = this.buildPreviewMarkdown(settings);
					renderMarkdownCardBody(this.cardTextEl, this.resultText);
				}
				this.reclampCardInViewport();
			}
		}
	}

	showPreview(): void {
		const win = this.resolveTargetWindow();
		this.dismissAll();
		this.speech.stop();
		this.ensureOverlayMounted(win);
		if (!this.pillEl || !this.cardEl || !this.cardTitleEl || !this.cardTextEl) return;

		this.pillPreviewMode = true;
		const settings = this.host.getSettings();
		const target = getLanguage(settings.primaryTargetLanguage);
		const cssVars = resolveInAppSkinCssVars(settings, this.host.isDarkTheme());

		this.cardMode = "translate";
		this.cardEditable = false;
		this.cardIsImage = false;
		this.cardErrorAction = "none";
		this.cardErrorSettingsTab = "translation";
		this.retryPending = false;
		this.retryWatchdogTimer = clearManagedTimer(this.retryWatchdogTimer);
		this.cardState = "done";
		this.cardTruncated = false;
		this.sourceText = "";
		this.sourceLangCode = "en";
		this.targetLangCode = target?.code ?? "zh-Hans";
		this.resultText = this.buildPreviewMarkdown(settings);

		const title = getCardModeTitle("translate");
		this.cardTitleEl.setText(title);
		this.cardEl.setAttr("aria-label", title);
		if (this.cardHeaderStatusEl) {
			this.cardHeaderStatusEl.setText("预览");
			this.cardHeaderStatusEl.removeClass("is-hidden", "is-error");
		}
		this.populateLanguageSelect("translate", this.targetLangCode, target?.label ?? "简体中文");
		this.cardStatusEl?.addClass("is-hidden");
		this.cardErrorEl?.addClass("is-hidden");
		this.cardNoteEl?.addClass("is-hidden");
		this.cardTextEl.removeClass("is-interrupted");
		renderMarkdownCardBody(this.cardTextEl, this.resultText);
		this.cardTextEl.removeClass("is-hidden");

		this.resetCardCopyButton();
		if (this.cardCopyBtnEl) {
			this.cardCopyBtnEl.disabled = false;
		}
		this.cardReplaceBtnEl?.addClass("is-hidden");
		this.cardSpeakWrapEl?.addClass("is-hidden");
		this.cardSpeakSourceItemEl?.removeClass("is-hidden");
		if (this.cardErrorActionBtnEl) {
			this.cardErrorActionBtnEl.disabled = true;
			this.cardErrorActionBtnEl.addClass("is-hidden");
		}
		this.closeSpeakMenuImmediate();

		this.cardEl.setCssProps(cssVars);
		this.cardEl.addClass("is-visible");
		this.cardVisible = true;

		const cardRect = this.cardEl.getBoundingClientRect();
		const cardSize: SizeBox = {
			width: cardRect.width > 0 ? cardRect.width : 380,
			height: cardRect.height > 0 ? cardRect.height : 200,
		};
		const defaultCardX = Math.max(12, win.innerWidth - cardSize.width - 36);
		const defaultCardY = Math.max(84, Math.round(win.innerHeight * 0.22));
		this.cardPos = clampDraggedPosition(defaultCardX, defaultCardY, cardSize, {
			width: win.innerWidth,
			height: win.innerHeight,
		});
		this.cardHasManualPos = true;
		this.applyCardPosition(this.cardPos);

		this.pillDisplayMode = "standard";
		this.pillExpanded = false;
		this.renderPillButtons();
		this.pillEl.setCssProps(cssVars);
		this.hoverPillEl?.setCssProps(cssVars);
		this.pillEl.addClass("is-visible");
		this.pillVisible = true;

		const pillRect = this.pillEl.getBoundingClientRect();
		const pillSize: SizeBox = {
			width: pillRect.width > 0 ? pillRect.width : 280,
			height: pillRect.height > 0 ? pillRect.height : 36,
		};
		this.pillPos = clampOverlayPosition(
			{
				left: this.cardPos.x,
				top: this.cardPos.y,
				right: this.cardPos.x + cardSize.width,
				bottom: this.cardPos.y + cardSize.height,
			},
			pillSize,
			{ width: win.innerWidth, height: win.innerHeight },
			true,
		);
		this.applyPillPosition(this.pillPos);
		this.syncSpeechButtonStates();
	}

	triggerFromCommand(mode: CardActionMode | "speak"): boolean {
		const win = this.resolveTargetWindow();
		const snap = readObsidianSelection(this.host.app);
		if (!snap.ok) {
			if (snap.isPassword) {
				this.host.onDiagnostic("inapp_rejected", "rejected:password");
			}
			return false;
		}

		this.lastAnchor = this.computeSelectionAnchor(win);
		this.captureSavedFocus(win);
		this.hidePill();

		if (mode === "speak") {
			if (this.speech.isSpeaking("selection")) {
				this.speech.stop();
				return true;
			}
			const settings = this.host.getSettings();
			const langCode = detectLanguage(snap.text).language?.code ?? null;
			return this.speech.speak(
				win,
				snap.text,
				"selection",
				langCode,
				settings.ttsRate,
				settings.ttsVolume,
				settings.ttsVoice,
			);
		}

		this.activeOverlayWin = win;
		this.host.onStartAiAction({
			mode,
			text: snap.text,
			editable: snap.isEditable,
			targetSnapshot: snap.target,
		});
		return true;
	}

	beginCardStream(info: BeginCardStreamInfo): void {
		const explicitWin = info.targetWindow && info.targetWindow.document ? info.targetWindow : null;
		const reuseActiveWin =
			!explicitWin && (this.pillVisible || this.cardVisible) && this.activeOverlayWin && this.activeOverlayWin.document;
		const win = explicitWin ?? (reuseActiveWin && this.activeOverlayWin ? this.activeOverlayWin : this.resolveTargetWindow());
		this.pillPreviewMode = false;
		this.hidePill();
		this.speech.stop();
		this.cardCopyTimer = clearManagedTimer(this.cardCopyTimer);
		this.speakMenuHideTimer = clearManagedTimer(this.speakMenuHideTimer);
		this.retryWatchdogTimer = clearManagedTimer(this.retryWatchdogTimer);
		this.retryPending = false;
		this.cardErrorAction = "none";
		this.cardErrorSettingsTab = "translation";

		this.ensureOverlayMounted(win);
		if (!this.cardEl || !this.cardTitleEl || !this.cardLangSelectEl || !this.cardStatusEl || !this.cardStatusTextEl) {
			return;
		}

		if (!this.savedFocusEl || !this.savedFocusEl.isConnected) {
			this.captureSavedFocus(win);
		}

		this.cardMode = info.mode;
		this.cardEditable = info.editable;
		this.cardIsImage = Boolean(info.isImage);
		this.cardState = "streaming";
		this.cardTruncated = false;
		this.sourceText = info.sourceText;
		this.resultText = "";
		this.sourceLangCode = info.sourceLangCode;
		this.targetLangCode = info.targetLangCode;

		const title = this.cardIsImage ? "🖼 截图翻译" : getCardModeTitle(info.mode);
		const runningStatus = getCardRunningStatus(info.mode);
		this.cardTitleEl.setText(title);
		this.cardEl.setAttr("aria-label", title);
		if (this.cardHeaderStatusEl) {
			this.cardHeaderStatusEl.setText(runningStatus);
			this.cardHeaderStatusEl.removeClass("is-hidden", "is-error");
		}

		this.populateLanguageSelect(info.mode, info.targetLangCode, info.targetLangLabel);

		this.cardStatusTextEl.setText(runningStatus);
		this.cardStatusEl.removeClass("is-hidden");

		if (this.cardTextEl) {
			this.cardTextEl.empty();
			this.cardTextEl.removeClass("is-interrupted");
			this.cardTextEl.addClass("is-hidden");
		}
		if (this.cardErrorEl) {
			this.cardErrorEl.setText("");
			this.cardErrorEl.addClass("is-hidden");
		}
		if (this.cardNoteEl) {
			this.cardNoteEl.setText("");
			this.cardNoteEl.addClass("is-hidden");
		}

		this.resetCardCopyButton();
		if (this.cardCopyBtnEl) {
			this.cardCopyBtnEl.disabled = true;
		}
		if (this.cardReplaceBtnEl) {
			this.cardReplaceBtnEl.addClass("is-hidden");
		}
		if (this.cardSpeakWrapEl) {
			this.cardSpeakWrapEl.addClass("is-hidden");
		}
		if (this.cardSpeakSourceItemEl) {
			const hideSourceSpeech = this.cardIsImage && info.sourceText.trim().length === 0;
			this.cardSpeakSourceItemEl.toggleClass("is-hidden", hideSourceSpeech);
		}
		if (this.cardErrorActionBtnEl) {
			this.cardErrorActionBtnEl.disabled = true;
			this.cardErrorActionBtnEl.addClass("is-hidden");
		}
		this.closeSpeakMenuImmediate();

		const cssVars = resolveInAppSkinCssVars(this.host.getSettings(), this.host.isDarkTheme());
		this.cardEl.setCssProps(cssVars);
		this.cardEl.addClass("is-visible");
		this.cardVisible = true;

		if (!this.cardHasManualPos) {
			const anchor = this.cardIsImage
				? this.computeCenterUpperAnchor(win)
				: (this.lastAnchor ?? this.computeSelectionAnchor(win));
			this.lastAnchor = anchor;
			const rect = this.cardEl.getBoundingClientRect();
			const size: SizeBox = {
				width: rect.width > 0 ? rect.width : 380,
				height: rect.height > 0 ? rect.height : 190,
			};
			this.cardPos = clampOverlayPosition(
				anchor,
				size,
				{ width: win.innerWidth, height: win.innerHeight },
				false,
			);
			this.applyCardPosition(this.cardPos);
		} else {
			this.reclampCardInViewport();
		}

		this.syncSpeechButtonStates();
	}

	updateCardStatus(status: string): void {
		if (!this.cardVisible || this.cardState !== "streaming" || !this.cardStatusEl || !this.cardStatusTextEl) return;
		const clean = status.trim();
		if (!clean) {
			this.cardStatusEl.addClass("is-hidden");
			return;
		}
		this.cardStatusTextEl.setText(clean);
		if (this.resultText.trim().length === 0) {
			this.cardStatusEl.removeClass("is-hidden");
		}
		if (this.cardHeaderStatusEl) {
			this.cardHeaderStatusEl.setText(clean);
			this.cardHeaderStatusEl.removeClass("is-hidden", "is-error");
		}
	}

	appendCardDelta(delta: string): void {
		if (!this.cardVisible || this.cardState !== "streaming" || !delta) return;
		this.resultText += delta;
		if (this.cardTextEl) {
			renderMarkdownCardBody(this.cardTextEl, this.resultText);
			this.cardTextEl.removeClass("is-hidden");
		}
		if (this.cardStatusEl && this.resultText.trim().length > 0) {
			this.cardStatusEl.addClass("is-hidden");
		}
		if (this.cardHeaderStatusEl && this.resultText.trim().length > 0) {
			this.cardHeaderStatusEl.setText(getCardRunningStatus(this.cardMode));
			this.cardHeaderStatusEl.removeClass("is-hidden", "is-error");
		}
		if (this.cardCopyBtnEl) {
			this.cardCopyBtnEl.disabled = this.resultText.length === 0;
		}
		if (this.cardBodyEl) {
			const distanceFromBottom =
				this.cardBodyEl.scrollHeight - this.cardBodyEl.scrollTop - this.cardBodyEl.clientHeight;
			if (distanceFromBottom < 48) {
				this.cardBodyEl.scrollTop = this.cardBodyEl.scrollHeight;
			}
		}
	}

	finishCardStream(text: string, truncated: boolean): void {
		this.retryWatchdogTimer = clearManagedTimer(this.retryWatchdogTimer);
		this.retryPending = false;
		this.cardErrorAction = "none";
		this.cardErrorSettingsTab = "translation";
		if (!this.cardVisible) return;
		this.resultText = text;
		this.cardState = "done";
		this.cardTruncated = Boolean(truncated);

		if (this.cardStatusEl) {
			this.cardStatusEl.addClass("is-hidden");
		}
		if (this.cardHeaderStatusEl) {
			const statusLabel = truncated ? getCardTruncatedStatus(this.cardMode) : "完成";
			this.cardHeaderStatusEl.setText(statusLabel);
			this.cardHeaderStatusEl.removeClass("is-hidden");
			this.cardHeaderStatusEl.toggleClass("is-error", truncated);
		}
		if (this.cardErrorEl) {
			this.cardErrorEl.setText("");
			this.cardErrorEl.addClass("is-hidden");
		}
		if (this.cardTextEl) {
			this.cardTextEl.removeClass("is-interrupted");
			renderMarkdownCardBody(this.cardTextEl, text);
			this.cardTextEl.removeClass("is-hidden");
		}
		if (this.cardErrorActionBtnEl) {
			this.cardErrorActionBtnEl.disabled = true;
			this.cardErrorActionBtnEl.addClass("is-hidden");
		}
		if (this.cardNoteEl) {
			if (truncated) {
				this.cardNoteEl.setText(`⚠ ${getCardTruncatedStatus(this.cardMode)}：输出已达到最大 Token 限制。`);
				this.cardNoteEl.removeClass("is-hidden");
			} else {
				this.cardNoteEl.setText("");
				this.cardNoteEl.addClass("is-hidden");
			}
		}

		const hasResult = text.trim().length > 0;
		if (this.cardCopyBtnEl) {
			this.cardCopyBtnEl.disabled = !hasResult;
		}
		if (this.cardReplaceBtnEl) {
			if (this.cardEditable && hasResult) {
				this.cardReplaceBtnEl.removeClass("is-hidden");
			} else {
				this.cardReplaceBtnEl.addClass("is-hidden");
			}
		}
		if (this.cardSpeakWrapEl) {
			if (hasResult) {
				this.cardSpeakWrapEl.removeClass("is-hidden");
			} else {
				this.cardSpeakWrapEl.addClass("is-hidden");
			}
		}

		this.syncSpeechButtonStates();
		this.reclampCardInViewport();
	}

	failCardStream(
		message: string,
		errorAction: InAppCardErrorAction = "none",
		settingsTab: InAppSettingsTabTarget = "translation",
	): void {
		this.retryWatchdogTimer = clearManagedTimer(this.retryWatchdogTimer);
		this.retryPending = false;
		if (!this.cardVisible) return;

		this.cardState = "error";
		this.cardTruncated = false;
		const normalizedAction: InAppCardErrorAction =
			errorAction === "retry" || errorAction === "open_settings" ? errorAction : "none";
		this.cardErrorAction = normalizedAction;
		this.cardErrorSettingsTab = settingsTab === "screenshot" ? "screenshot" : "translation";

		if (this.cardStatusEl) {
			this.cardStatusEl.addClass("is-hidden");
		}

		const hasPartialText = this.resultText.trim().length > 0;
		if (hasPartialText) {
			if (this.cardTextEl) {
				this.cardTextEl.removeClass("is-hidden");
				this.cardTextEl.addClass("is-interrupted");
			}
			if (this.cardCopyBtnEl) {
				this.cardCopyBtnEl.disabled = false;
			}
			if (this.cardHeaderStatusEl) {
				this.cardHeaderStatusEl.setText("已中断");
				this.cardHeaderStatusEl.removeClass("is-hidden");
				this.cardHeaderStatusEl.addClass("is-error");
			}
			if (this.cardErrorEl) {
				this.cardErrorEl.setText(`⚠ 已中断：${message || "请求失败"}`);
				this.cardErrorEl.removeClass("is-hidden");
			}
			if (this.cardBodyEl) {
				this.cardBodyEl.scrollTop = this.cardBodyEl.scrollHeight;
			}
		} else {
			if (this.cardTextEl) {
				this.cardTextEl.addClass("is-hidden");
				this.cardTextEl.removeClass("is-interrupted");
			}
			if (this.cardCopyBtnEl) {
				this.cardCopyBtnEl.disabled = true;
			}
			if (this.cardHeaderStatusEl) {
				this.cardHeaderStatusEl.setText("出错");
				this.cardHeaderStatusEl.removeClass("is-hidden");
				this.cardHeaderStatusEl.addClass("is-error");
			}
			if (this.cardErrorEl) {
				this.cardErrorEl.setText(message || "请求失败，请稍后重试。");
				this.cardErrorEl.removeClass("is-hidden");
			}
		}

		if (this.cardReplaceBtnEl) {
			this.cardReplaceBtnEl.addClass("is-hidden");
		}
		if (this.cardSpeakWrapEl) {
			this.cardSpeakWrapEl.addClass("is-hidden");
		}
		this.closeSpeakMenuImmediate();

		if (this.cardErrorActionBtnEl) {
			if (this.cardState === "error" && this.cardErrorAction === "retry") {
				this.cardErrorActionBtnEl.setText("↻ 重试");
				this.cardErrorActionBtnEl.setAttr("aria-label", "重试当前请求");
				this.cardErrorActionBtnEl.disabled = false;
				this.cardErrorActionBtnEl.removeClass("is-hidden");
			} else if (this.cardState === "error" && this.cardErrorAction === "open_settings") {
				this.cardErrorActionBtnEl.setText("⚙ 设置");
				this.cardErrorActionBtnEl.setAttr("aria-label", "打开插件设置");
				this.cardErrorActionBtnEl.disabled = false;
				this.cardErrorActionBtnEl.removeClass("is-hidden");
			} else {
				this.cardErrorActionBtnEl.disabled = true;
				this.cardErrorActionBtnEl.addClass("is-hidden");
			}
		}

		this.reclampCardInViewport();
	}

	stopSpeech(): void {
		this.speech.stop();
	}

	dismissAll(): void {
		this.probeTimer = clearManagedTimer(this.probeTimer);
		this.pillCopyTimer = clearManagedTimer(this.pillCopyTimer);
		this.cardCopyTimer = clearManagedTimer(this.cardCopyTimer);
		this.speakMenuHideTimer = clearManagedTimer(this.speakMenuHideTimer);
		this.clickSuppressTimer = clearManagedTimer(this.clickSuppressTimer);
		this.retryWatchdogTimer = clearManagedTimer(this.retryWatchdogTimer);
		this.pillPreviewMode = false;

		if (this.activeDragCleanup) {
			this.activeDragCleanup();
			this.activeDragCleanup = null;
		}

		this.hidePill();
		this.closeSpeakMenuImmediate();

		if (this.cardEl) {
			this.cardEl.removeClass("is-visible");
		}
		if (this.cardHeaderStatusEl) {
			this.cardHeaderStatusEl.setText("");
			this.cardHeaderStatusEl.addClass("is-hidden");
			this.cardHeaderStatusEl.removeClass("is-error");
		}
		if (this.cardTextEl) {
			this.cardTextEl.empty();
			this.cardTextEl.removeClass("is-interrupted");
		}
		if (this.cardErrorEl) {
			this.cardErrorEl.setText("");
			this.cardErrorEl.addClass("is-hidden");
		}
		if (this.cardNoteEl) {
			this.cardNoteEl.setText("");
			this.cardNoteEl.addClass("is-hidden");
		}
		if (this.cardStatusTextEl) {
			this.cardStatusTextEl.setText("");
		}
		if (this.cardErrorActionBtnEl) {
			this.cardErrorActionBtnEl.disabled = true;
			this.cardErrorActionBtnEl.addClass("is-hidden");
		}
		if (this.cardSpeakSourceItemEl) {
			this.cardSpeakSourceItemEl.removeClass("is-hidden");
		}

		this.cardVisible = false;
		this.cardHasManualPos = false;
		this.cardState = "idle";
		this.cardEditable = false;
		this.cardIsImage = false;
		this.cardErrorAction = "none";
		this.cardErrorSettingsTab = "translation";
		this.retryPending = false;
		this.lastAnchor = null;
		this.pendingProbeMode = "standard";
		this.suppressNextPillClick = false;
		this.savedFocusEl = null;
		this.savedEditableRange = null;

		// Privacy P0: wipe all volatile RAM strings immediately on dismiss.
		this.sourceText = "";
		this.resultText = "";
		this.sourceLangCode = null;
		this.targetLangCode = "";
	}

	destroy(): void {
		this.dismissAll();
		this.stopSpeech();
		const disposers = [...this.attachedWindows.values()];
		for (const dispose of disposers) {
			dispose();
		}
		this.attachedWindows.clear();
		this.pointerState.clear();
		this.unmountOverlayDom();
	}

	// ── Selection probing & floating toolbar lifecycle ────────────────────

	private scheduleSelectionProbe(win: Window, pointerPoint: Point2D): void {
		this.probeTimer = clearManagedTimer(this.probeTimer);
		this.pendingProbeMode = "standard";
		const id = win.setTimeout(() => {
			this.probeTimer = null;
			this.pendingProbeMode = "standard";
			const settings = this.host.getSettings();
			if (!settings.enabled || this.host.isYieldedToCompanion()) {
				this.hidePill();
				return;
			}
			const snap = readObsidianSelection(this.host.app);
			if (!snap.ok) {
				if (snap.isPassword) {
					this.host.onDiagnostic("inapp_rejected", "rejected:password");
				}
				this.hidePill();
				return;
			}
			const anchor = this.computeSelectionAnchor(win, pointerPoint);
			this.lastAnchor = anchor;
			this.captureSavedFocus(win);
			this.showPill(win, anchor, "standard");
		}, SELECTION_PROBE_DELAY_MS);
		this.probeTimer = { win, id };
	}

	private scheduleSelectAllProbe(win: Window): void {
		this.probeTimer = clearManagedTimer(this.probeTimer);
		this.pendingProbeMode = "select_all";
		const id = win.setTimeout(() => {
			this.probeTimer = null;
			this.pendingProbeMode = "standard";
			const settings = this.host.getSettings();
			if (!settings.enabled || !settings.selectAllToolbarEnabled || this.host.isYieldedToCompanion()) {
				this.hidePill();
				return;
			}
			const snap = readObsidianSelection(this.host.app);
			if (!snap.ok || snap.isPassword || !snap.isEditable) {
				if (snap.isPassword) {
					this.host.onDiagnostic("inapp_rejected", "rejected:password");
				}
				this.hidePill();
				return;
			}
			const anchor = this.computeFocusedEditableAnchor(win);
			this.lastAnchor = anchor;
			this.captureSavedFocus(win);
			this.showPill(win, anchor, "select_all");
		}, SELECT_ALL_PROBE_DELAY_MS);
		this.probeTimer = { win, id };
	}

	private showPill(win: Window, anchor: AnchorBox, mode: "standard" | "select_all" = "standard"): void {
		this.ensureOverlayMounted(win);
		if (!this.pillEl) return;

		this.pillPreviewMode = false;
		this.pillDisplayMode = mode;
		this.pillCopyTimer = clearManagedTimer(this.pillCopyTimer);
		this.closeHoverPill(true);
		this.pillExpanded = false;
		this.renderPillButtons();

		const cssVars = resolveInAppSkinCssVars(this.host.getSettings(), this.host.isDarkTheme());
		this.pillEl.setCssProps(cssVars);
		this.hoverPillEl?.setCssProps(cssVars);
		this.pillEl.addClass("is-visible");
		this.pillVisible = true;

		const rect = this.pillEl.getBoundingClientRect();
		const size: SizeBox = {
			width: rect.width > 0 ? rect.width : 260,
			height: rect.height > 0 ? rect.height : 36,
		};
		this.pillPos = clampOverlayPosition(
			anchor,
			size,
			{ width: win.innerWidth, height: win.innerHeight },
			true,
		);
		this.applyPillPosition(this.pillPos);
		this.syncSpeechButtonStates();
	}

	private hidePill(): void {
		this.pillCopyTimer = clearManagedTimer(this.pillCopyTimer);
		this.closeHoverPill(true);
		this.pillVisible = false;
		this.pillExpanded = false;
		this.pillDragging = false;
		this.pillDisplayMode = "standard";
		if (this.pillEl) {
			this.pillEl.removeClass("is-visible");
			this.pillEl.removeClass("is-dragging");
		}
	}

	private buildPreviewMarkdown(settings: SelectionAssistantSettings): string {
		return [
			`**皮肤与富文本卡片预览**（工具栏 \`${settings.toolbarScale}%\`，字号 \`${settings.translationFontScale}%\`）`,
			"- **悬停次级按钮**：将鼠标移至上方工具栏带小圆点标记的主按钮，可实时预览 **90%** 悬停副功能",
			"- **实时联动**：调整皮肤、加粗、文字颜色或按钮配对后立即更新",
			"    - 点击卡片右上角 `✕`、按 `Esc` 或点击「关闭预览」退出预览",
		].join("\n");
	}

	private dismissFromOutsideInteraction(): void {
		const hadCard = this.cardVisible;
		if (hadCard) {
			this.host.onCancelAiAction();
		}
		if (hadCard && (this.speech.isSpeaking("source") || this.speech.isSpeaking("translation"))) {
			this.speech.stop();
		}
		this.dismissAll();
	}

	// ── Overlay DOM construction & teardown ───────────────────────────────

	private ensureOverlayMounted(win: Window): void {
		if (
			this.activeOverlayWin === win &&
			this.pillEl?.isConnected &&
			this.hoverPillEl?.isConnected &&
			this.cardEl?.isConnected
		) {
			return;
		}
		this.unmountOverlayDom();
		this.activeOverlayWin = win;

		const body = win.document.body;
		this.buildPillDom(body, win);
		this.buildHoverPillDom(body);
		this.buildCardDom(body, win);
	}

	private unmountOverlayDom(): void {
		if (this.activeDragCleanup) {
			this.activeDragCleanup();
			this.activeDragCleanup = null;
		}
		this.closeHoverPill(true);
		this.pillEl?.remove();
		this.hoverPillEl?.remove();
		this.cardEl?.remove();
		this.pillEl = null;
		this.pillPrimaryEl = null;
		this.pillOverflowEl = null;
		this.pillMoreBtnEl = null;
		this.pillActionButtons.clear();
		this.pillPrimaryIds = [];

		this.hoverPillEl = null;
		this.hoverPillBtnEl = null;

		this.cardEl = null;
		this.cardTitleEl = null;
		this.cardHeaderStatusEl = null;
		this.cardLangSelectEl = null;
		this.cardBodyEl = null;
		this.cardStatusEl = null;
		this.cardStatusTextEl = null;
		this.cardTextEl = null;
		this.cardErrorEl = null;
		this.cardNoteEl = null;
		this.cardCopyBtnEl = null;
		this.cardReplaceBtnEl = null;
		this.cardSpeakWrapEl = null;
		this.cardSpeakBtnEl = null;
		this.cardSpeakMenuEl = null;
		this.cardSpeakSourceItemEl = null;
		this.cardSpeakTransItemEl = null;
		this.cardErrorActionBtnEl = null;
		this.activeOverlayWin = null;
	}

	private buildPillDom(body: HTMLElement, win: Window): void {
		const pill = body.createDiv({
			cls: "sa-inapp-pill",
			attr: { role: "toolbar", "aria-label": "划词工具栏" },
		});

		const grip = pill.createDiv({
			cls: "sa-inapp-grip",
			text: "⋮⋮",
			attr: { "aria-label": "拖动工具栏", title: "拖动工具栏" },
		});

		const primaryGroup = pill.createDiv({ cls: "sa-inapp-btn-group" });
		const overflowGroup = pill.createDiv({ cls: "sa-inapp-overflow is-collapsed" });
		const moreBtn = pill.createEl("button", {
			cls: "sa-inapp-btn sa-inapp-more-btn is-hidden",
			text: "»",
			attr: { type: "button", "aria-label": "展开更多按钮", "aria-expanded": "false" },
		});

		grip.addEventListener("mouseenter", () => {
			this.cancelHoverOpenTimer();
		});
		moreBtn.addEventListener("mouseenter", () => {
			this.cancelHoverOpenTimer();
		});

		// Preserve Obsidian editor selection on mousedown and support drag with 6px threshold on buttons.
		pill.addEventListener("mousedown", (ev: MouseEvent) => {
			if (ev.button !== 0) return;
			ev.preventDefault();
			const targetNode = asEventNode(ev.target);
			const isGrip = Boolean(targetNode && grip.contains(targetNode));
			this.beginPillDrag(win, ev, isGrip);
		});

		moreBtn.addEventListener("click", () => {
			if (this.consumeSuppressedPillClick()) return;
			this.closeHoverPill(true);
			this.pillExpanded = !this.pillExpanded;
			this.syncPillOverflowUi();
			this.syncPillHoverIndicators();
			this.reclampPillInViewport();
			if (!this.pillExpanded && this.speech.isSpeaking("selection")) {
				this.syncSpeechButtonStates();
			}
		});

		this.pillEl = pill;
		this.pillPrimaryEl = primaryGroup;
		this.pillOverflowEl = overflowGroup;
		this.pillMoreBtnEl = moreBtn;
	}

	private buildHoverPillDom(body: HTMLElement): void {
		const hoverPill = body.createDiv({
			cls: "sa-inapp-hover-pill",
			attr: { role: "toolbar", "aria-label": "悬停次级操作" },
		});
		const hoverBtn = hoverPill.createEl("button", {
			cls: "sa-inapp-hover-btn",
			attr: { type: "button" },
		});

		// Non-focusing floating pill: keep editor selection & focus untouched on mousedown.
		hoverPill.addEventListener("mousedown", (ev: MouseEvent) => {
			if (ev.button !== 0) return;
			ev.preventDefault();
		});

		hoverPill.addEventListener("mouseenter", () => {
			this.cancelHoverCloseTimer();
		});
		hoverPill.addEventListener("mouseleave", () => {
			if (this.hoverPillVisible && !this.hoverPinnedForSpeaking && !this.hoverPinnedForCopyToast) {
				this.scheduleHoverClose();
			}
		});

		hoverBtn.addEventListener("click", () => {
			if (this.consumeSuppressedPillClick()) return;
			this.handleHoverPillClick();
		});

		this.hoverPillEl = hoverPill;
		this.hoverPillBtnEl = hoverBtn;
	}

	private renderPillButtons(): void {
		if (!this.pillPrimaryEl || !this.pillOverflowEl || !this.pillMoreBtnEl) return;
		this.pillPrimaryEl.empty();
		this.pillOverflowEl.empty();
		this.pillActionButtons.clear();
		this.pillPrimaryIds = [];

		const settings = this.host.getSettings();
		const isSelectAll = this.pillDisplayMode === "select_all";
		const ordered = isSelectAll
			? getSelectAllBuiltInToolbarButtons(settings.toolbarOrder)
			: getBuiltInToolbarButtons(settings.toolbarOrder);
		const { primary, overflow } = splitCollapsibleButtons(
			ordered,
			isSelectAll ? MAX_SELECT_ALL_VISIBLE_BUTTONS : MAX_VISIBLE_TOOLBAR_BUTTONS,
		);

		for (const id of primary) {
			if (isInAppToolbarButton(id)) {
				this.pillPrimaryIds.push(id);
				this.appendPillActionButton(this.pillPrimaryEl, id, true);
			}
		}
		for (const id of overflow) {
			if (isInAppToolbarButton(id)) {
				this.appendPillActionButton(this.pillOverflowEl, id, false);
			}
		}

		if (overflow.length > 0) {
			this.pillMoreBtnEl.removeClass("is-hidden");
		} else {
			this.pillExpanded = false;
			this.pillMoreBtnEl.addClass("is-hidden");
		}
		this.syncPillOverflowUi();
		this.syncPillHoverIndicators();
	}

	private appendPillActionButton(container: HTMLElement, id: BuiltInToolbarButtonId, isPrimarySlot: boolean): void {
		const meta = BUILTIN_TOOLBAR_META[id];
		const btn = container.createEl("button", {
			cls: "sa-inapp-btn",
			attr: {
				type: "button",
				"data-action": id,
				"aria-label": meta.ariaLabel,
			},
		});
		btn.createSpan({ cls: "sa-inapp-btn-icon", text: meta.icon });
		btn.createSpan({ cls: "sa-inapp-btn-label", text: meta.label });

		if (isPrimarySlot) {
			btn.addEventListener("mouseenter", () => {
				this.onPrimaryButtonMouseEnter(id);
			});
			btn.addEventListener("mouseleave", () => {
				this.onPrimaryButtonMouseLeave(id);
			});
		}

		btn.addEventListener("click", () => {
			if (this.consumeSuppressedPillClick()) return;
			this.handlePillButtonClick(id);
		});

		this.pillActionButtons.set(id, btn);
	}

	private syncPillHoverIndicators(): void {
		const settings = this.host.getSettings();
		const suppressHover = this.pillDisplayMode === "select_all" && !this.pillExpanded;
		for (const [id, btn] of this.pillActionButtons) {
			const isPrimary = this.pillPrimaryIds.includes(id);
			const subId = !this.pillExpanded && !suppressHover && isPrimary ? resolveBuiltInHoverSubAction(id, settings) : null;
			const hasHoverSub = subId !== null;
			btn.toggleClass("has-hover-sub", hasHoverSub);
			if (hasHoverSub) {
				btn.removeAttribute("title");
			} else {
				btn.setAttr("title", BUILTIN_TOOLBAR_META[id].ariaLabel);
			}
		}
	}

	private canTriggerHover(): boolean {
		return (
			this.pillVisible &&
			!this.pillExpanded &&
			this.pillDisplayMode !== "select_all" &&
			!this.pillDragging &&
			!this.hoverPinnedForSpeaking &&
			!this.hoverPinnedForCopyToast &&
			this.pillCopyTimer === null &&
			this.host.getSettings().toolbarHoverEnabled
		);
	}

	private cancelHoverOpenTimer(): void {
		this.hoverOpenTimer = clearManagedTimer(this.hoverOpenTimer);
		this.hoverPendingHostId = null;
	}

	private cancelHoverCloseTimer(): void {
		this.hoverCloseTimer = clearManagedTimer(this.hoverCloseTimer);
	}

	private scheduleHoverClose(): void {
		const win = this.activeOverlayWin;
		if (!win || !this.hoverPillVisible) return;
		if (this.hoverPinnedForSpeaking || this.hoverPinnedForCopyToast) return;
		this.cancelHoverCloseTimer();
		const id = win.setTimeout(() => {
			this.hoverCloseTimer = null;
			if (!this.hoverPinnedForSpeaking && !this.hoverPinnedForCopyToast) {
				this.closeHoverPill(false);
			}
		}, HOVER_CLOSE_DELAY_MS);
		this.hoverCloseTimer = { win, id };
	}

	private detachHoverCorridorWatcher(): void {
		if (this.hoverCorridorCleanup) {
			this.hoverCorridorCleanup();
			this.hoverCorridorCleanup = null;
		}
	}

	private attachHoverCorridorWatcher(win: Window): void {
		this.detachHoverCorridorWatcher();
		if (this.hoverPinnedForSpeaking || this.hoverPinnedForCopyToast) return;

		const onMove = (ev: MouseEvent) => {
			if (!this.hoverPillVisible || this.hoverPinnedForSpeaking || this.hoverPinnedForCopyToast) {
				this.detachHoverCorridorWatcher();
				return;
			}
			if (this.isPointInHoverCorridor(ev.clientX, ev.clientY)) {
				this.cancelHoverCloseTimer();
			} else if (!this.hoverCloseTimer) {
				this.scheduleHoverClose();
			}
		};

		win.addEventListener("mousemove", onMove, true);
		this.hoverCorridorCleanup = () => {
			win.removeEventListener("mousemove", onMove, true);
		};
	}

	private isPointInHoverCorridor(x: number, y: number): boolean {
		if (!this.hoverPillEl || !this.hoverActiveHostId) return false;
		const hostBtn = this.pillActionButtons.get(this.hoverActiveHostId);
		if (!hostBtn) return false;

		const rBtn = hostBtn.getBoundingClientRect();
		const rHover = this.hoverPillEl.getBoundingClientRect();
		const pad = 2;
		const inBtn = x >= rBtn.left - pad && x <= rBtn.right + pad && y >= rBtn.top - pad && y <= rBtn.bottom + pad;
		if (inBtn) return true;

		const inHover =
			x >= rHover.left - pad && x <= rHover.right + pad && y >= rHover.top - pad && y <= rHover.bottom + pad;
		if (inHover) return true;

		const bridgeLeft = Math.min(rBtn.left, rHover.left) - pad;
		const bridgeRight = Math.max(rBtn.right, rHover.right) + pad;
		const bridgeTop = Math.min(rBtn.bottom, rHover.bottom) - pad;
		const bridgeBottom = Math.max(rBtn.top, rHover.top) + pad;
		return x >= bridgeLeft && x <= bridgeRight && y >= bridgeTop && y <= bridgeBottom;
	}

	private closeHoverPill(forceUnpin: boolean): void {
		this.cancelHoverOpenTimer();
		this.cancelHoverCloseTimer();
		this.detachHoverCorridorWatcher();
		this.hoverPillVisible = false;
		this.hoverActiveHostId = null;
		this.hoverActiveSubId = null;
		if (forceUnpin) {
			this.hoverPinnedForSpeaking = false;
			this.hoverPinnedForCopyToast = false;
			this.hoverCopyHostId = null;
		}
		if (this.hoverPillEl) {
			this.hoverPillEl.removeClass("is-visible", "is-speaking-stop", "is-copied");
		}
		if (this.hoverPillBtnEl) {
			this.hoverPillBtnEl.removeClass("is-speaking-stop", "is-copied");
		}
	}

	private onPrimaryButtonMouseEnter(hostId: BuiltInToolbarButtonId): void {
		if (!this.canTriggerHover()) return;
		if (!this.pillPrimaryIds.includes(hostId)) return;

		const subId = resolveBuiltInHoverSubAction(hostId, this.host.getSettings());
		if (this.hoverPillVisible) {
			this.cancelHoverOpenTimer();
			this.cancelHoverCloseTimer();
			if (subId) {
				if (this.hoverActiveHostId !== hostId || this.hoverActiveSubId !== subId) {
					this.showHoverPillForHost(hostId, subId);
				}
			} else {
				this.closeHoverPill(false);
			}
			return;
		}

		this.cancelHoverOpenTimer();
		if (!subId) return;

		const win = this.activeOverlayWin;
		if (!win) return;
		this.hoverPendingHostId = hostId;
		const id = win.setTimeout(() => {
			this.hoverOpenTimer = null;
			const pendingHost = this.hoverPendingHostId;
			this.hoverPendingHostId = null;
			if (!pendingHost || !this.canTriggerHover()) return;
			if (!this.pillPrimaryIds.includes(pendingHost)) return;
			const resolved = resolveBuiltInHoverSubAction(pendingHost, this.host.getSettings());
			if (!resolved) return;
			this.showHoverPillForHost(pendingHost, resolved);
		}, HOVER_OPEN_DELAY_MS);
		this.hoverOpenTimer = { win, id };
	}

	private onPrimaryButtonMouseLeave(hostId: BuiltInToolbarButtonId): void {
		if (this.hoverPendingHostId === hostId) {
			this.cancelHoverOpenTimer();
		}
		if (
			this.hoverPillVisible &&
			this.hoverActiveHostId === hostId &&
			!this.hoverPinnedForSpeaking &&
			!this.hoverPinnedForCopyToast
		) {
			this.scheduleHoverClose();
		}
	}

	private showHoverPillForHost(hostId: BuiltInToolbarButtonId, subId: BuiltInToolbarButtonId): void {
		const win = this.activeOverlayWin;
		if (!win || !this.pillEl || !this.hoverPillEl || !this.hoverPillBtnEl || !this.pillVisible) return;
		const hostBtn = this.pillActionButtons.get(hostId);
		if (!hostBtn) return;

		this.cancelHoverOpenTimer();
		this.cancelHoverCloseTimer();
		this.hoverActiveHostId = hostId;
		this.hoverActiveSubId = subId;

		const cssVars = resolveInAppSkinCssVars(this.host.getSettings(), this.host.isDarkTheme());
		this.hoverPillEl.setCssProps(cssVars);
		this.renderHoverPillButtonVisual();

		this.hoverPillEl.addClass("is-visible");
		this.hoverPillVisible = true;
		this.positionHoverPillForHost(win, hostBtn);
		if (this.hoverPinnedForSpeaking || this.hoverPinnedForCopyToast) {
			this.detachHoverCorridorWatcher();
		} else {
			this.attachHoverCorridorWatcher(win);
		}
	}

	private renderHoverPillButtonVisual(): void {
		const btn = this.hoverPillBtnEl;
		const subId = this.hoverActiveSubId;
		if (!btn || !subId) return;

		btn.empty();
		btn.removeClass("is-speaking-stop", "is-copied");
		this.hoverPillEl?.removeClass("is-speaking-stop", "is-copied");

		if (subId === "copy" && this.hoverPinnedForCopyToast) {
			btn.createSpan({ cls: "sa-inapp-hover-label", text: "✓ 已复制" });
			btn.addClass("is-copied");
			this.hoverPillEl?.addClass("is-copied");
			btn.setAttr("aria-label", "已复制");
			btn.disabled = false;
			return;
		}

		if (subId === "speak" && this.speech.isSpeaking("selection")) {
			btn.createSpan({ cls: "sa-inapp-hover-icon", text: "■" });
			btn.createSpan({ cls: "sa-inapp-hover-label", text: "停止" });
			btn.addClass("is-speaking-stop");
			this.hoverPillEl?.addClass("is-speaking-stop");
			btn.setAttr("aria-label", "停止朗读");
			btn.disabled = false;
			return;
		}

		const meta = BUILTIN_TOOLBAR_META[subId];
		btn.createSpan({ cls: "sa-inapp-hover-icon", text: meta.icon });
		btn.createSpan({ cls: "sa-inapp-hover-label", text: meta.label });
		btn.setAttr("aria-label", meta.ariaLabel);
		btn.disabled = false;
	}

	private positionHoverPillForHost(win: Window, hostBtn: HTMLButtonElement): void {
		if (!this.pillEl || !this.hoverPillEl) return;
		const btnRect = hostBtn.getBoundingClientRect();
		const pillRect = this.pillEl.getBoundingClientRect();
		const hoverRect = this.hoverPillEl.getBoundingClientRect();
		const hostRect: AnchorBox = {
			left: btnRect.left,
			right: btnRect.right,
			top: Math.min(btnRect.top, pillRect.top),
			bottom: Math.max(btnRect.bottom, pillRect.bottom),
		};
		const hoverSize: SizeBox = {
			width: hoverRect.width > 0 ? hoverRect.width : 64,
			height: hoverRect.height > 0 ? hoverRect.height : 28,
		};
		const pos = clampHoverPillPosition(hostRect, hoverSize, {
			width: win.innerWidth,
			height: win.innerHeight,
		});
		this.applyHoverPillPosition(pos);
	}

	private repositionActiveHoverPill(): void {
		if (!this.hoverPillVisible || !this.activeOverlayWin || !this.hoverActiveHostId) return;
		if (!this.pillPrimaryIds.includes(this.hoverActiveHostId)) {
			this.closeHoverPill(true);
			return;
		}
		const hostBtn = this.pillActionButtons.get(this.hoverActiveHostId);
		if (!hostBtn) {
			this.closeHoverPill(true);
			return;
		}
		this.positionHoverPillForHost(this.activeOverlayWin, hostBtn);
	}

	private applyHoverPillPosition(pos: Point2D): void {
		this.hoverPillEl?.setCssProps({
			"--sa-hover-x": `${pos.x}px`,
			"--sa-hover-y": `${pos.y}px`,
		});
	}

	private handleHoverPillClick(): void {
		if (this.hoverPinnedForCopyToast || this.pillCopyTimer !== null) return;
		if (this.pillPreviewMode) return;

		const subId = this.hoverActiveSubId;
		if (!subId) return;
		const win = this.activeOverlayWin ?? this.resolveTargetWindow();

		if (subId === "copy") {
			this.hoverCopyHostId = this.hoverActiveHostId;
			void this.handlePillCopy(win, true);
			return;
		}

		if (subId === "speak") {
			this.handlePillButtonClick("speak");
			return;
		}

		this.closeHoverPill(true);
		this.handlePillButtonClick(subId);
	}

	private isActionDirectlyVisibleInPill(id: BuiltInToolbarButtonId): boolean {
		if (!this.pillVisible) return false;
		if (this.pillPrimaryIds.includes(id)) return true;
		return this.pillExpanded && this.pillActionButtons.has(id);
	}

	private findVisibleHoverHostForSubAction(targetSubId: BuiltInToolbarButtonId): BuiltInToolbarButtonId | null {
		const settings = this.host.getSettings();
		if (!settings.toolbarHoverEnabled) return null;
		for (const hostId of this.pillPrimaryIds) {
			if (resolveBuiltInHoverSubAction(hostId, settings) === targetSubId) {
				return hostId;
			}
		}
		return null;
	}

	private syncPillOverflowUi(): void {
		if (!this.pillOverflowEl || !this.pillMoreBtnEl) return;
		this.pillOverflowEl.toggleClass("is-collapsed", !this.pillExpanded);
		this.pillMoreBtnEl.setText(this.pillExpanded ? "«" : "»");
		this.pillMoreBtnEl.setAttr("aria-label", this.pillExpanded ? "收起更多按钮" : "展开更多按钮");
		this.pillMoreBtnEl.setAttr("aria-expanded", this.pillExpanded ? "true" : "false");
	}

	private handlePillButtonClick(id: BuiltInToolbarButtonId): void {
		if (this.pillCopyTimer !== null) return;
		if (this.pillPreviewMode) return;
		const win = this.activeOverlayWin ?? this.resolveTargetWindow();

		if (id === "speak") {
			if (this.speech.isSpeaking("selection")) {
				this.speech.stop();
				return;
			}
			const snap = readObsidianSelection(this.host.app);
			if (!snap.ok) {
				if (snap.isPassword) this.host.onDiagnostic("inapp_rejected", "rejected:password");
				this.hidePill();
				return;
			}
			const settings = this.host.getSettings();
			const langCode = detectLanguage(snap.text).language?.code ?? null;
			this.speech.speak(
				win,
				snap.text,
				"selection",
				langCode,
				settings.ttsRate,
				settings.ttsVolume,
				settings.ttsVoice,
			);
			return;
		}

		if (id === "copy") {
			void this.handlePillCopy(win, false);
			return;
		}

		if (isCardActionMode(id)) {
			this.closeHoverPill(true);
			const snap = readObsidianSelection(this.host.app);
			if (!snap.ok) {
				if (snap.isPassword) this.host.onDiagnostic("inapp_rejected", "rejected:password");
				this.hidePill();
				return;
			}
			this.hidePill();
			this.host.onStartAiAction({
				mode: id,
				text: snap.text,
				editable: snap.isEditable,
				targetSnapshot: snap.target,
			});
		}
	}

	private async handlePillCopy(win: Window, fromHover: boolean): Promise<void> {
		if (fromHover) {
			this.cancelHoverOpenTimer();
			this.cancelHoverCloseTimer();
			this.detachHoverCorridorWatcher();
		}
		const snap = readObsidianSelection(this.host.app);
		if (!snap.ok) {
			if (snap.isPassword) this.host.onDiagnostic("inapp_rejected", "rejected:password");
			this.hidePill();
			return;
		}

		const copied = await writeClipboardText(win, snap.text);
		if (!copied) {
			this.host.onDiagnostic("inapp_copy_failed", "clipboard-write-failed");
			this.hidePill();
			return;
		}

		if (!this.pillVisible) return;

		if (fromHover) {
			const hostId = this.hoverActiveHostId ?? this.hoverCopyHostId;
			const hostBtn = hostId ? this.pillActionButtons.get(hostId) : undefined;
			if (hostId && hostBtn && this.hoverPillEl && this.hoverPillBtnEl) {
				this.hoverPinnedForCopyToast = true;
				this.hoverActiveHostId = hostId;
				this.hoverActiveSubId = "copy";
				this.cancelHoverOpenTimer();
				this.cancelHoverCloseTimer();
				this.detachHoverCorridorWatcher();
				this.renderHoverPillButtonVisual();
				this.hoverPillEl.addClass("is-visible");
				this.hoverPillVisible = true;
				this.positionHoverPillForHost(win, hostBtn);
			} else {
				const copyBtn = this.pillActionButtons.get("copy");
				if (copyBtn) {
					copyBtn.empty();
					copyBtn.createSpan({ cls: "sa-inapp-btn-label", text: "✓ 已复制" });
					copyBtn.addClass("is-copied");
				}
			}
		} else {
			this.closeHoverPill(true);
			const copyBtn = this.pillActionButtons.get("copy");
			if (copyBtn) {
				copyBtn.empty();
				copyBtn.createSpan({ cls: "sa-inapp-btn-label", text: "✓ 已复制" });
				copyBtn.addClass("is-copied");
			}
		}

		this.pillCopyTimer = clearManagedTimer(this.pillCopyTimer);
		const id = win.setTimeout(() => {
			this.pillCopyTimer = null;
			this.hidePill();
		}, PILL_COPY_FEEDBACK_MS);
		this.pillCopyTimer = { win, id };
	}

	private buildCardDom(body: HTMLElement, win: Window): void {
		const card = body.createDiv({
			cls: "sa-inapp-card",
			attr: { role: "dialog", "aria-label": "划词翻译" },
		});

		const header = card.createDiv({ cls: "sa-inapp-card-header" });
		const titleWrap = header.createDiv({ cls: "sa-inapp-card-title-wrap" });
		titleWrap.createSpan({ cls: "sa-inapp-card-accent-dot" });
		const titleEl = titleWrap.createSpan({ cls: "sa-inapp-card-title", text: "划词翻译" });
		const headerStatusEl = titleWrap.createSpan({ cls: "sa-inapp-card-state is-hidden" });

		const headerOps = header.createDiv({ cls: "sa-inapp-card-header-ops" });
		const langSelect = headerOps.createEl("select", {
			cls: "sa-inapp-lang-select",
			attr: { "aria-label": "目标语言" },
		});
		const pinBtn =
			typeof this.host.onPinToFloatingCard === "function"
				? headerOps.createEl("button", {
						cls: "sa-inapp-icon-btn sa-inapp-pin-btn",
						text: "📌",
						attr: {
							type: "button",
							title: "转入独立多开悬浮窗",
							"aria-label": "转入独立悬浮窗",
						},
					})
				: null;
		const closeBtn = headerOps.createEl("button", {
			cls: "sa-inapp-icon-btn sa-inapp-close-btn",
			text: "✕",
			attr: { type: "button", "aria-label": "关闭" },
		});

		header.addEventListener("mousedown", (ev: MouseEvent) => {
			if (ev.button !== 0) return;
			if (isInteractiveHeaderControl(ev.target)) return;
			ev.preventDefault();
			this.beginCardDrag(win, ev);
		});

		langSelect.addEventListener("change", () => {
			const nextLang = langSelect.value;
			if (!this.cardVisible || this.pillPreviewMode || !nextLang) return;
			if (!this.cardIsImage && !this.sourceText) return;
			this.retryWatchdogTimer = clearManagedTimer(this.retryWatchdogTimer);
			this.retryPending = false;
			this.speech.stop();
			this.restoreSavedFocusIfNeeded(win);
			this.host.onRetranslate(nextLang);
		});

		if (pinBtn) {
			pinBtn.addEventListener("mousedown", (ev: MouseEvent) => {
				ev.preventDefault();
			});
			pinBtn.addEventListener("click", () => {
				if (!this.cardVisible || this.pillPreviewMode) return;
				if (!this.cardIsImage && !this.sourceText && !this.resultText) return;
				const isDone = this.cardState === "done";
				const info = {
					sourceText: this.sourceText,
					translatedText: this.resultText,
					targetLangCode:
						langSelect.value ||
						this.targetLangCode ||
						this.host.getSettings().primaryTargetLanguage,
					mode: this.cardMode,
					isImage: this.cardIsImage,
					isStreaming: this.cardState === "streaming",
					isComplete: isDone,
					isTruncated: isDone && this.cardTruncated,
				};
				const accepted = this.host.onPinToFloatingCard
					? this.host.onPinToFloatingCard(info)
					: false;
				if (accepted === false) return;
				this.speech.stop();
				if (info.isStreaming) {
					this.host.onCancelAiAction();
				}
				this.dismissAll();
			});
		}

		closeBtn.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		closeBtn.addEventListener("click", () => {
			if (this.cardVisible) {
				this.host.onCancelAiAction();
			}
			this.speech.stop();
			this.dismissAll();
		});

		const bodyEl = card.createDiv({ cls: "sa-inapp-card-body" });
		const statusEl = bodyEl.createDiv({ cls: "sa-inapp-card-status is-hidden" });
		statusEl.createSpan({ cls: "sa-inapp-status-dot" });
		const statusTextEl = statusEl.createSpan({ cls: "sa-inapp-card-status-text", text: "正在思考…" });
		const textEl = bodyEl.createDiv({ cls: "sa-inapp-card-text is-hidden" });
		const errorEl = bodyEl.createDiv({ cls: "sa-inapp-card-error is-hidden" });
		const noteEl = bodyEl.createDiv({ cls: "sa-inapp-card-note is-hidden" });

		const footer = card.createDiv({ cls: "sa-inapp-card-footer" });
		const leftActions = footer.createDiv({ cls: "sa-inapp-card-actions" });

		const copyBtn = leftActions.createEl("button", {
			cls: "sa-inapp-card-btn",
			text: "⎘ 复制",
			attr: { type: "button", "aria-label": "复制结果" },
		});
		copyBtn.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		copyBtn.addEventListener("click", () => {
			void this.handleCardCopy(win);
		});

		const replaceBtn = leftActions.createEl("button", {
			cls: "sa-inapp-card-btn is-primary is-hidden",
			text: "⇄ 替换",
			attr: { type: "button", "aria-label": "替换选中文本" },
		});
		replaceBtn.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		replaceBtn.addEventListener("click", () => {
			this.handleCardReplace(win);
		});

		const speakWrap = footer.createDiv({ cls: "sa-inapp-card-speak-wrap is-hidden" });
		const speakMenu = speakWrap.createDiv({
			cls: "sa-inapp-speak-menu",
			attr: { role: "menu", "aria-label": "朗读选项" },
		});
		const speakMenuPanel = speakMenu.createDiv({ cls: "sa-inapp-speak-menu-panel" });

		const speakSourceItem = speakMenuPanel.createEl("button", {
			cls: "sa-inapp-speak-menu-item",
			text: "▶ 播放原文",
			attr: { type: "button", role: "menuitem" },
		});
		const speakTransItem = speakMenuPanel.createEl("button", {
			cls: "sa-inapp-speak-menu-item",
			text: "▶ 播放译文",
			attr: { type: "button", role: "menuitem" },
		});

		const speakBtn = speakWrap.createEl("button", {
			cls: "sa-inapp-card-btn sa-inapp-speak-btn",
			text: "🔊 朗读",
			attr: { type: "button", "aria-label": "朗读结果", "aria-haspopup": "menu" },
		});

		const cancelHideSpeakMenu = () => {
			this.speakMenuHideTimer = clearManagedTimer(this.speakMenuHideTimer);
			if (this.cardState === "done" && this.resultText.trim().length > 0) {
				speakMenu.addClass("is-open");
			}
		};
		const scheduleHideSpeakMenu = () => {
			this.speakMenuHideTimer = clearManagedTimer(this.speakMenuHideTimer);
			const id = win.setTimeout(() => {
				this.speakMenuHideTimer = null;
				speakMenu.removeClass("is-open");
			}, SPEAK_MENU_LEAVE_DEBOUNCE_MS);
			this.speakMenuHideTimer = { win, id };
		};

		// Unified hover hit-zone with 150ms leave debounce across button + popup menu.
		speakWrap.addEventListener("mouseenter", cancelHideSpeakMenu);
		speakWrap.addEventListener("mouseleave", scheduleHideSpeakMenu);
		speakMenu.addEventListener("mouseenter", cancelHideSpeakMenu);
		speakMenu.addEventListener("mouseleave", scheduleHideSpeakMenu);

		speakBtn.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		speakBtn.addEventListener("click", () => {
			if (this.speech.isSpeaking("source") || this.speech.isSpeaking("translation")) {
				this.speech.stop();
				return;
			}
			this.toggleCardSpeech(win, "translation");
		});

		speakSourceItem.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		speakSourceItem.addEventListener("click", () => {
			this.closeSpeakMenuImmediate();
			this.toggleCardSpeech(win, "source");
		});

		speakTransItem.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		speakTransItem.addEventListener("click", () => {
			this.closeSpeakMenuImmediate();
			this.toggleCardSpeech(win, "translation");
		});

		const errorActionBtn = footer.createEl("button", {
			cls: "sa-inapp-card-btn is-primary sa-inapp-error-action-btn is-hidden",
			text: "↻ 重试",
			attr: { type: "button", "aria-label": "重试当前请求" },
		});
		errorActionBtn.disabled = true;
		errorActionBtn.addEventListener("mousedown", (ev: MouseEvent) => {
			ev.preventDefault();
		});
		errorActionBtn.addEventListener("click", () => {
			this.handleCardErrorActionClick(win);
		});

		this.cardEl = card;
		this.cardTitleEl = titleEl;
		this.cardHeaderStatusEl = headerStatusEl;
		this.cardLangSelectEl = langSelect;
		this.cardBodyEl = bodyEl;
		this.cardStatusEl = statusEl;
		this.cardStatusTextEl = statusTextEl;
		this.cardTextEl = textEl;
		this.cardErrorEl = errorEl;
		this.cardNoteEl = noteEl;
		this.cardCopyBtnEl = copyBtn;
		this.cardReplaceBtnEl = replaceBtn;
		this.cardSpeakWrapEl = speakWrap;
		this.cardSpeakBtnEl = speakBtn;
		this.cardSpeakMenuEl = speakMenu;
		this.cardSpeakSourceItemEl = speakSourceItem;
		this.cardSpeakTransItemEl = speakTransItem;
		this.cardErrorActionBtnEl = errorActionBtn;
	}

	private handleCardErrorActionClick(win: Window): void {
		if (!this.cardVisible || this.cardState !== "error") return;

		if (this.cardErrorAction === "open_settings") {
			const tab = this.cardErrorSettingsTab;
			this.host.onCancelAiAction();
			this.speech.stop();
			this.dismissAll();
			this.host.onOpenSettings(tab);
			return;
		}

		if (this.cardErrorAction === "retry") {
			if (this.retryPending) return;
			this.retryPending = true;
			if (this.cardErrorActionBtnEl) {
				this.cardErrorActionBtnEl.disabled = true;
				this.cardErrorActionBtnEl.addClass("is-hidden");
			}
			if (this.cardHeaderStatusEl) {
				this.cardHeaderStatusEl.setText("重试中…");
				this.cardHeaderStatusEl.removeClass("is-hidden", "is-error");
			}
			this.retryWatchdogTimer = clearManagedTimer(this.retryWatchdogTimer);
			const id = win.setTimeout(() => {
				this.retryWatchdogTimer = null;
				if (
					this.retryPending &&
					this.cardVisible &&
					this.cardState === "error" &&
					this.cardErrorAction === "retry"
				) {
					this.retryPending = false;
					if (this.cardHeaderStatusEl) {
						this.cardHeaderStatusEl.setText("重试无响应");
						this.cardHeaderStatusEl.removeClass("is-hidden");
						this.cardHeaderStatusEl.addClass("is-error");
					}
					if (this.cardErrorActionBtnEl) {
						this.cardErrorActionBtnEl.setText("↻ 重试");
						this.cardErrorActionBtnEl.setAttr("aria-label", "重试当前请求");
						this.cardErrorActionBtnEl.disabled = false;
						this.cardErrorActionBtnEl.removeClass("is-hidden");
					}
				}
			}, RETRY_WATCHDOG_MS);
			this.retryWatchdogTimer = { win, id };
			this.host.onRetry();
		}
	}

	private populateLanguageSelect(mode: CardActionMode, targetLangCode: string, targetLangLabel: string): void {
		if (!this.cardLangSelectEl) return;
		this.cardLangSelectEl.empty();

		if (mode === "optimize_prompt") {
			this.cardLangSelectEl.addClass("is-hidden");
			return;
		}
		this.cardLangSelectEl.removeClass("is-hidden");

		let hasTarget = false;
		for (const lang of QUICK_CARD_LANGUAGES) {
			this.cardLangSelectEl.createEl("option", {
				value: lang.code,
				text: lang.label,
			});
			if (lang.code === targetLangCode) {
				hasTarget = true;
			}
		}

		if (targetLangCode && !hasTarget) {
			const fallbackLabel = targetLangLabel || getLanguage(targetLangCode)?.label || targetLangCode;
			this.cardLangSelectEl.createEl("option", {
				value: targetLangCode,
				text: fallbackLabel,
			});
		}

		if (targetLangCode) {
			this.cardLangSelectEl.value = targetLangCode;
		}
	}

	private async handleCardCopy(win: Window): Promise<void> {
		if (!this.resultText) return;
		const copied = await writeClipboardText(win, this.resultText);
		if (!copied) {
			this.host.onDiagnostic("inapp_copy_failed", "clipboard-write-failed");
			return;
		}

		if (this.cardCopyBtnEl) {
			this.cardCopyBtnEl.setText("✓ 已复制");
			this.cardCopyBtnEl.addClass("is-copied");
		}
		this.cardCopyTimer = clearManagedTimer(this.cardCopyTimer);
		const id = win.setTimeout(() => {
			this.cardCopyTimer = null;
			this.resetCardCopyButton();
		}, CARD_COPY_FEEDBACK_MS);
		this.cardCopyTimer = { win, id };
	}

	private resetCardCopyButton(): void {
		if (!this.cardCopyBtnEl) return;
		this.cardCopyBtnEl.setText("⎘ 复制");
		this.cardCopyBtnEl.removeClass("is-copied");
	}

	private handleCardReplace(win: Window): void {
		if (this.cardState !== "done" || !this.cardEditable || !this.resultText) return;
		this.restoreSavedFocusIfNeeded(win);
		const res = this.host.onReplaceText(this.resultText);
		if (res.ok) {
			this.speech.stop();
			this.dismissAll();
			return;
		}
		this.host.onDiagnostic("inapp_replace_failed", res.reason);
		if (this.cardErrorEl) {
			this.cardErrorEl.setText(`替换失败：${res.reason}`);
			this.cardErrorEl.removeClass("is-hidden");
		}
	}

	private toggleCardSpeech(win: Window, target: "source" | "translation"): void {
		if (this.speech.isSpeaking(target)) {
			this.speech.stop();
			return;
		}
		const rawText = target === "source" ? this.sourceText : this.resultText;
		const text = target === "translation" ? stripMarkdownForSpeech(rawText) : rawText;
		if (!text.trim()) return;

		let langHint: string | null;
		if (target === "source") {
			langHint = this.sourceLangCode ?? detectLanguage(text).language?.code ?? null;
		} else {
			const explicitTargetLang =
				this.targetLangCode && this.targetLangCode !== "auto" ? this.targetLangCode : null;
			langHint =
				this.cardMode === "optimize_prompt"
					? (detectLanguage(text).language?.code ?? this.sourceLangCode)
					: (explicitTargetLang ?? detectLanguage(text).language?.code ?? null);
		}

		const settings = this.host.getSettings();
		this.speech.speak(win, text, target, langHint, settings.ttsRate, settings.ttsVolume, settings.ttsVoice);
	}

	private closeSpeakMenuImmediate(): void {
		this.speakMenuHideTimer = clearManagedTimer(this.speakMenuHideTimer);
		this.cardSpeakMenuEl?.removeClass("is-open");
	}

	private syncSpeechButtonStates(): void {
		const speakingSelection = this.speech.isSpeaking("selection");
		const speakPillBtn = this.pillActionButtons.get("speak");
		if (speakPillBtn) {
			speakPillBtn.empty();
			if (speakingSelection) {
				speakPillBtn.createSpan({ cls: "sa-inapp-btn-icon", text: "■" });
				speakPillBtn.createSpan({ cls: "sa-inapp-btn-label", text: "停止" });
				speakPillBtn.addClass("is-speaking");
				speakPillBtn.setAttr("aria-label", "停止朗读");
			} else {
				const meta = BUILTIN_TOOLBAR_META.speak;
				speakPillBtn.createSpan({ cls: "sa-inapp-btn-icon", text: meta.icon });
				speakPillBtn.createSpan({ cls: "sa-inapp-btn-label", text: meta.label });
				speakPillBtn.removeClass("is-speaking");
				speakPillBtn.setAttr("aria-label", meta.ariaLabel);
			}
		}

		if (this.pillVisible && !this.pillPreviewMode) {
			if (speakingSelection) {
				if (this.isActionDirectlyVisibleInPill("speak")) {
					if (this.hoverPinnedForSpeaking || (this.hoverPillVisible && this.hoverActiveSubId === "speak")) {
						this.closeHoverPill(true);
					}
				} else {
					const hostId =
						!this.pillExpanded && this.pillDisplayMode !== "select_all"
							? this.findVisibleHoverHostForSubAction("speak")
							: null;
					if (hostId) {
						this.hoverPinnedForSpeaking = true;
						this.showHoverPillForHost(hostId, "speak");
					} else {
						this.closeHoverPill(true);
						if (
							!this.pillExpanded &&
							this.pillOverflowEl &&
							this.pillMoreBtnEl &&
							!this.pillMoreBtnEl.hasClass("is-hidden")
						) {
							this.pillExpanded = true;
							this.syncPillOverflowUi();
							this.syncPillHoverIndicators();
							this.reclampPillInViewport();
						}
					}
				}
			} else if (this.hoverPinnedForSpeaking || (this.hoverPillVisible && this.hoverActiveSubId === "speak")) {
				this.hoverPinnedForSpeaking = false;
				this.closeHoverPill(true);
			} else if (this.hoverPillVisible) {
				this.renderHoverPillButtonVisual();
			}
		} else if (!speakingSelection && this.hoverPinnedForSpeaking) {
			this.hoverPinnedForSpeaking = false;
			this.closeHoverPill(true);
		}

		const speakingSource = this.speech.isSpeaking("source");
		const speakingTrans = this.speech.isSpeaking("translation");
		const speakingCard = speakingSource || speakingTrans;
		const resultNoun = getCardResultNoun(this.cardMode);

		if (this.cardSpeakBtnEl) {
			this.cardSpeakBtnEl.setText(speakingCard ? "■ 停止" : "🔊 朗读");
			this.cardSpeakBtnEl.toggleClass("is-speaking", speakingCard);
			this.cardSpeakBtnEl.setAttr("aria-label", speakingCard ? "停止朗读" : "朗读结果");
		}
		if (this.cardSpeakSourceItemEl) {
			this.cardSpeakSourceItemEl.setText(speakingSource ? "■ 停止原文" : "▶ 播放原文");
			this.cardSpeakSourceItemEl.toggleClass("is-speaking", speakingSource);
		}
		if (this.cardSpeakTransItemEl) {
			this.cardSpeakTransItemEl.setText(speakingTrans ? `■ 停止${resultNoun}` : `▶ 播放${resultNoun}`);
			this.cardSpeakTransItemEl.toggleClass("is-speaking", speakingTrans);
		}
	}

	// ── Dragging & positioning ────────────────────────────────────────────

	private beginPillDrag(win: Window, downEv: MouseEvent, isGrip: boolean): void {
		if (!this.pillEl) return;
		if (this.activeDragCleanup) {
			this.activeDragCleanup();
			this.activeDragCleanup = null;
		}

		const startX = downEv.clientX;
		const startY = downEv.clientY;
		const originX = this.pillPos.x;
		const originY = this.pillPos.y;
		const threshold = isGrip ? PILL_GRIP_DRAG_THRESHOLD_PX : PILL_BUTTON_DRAG_THRESHOLD_PX;
		let moved = false;

		const onMove = (moveEv: MouseEvent) => {
			const dx = moveEv.clientX - startX;
			const dy = moveEv.clientY - startY;
			if (!moved && Math.hypot(dx, dy) < threshold) return;
			if (!moved) {
				moved = true;
				this.pillDragging = true;
				this.closeHoverPill(false);
			}
			if (!this.pillEl) return;
			this.pillEl.addClass("is-dragging");
			const rect = this.pillEl.getBoundingClientRect();
			const clamped = clampDraggedPosition(
				originX + dx,
				originY + dy,
				{ width: rect.width, height: rect.height },
				{ width: win.innerWidth, height: win.innerHeight },
			);
			this.pillPos = clamped;
			this.applyPillPosition(clamped);
		};

		const stopDrag = () => {
			win.removeEventListener("mousemove", onMove, true);
			win.removeEventListener("mouseup", stopDrag, true);
			win.removeEventListener("blur", stopDrag);
			this.activeDragCleanup = null;
			this.pillDragging = false;
			this.pillEl?.removeClass("is-dragging");
			if (moved) {
				this.suppressNextPillClick = true;
				this.clickSuppressTimer = clearManagedTimer(this.clickSuppressTimer);
				const id = win.setTimeout(() => {
					this.clickSuppressTimer = null;
					this.suppressNextPillClick = false;
				}, 0);
				this.clickSuppressTimer = { win, id };
				if (this.hoverPinnedForSpeaking && this.speech.isSpeaking("selection")) {
					this.syncSpeechButtonStates();
				}
			}
		};

		win.addEventListener("mousemove", onMove, true);
		win.addEventListener("mouseup", stopDrag, true);
		win.addEventListener("blur", stopDrag);
		this.activeDragCleanup = stopDrag;
	}

	private consumeSuppressedPillClick(): boolean {
		if (!this.suppressNextPillClick) return false;
		this.suppressNextPillClick = false;
		this.clickSuppressTimer = clearManagedTimer(this.clickSuppressTimer);
		return true;
	}

	private beginCardDrag(win: Window, downEv: MouseEvent): void {
		if (!this.cardEl) return;
		if (this.activeDragCleanup) {
			this.activeDragCleanup();
			this.activeDragCleanup = null;
		}

		const startX = downEv.clientX;
		const startY = downEv.clientY;
		const originX = this.cardPos.x;
		const originY = this.cardPos.y;
		this.cardEl.addClass("is-dragging");

		const onMove = (moveEv: MouseEvent) => {
			if (!this.cardEl) return;
			const rect = this.cardEl.getBoundingClientRect();
			const clamped = clampDraggedPosition(
				originX + (moveEv.clientX - startX),
				originY + (moveEv.clientY - startY),
				{ width: rect.width, height: rect.height },
				{ width: win.innerWidth, height: win.innerHeight },
			);
			this.cardPos = clamped;
			this.cardHasManualPos = true;
			this.applyCardPosition(clamped);
		};

		const stopDrag = () => {
			win.removeEventListener("mousemove", onMove, true);
			win.removeEventListener("mouseup", stopDrag, true);
			win.removeEventListener("blur", stopDrag);
			this.activeDragCleanup = null;
			this.cardEl?.removeClass("is-dragging");
		};

		win.addEventListener("mousemove", onMove, true);
		win.addEventListener("mouseup", stopDrag, true);
		win.addEventListener("blur", stopDrag);
		this.activeDragCleanup = stopDrag;
	}

	private applyPillPosition(pos: Point2D): void {
		this.pillEl?.setCssProps({
			"--sa-x": `${pos.x}px`,
			"--sa-y": `${pos.y}px`,
		});
	}

	private applyCardPosition(pos: Point2D): void {
		this.cardEl?.setCssProps({
			"--sa-x": `${pos.x}px`,
			"--sa-y": `${pos.y}px`,
		});
	}

	private reclampPillInViewport(): void {
		if (!this.pillEl || !this.activeOverlayWin || !this.pillVisible) return;
		const rect = this.pillEl.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		this.pillPos = clampDraggedPosition(
			this.pillPos.x,
			this.pillPos.y,
			{ width: rect.width, height: rect.height },
			{ width: this.activeOverlayWin.innerWidth, height: this.activeOverlayWin.innerHeight },
		);
		this.applyPillPosition(this.pillPos);
	}

	private reclampCardInViewport(): void {
		if (!this.cardEl || !this.activeOverlayWin || !this.cardVisible) return;
		const rect = this.cardEl.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		this.cardPos = clampDraggedPosition(
			this.cardPos.x,
			this.cardPos.y,
			{ width: rect.width, height: rect.height },
			{ width: this.activeOverlayWin.innerWidth, height: this.activeOverlayWin.innerHeight },
		);
		this.applyCardPosition(this.cardPos);
	}

	// ── Window, focus & anchor helpers ────────────────────────────────────

	private isInsideOverlay(target: EventTarget | null): boolean {
		const node = asEventNode(target);
		if (!node) return false;
		if (this.pillEl && this.pillEl.contains(node)) return true;
		if (this.hoverPillEl && this.hoverPillEl.contains(node)) return true;
		if (this.cardEl && this.cardEl.contains(node)) return true;
		return false;
	}

	private isEventInsideOverlay(ev: Event): boolean {
		return this.isInsideOverlay(ev.target);
	}

	private resolveTargetWindow(): Window {
		const candidate = getDefaultActiveWindow();
		if (this.attachedWindows.has(candidate)) return candidate;
		if (this.activeOverlayWin && this.activeOverlayWin.document) return this.activeOverlayWin;
		return candidate;
	}

	private captureSavedFocus(win: Window): void {
		const activeEl = asHtmlElement(win.document.activeElement);
		if (!activeEl) return;
		if (this.isInsideOverlay(activeEl)) return;
		this.savedFocusEl = activeEl;
		this.savedEditableRange = null;
		if (activeEl.isContentEditable && !activeEl.closest(".cm-editor")) {
			const sel = win.getSelection();
			if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
				try {
					const range = sel.getRangeAt(0);
					if (activeEl.contains(range.commonAncestorContainer)) {
						this.savedEditableRange = range.cloneRange();
					}
				} catch {
					this.savedEditableRange = null;
				}
			}
		}
	}

	private restoreSavedFocusIfNeeded(win: Window): void {
		const activeEl = asHtmlElement(win.document.activeElement);
		const insideOverlay = Boolean(activeEl && this.isInsideOverlay(activeEl));
		const shouldRestoreFocus = !activeEl || activeEl === win.document.body || insideOverlay;
		if (shouldRestoreFocus && this.savedFocusEl?.isConnected) {
			try {
				this.savedFocusEl.focus({ preventScroll: true });
			} catch {
				// Ignore focus restore errors if element is no longer focusable.
			}
		}
		if (
			shouldRestoreFocus &&
			this.savedEditableRange &&
			this.savedFocusEl?.isConnected &&
			this.savedFocusEl.isContentEditable &&
			this.savedEditableRange.startContainer.isConnected &&
			this.savedEditableRange.endContainer.isConnected &&
			this.savedFocusEl.contains(this.savedEditableRange.commonAncestorContainer)
		) {
			const sel = win.getSelection();
			if (sel) {
				try {
					sel.removeAllRanges();
					sel.addRange(this.savedEditableRange.cloneRange());
				} catch {
					// Ignore stale range restore errors.
				}
			}
		}
	}

	private computeCenterUpperAnchor(win: Window): AnchorBox {
		const cx = Math.round(win.innerWidth / 2);
		const cy = Math.round(win.innerHeight * 0.24);
		return { left: cx - 40, top: cy - 12, right: cx + 40, bottom: cy + 12 };
	}

	private computeFocusedEditableAnchor(win: Window): AnchorBox {
		const vw = Math.max(0, win.innerWidth || 0);
		const vh = Math.max(0, win.innerHeight || 0);
		const clampTopBand = (box: AnchorBox): AnchorBox => {
			const left = vw > 0 ? Math.max(0, Math.min(vw, box.left)) : box.left;
			const right = vw > 0 ? Math.max(0, Math.min(vw, box.right)) : box.right;
			const top = vh > 0 ? Math.max(0, Math.min(vh, box.top)) : box.top;
			const rawBottom = vh > 0 ? Math.max(0, Math.min(vh, box.bottom)) : box.bottom;
			const bottom = Math.min(rawBottom, top + MAX_SELECT_ALL_ANCHOR_HEIGHT);
			return {
				left,
				top,
				right: Math.max(left, right),
				bottom: Math.max(top, bottom),
			};
		};

		const activeEl = asHtmlElement(win.document.activeElement);
		if (activeEl) {
			const tag = activeEl.tagName.toUpperCase();
			if (tag === "INPUT" || tag === "TEXTAREA") {
				const r = activeEl.getBoundingClientRect();
				if (r.width > 0 || r.height > 0) {
					return clampTopBand({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
				}
			}
		}

		return clampTopBand(this.computeSelectionAnchor(win));
	}

	private computeSelectionAnchor(win: Window, fallbackPoint?: Point2D): AnchorBox {
		const sel = win.getSelection();
		if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
			try {
				const range = sel.getRangeAt(0);
				const rect = range.getBoundingClientRect();
				if (rect.width > 0 || rect.height > 0) {
					return {
						left: rect.left,
						top: rect.top,
						right: rect.right,
						bottom: rect.bottom,
					};
				}
				const clientRects = range.getClientRects();
				for (let i = 0; i < clientRects.length; i += 1) {
					const r = clientRects.item(i);
					if (r && (r.width > 0 || r.height > 0)) {
						return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
					}
				}
			} catch {
				// Fall through to activeElement / pointer anchor.
			}
		}

		const activeEl = asHtmlElement(win.document.activeElement);
		if (activeEl) {
			const tag = activeEl.tagName.toUpperCase();
			if (tag === "INPUT" || tag === "TEXTAREA") {
				const inputRect = activeEl.getBoundingClientRect();
				if (fallbackPoint) {
					const px = Math.max(inputRect.left, Math.min(inputRect.right, fallbackPoint.x));
					const py = Math.max(inputRect.top, Math.min(inputRect.bottom, fallbackPoint.y));
					return { left: px - 16, top: py - 16, right: px + 16, bottom: py + 8 };
				}
				if (inputRect.width > 0 || inputRect.height > 0) {
					return {
						left: inputRect.left,
						top: inputRect.top,
						right: inputRect.right,
						bottom: inputRect.bottom,
					};
				}
			}
		}

		if (fallbackPoint) {
			return {
				left: fallbackPoint.x - 14,
				top: fallbackPoint.y - 18,
				right: fallbackPoint.x + 14,
				bottom: fallbackPoint.y + 6,
			};
		}

		const cx = Math.round(win.innerWidth / 2);
		const cy = Math.round(win.innerHeight * 0.34);
		return { left: cx - 40, top: cy - 12, right: cx + 40, bottom: cy + 12 };
	}
}
