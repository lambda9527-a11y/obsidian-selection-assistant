import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { App, Component, MarkdownRenderer, Notice } from "obsidian";
import type { ApiKeys } from "./connection.ts";
import {
	CARD_BASE_HEIGHT,
	CARD_BASE_WIDTH,
	CARD_MAX_BASE_HEIGHT,
	CARD_MAX_BASE_WIDTH,
	CARD_MIN_HEIGHT,
	CARD_MIN_WIDTH,
	clampCardBaseDimensions,
	clampCardDimensionsToWorkArea,
	computeCursorAnchoredPosition,
	computeRememberedCardPosition,
	computeScaledCardDimensions,
	isProgrammaticMoveEcho,
	isProgrammaticResizeEcho,
	isValidSavedCardCoordinate,
	type ScreenRect,
} from "./cursor-position.ts";
import { parseHotkeySpec } from "./hotkey.ts";
import {
	escapePlainHtml,
	neutralizeUnsafeRawHtmlInMarkdown,
	normalizeExternalBrowserUrl,
	sanitizeRenderedDomInPlace,
} from "./html-sanitize.ts";
import { SUPPORTED_LANGUAGES, getLanguageLabel } from "./languages.ts";
import { groupModelsByProvider, type ModelProviderGroup } from "./models.ts";
import { ensureFloatingPreloadFile } from "./preload-bootstrap.ts";
import { isFloatingTranslationPaused, type FloatingSessionStore } from "./session-store.ts";
import {
	TEXT_ZOOM_DEFAULT_PCT,
	TEXT_ZOOM_MAX_PCT,
	TEXT_ZOOM_MIN_PCT,
	TEXT_ZOOM_STEP_PCT,
	clampTranslatedTextScalePct,
	stepTranslatedTextScalePct,
} from "./text-zoom.ts";
import type {
	FloatingCompanionSettings,
	FloatingSession,
	FloatingThemeMode,
	HotkeySpec,
	ModelCatalogState,
} from "./types.ts";

export {
	CARD_BASE_HEIGHT,
	CARD_BASE_WIDTH,
	CARD_MAX_BASE_HEIGHT,
	CARD_MAX_BASE_WIDTH,
	CARD_MIN_HEIGHT,
	CARD_MIN_WIDTH,
	clampCardBaseDimensions,
	computeScaledCardDimensions,
};
export function resolveFloatingWindowAlwaysOnTop(isPinned: boolean | undefined): boolean {
	return Boolean(isPinned);
}

const STREAM_RENDER_THROTTLE_MS = 60;

interface ElectronWorkArea {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface ElectronScreenLike {
	getCursorScreenPoint(): { x: number; y: number };
	getDisplayNearestPoint(point: { x: number; y: number }): { workArea: ElectronWorkArea };
	getDisplayMatching?(rect: ScreenRect): { workArea: ElectronWorkArea };
}

interface ElectronWebContentsIpcLike {
	on(channel: string, listener: (_event: unknown, payload: unknown) => void): void;
	removeAllListeners?(channel?: string): void;
}

interface ElectronFloatingWebContentsLike {
	ipc: ElectronWebContentsIpcLike;
	send(channel: string, payload: unknown): void;
	isDestroyed(): boolean;
	setZoomFactor?(factor: number): void;
	getZoomFactor?(): number;
	setBackgroundThrottling?(allowed: boolean): void;
	setWindowOpenHandler?(handler: () => { action: "deny" }): void;
	executeJavaScript?<T = unknown>(code: string, userGesture?: boolean): Promise<T>;
	on?(event: string, listener: (ev: { preventDefault: () => void }, url: string) => void): void;
}

interface ElectronFloatingBrowserWindowLike {
	readonly webContents: ElectronFloatingWebContentsLike;
	loadURL(url: string): Promise<void>;
	show(): void;
	focus(): void;
	close(): void;
	destroy(): void;
	isDestroyed(): boolean;
	isFocused(): boolean;
	isVisible(): boolean;
	setAlwaysOnTop(flag: boolean, level?: string): void;
	isAlwaysOnTop(): boolean;
	getBounds(): ScreenRect;
	setBounds(bounds: ScreenRect, animate?: boolean): void;
	setPosition(x: number, y: number, animate?: boolean): void;
	setBackgroundColor?(backgroundColor: string): void;
	getNativeWindowHandle(): Uint8Array | Buffer;
	on(event: string, listener: () => void): void;
}

type BrowserWindowConstructor = new (
	options: Record<string, unknown>,
) => ElectronFloatingBrowserWindowLike;

interface ElectronNativeThemeLike {
	readonly shouldUseDarkColors?: boolean;
}

interface ElectronRemoteLike {
	BrowserWindow?: BrowserWindowConstructor;
	screen?: ElectronScreenLike;
	nativeTheme?: ElectronNativeThemeLike;
}

export interface DesktopFloatingHost {
	readonly app: App;
	readonly settings: FloatingCompanionSettings;
	readonly store: FloatingSessionStore;
	readonly preloadPath: string;
	getApiKeys(): ApiKeys;
	getModelCatalog(): ModelCatalogState;
	refreshAvailableModels(opts?: { force?: boolean; silent?: boolean }): Promise<ModelCatalogState>;
	setSelectedModel(modelId: string, opts?: { retranslateSessionId?: string }): Promise<void>;
	setTranslationTextScalePct(nextPct: number): Promise<number>;
	focusViaHelper(hwnd: number, topmost: boolean): void;
	setTopmostViaHelper(hwnd: number, topmost: boolean): void;
	syncFloatingCardHwnds(hwnds: readonly number[]): void;
	setFloatingThemeMode(mode: FloatingThemeMode): Promise<void>;
	savePreferredFloatingCardSize(outerWidth: number, outerHeight: number): Promise<void>;
	savePreferredFloatingCardPosition(x: number, y: number): Promise<void>;
	readClipboardText(): Promise<{
		text: string;
		hasRichFormat: boolean;
		clipboardExcludedByOs: boolean;
	}>;
	writeClipboardText(text: string): Promise<void>;
	openExternalUrl(rawUrl: string): Promise<boolean>;
	spawnParallelFloatingCard(opts?: { isIncognito?: boolean }): Promise<void>;
	dockFloatingSessionToSidebar(sessionId: string): Promise<void>;
	saveSessionToVault(sessionId: string): Promise<void>;
	speakText(text: string): void;
	openPluginSettings(tab?: "floating" | "translation"): void;
	onCardHotkeyToggle(sessionId: string): Promise<void>;
	onFloatingCardClosed(): void;
}

interface ManagedFloatingCard {
	sessionId: string;
	bw: ElectronFloatingBrowserWindowLike;
	hwnd: number;
	isReady: boolean;
	closingSilently: boolean;
	sourceCollapsed: boolean;
	hasCustomSize: boolean;
	baseWidth: number;
	baseHeight: number;
	appliedScalePct: number;
	appliedPinned: boolean;
	wasCascadedOnOpen: boolean;
	positionResetWhileOpen: boolean;
	lastProgrammaticSize: { width: number; height: number } | null;
	lastProgrammaticPos: { x: number; y: number } | null;
	ignoreResizeUntil: number;
	ignoreMoveUntil: number;
	resizeSaveTimer: number | null;
	moveSaveTimer: number | null;
	dragState: {
		startCursorX: number;
		startCursorY: number;
		startWinX: number;
		startWinY: number;
		width: number;
		height: number;
		moved: boolean;
	} | null;
	lastDragAppliedPos: { x: number; y: number } | null;
	pendingToast: string | null;
	lastSentModelSig: string | null;
	lastMarkdownSource: string | null;
	renderedHtml: string;
	renderComp: Component | null;
	renderTimer: number | null;
	lastRenderAt: number;
	renderSeq: number;
}

interface CardThemeTokens {
	isDark: boolean;
	bgPrimary: string;
	bgSecondary: string;
	bgModifierHover: string;
	border: string;
	textNormal: string;
	textMuted: string;
	accent: string;
	onAccent: string;
}

function getElectronRemote(): ElectronRemoteLike | null {
	try {
		const req = (window as unknown as { require?: (id: string) => unknown }).require;
		if (typeof req !== "function") return null;
		const el = req("electron") as { remote?: ElectronRemoteLike } | null;
		if (el?.remote?.BrowserWindow) {
			return el.remote;
		}
		const remotePkg = req("@electron/remote") as ElectronRemoteLike | null;
		return remotePkg?.BrowserWindow ? remotePkg : null;
	} catch {
		return null;
	}
}

function readNativeHwnd(handle: Uint8Array | Buffer | undefined | null): number {
	if (!handle || handle.byteLength < 4) return 0;
	const view = new DataView(handle.buffer, handle.byteOffset, handle.byteLength);
	if (handle.byteLength >= 8) {
		return Number(view.getBigUint64(0, true));
	}
	return view.getUint32(0, true);
}

function isSystemDarkTheme(): boolean {
	const rem = getElectronRemote();
	if (typeof rem?.nativeTheme?.shouldUseDarkColors === "boolean") {
		return rem.nativeTheme.shouldUseDarkColors;
	}
	try {
		if (typeof window.matchMedia === "function") {
			return window.matchMedia("(prefers-color-scheme: dark)").matches;
		}
	} catch {
		// Fall back to Obsidian body class.
	}
	return document.body.classList.contains("theme-dark");
}

function readThemeTokens(mode: FloatingThemeMode): CardThemeTokens {
	const obsidianIsDark = document.body.classList.contains("theme-dark");
	const targetIsDark =
		mode === "dark" ? true : mode === "light" ? false : isSystemDarkTheme();
	const cs = getComputedStyle(document.body);
	const pick = (prop: string, fallback: string): string => {
		const v = cs.getPropertyValue(prop).trim();
		return v || fallback;
	};
	const accent = pick("--interactive-accent", targetIsDark ? "#6366f1" : "#4f46e5");
	const onAccent = pick("--text-on-accent", "#ffffff");

	if (targetIsDark === obsidianIsDark) {
		return {
			isDark: targetIsDark,
			bgPrimary: pick("--background-primary", targetIsDark ? "#1e1e24" : "#ffffff"),
			bgSecondary: pick("--background-secondary", targetIsDark ? "#16161c" : "#f5f6f8"),
			bgModifierHover: pick(
				"--background-modifier-hover",
				targetIsDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)",
			),
			border: pick("--background-modifier-border", targetIsDark ? "#323440" : "#dcdfe6"),
			textNormal: pick("--text-normal", targetIsDark ? "#e6e8ee" : "#1d2129"),
			textMuted: pick("--text-muted", targetIsDark ? "#9aa0b0" : "#6b7280"),
			accent,
			onAccent,
		};
	}

	if (targetIsDark) {
		return {
			isDark: true,
			bgPrimary: "#1e1e24",
			bgSecondary: "#16161c",
			bgModifierHover: "rgba(255,255,255,0.08)",
			border: "#323440",
			textNormal: "#e6e8ee",
			textMuted: "#9aa0b0",
			accent,
			onAccent,
		};
	}

	return {
		isDark: false,
		bgPrimary: "#ffffff",
		bgSecondary: "#f5f6f8",
		bgModifierHover: "rgba(0,0,0,0.06)",
		border: "#dcdfe6",
		textNormal: "#1d2129",
		textMuted: "#6b7280",
		accent,
		onAccent,
	};
}

function formatSourceKindLabel(session: Pick<FloatingSession, "sourceKind" | "actionMode" | "visionImage" | "sourceText">): string {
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

function buildFloatingCardHtml(cspNonce: string): string {
	const langOptionsHtml = SUPPORTED_LANGUAGES.map(
		(l) => `<option value="${escapePlainHtml(l.code)}">${escapePlainHtml(l.label)}</option>`,
	).join("");

	return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${cspNonce}'; img-src data:;" />
<title>Floating Companion</title>
<style>
:root {
  color-scheme: dark;
  --bg-primary: #1e1e24;
  --bg-secondary: #16161c;
  --bg-hover: rgba(255,255,255,0.08);
  --border-color: #323440;
  --text-normal: #e6e8ee;
  --text-muted: #9aa0b0;
  --accent: #6366f1;
  --on-accent: #ffffff;
  --fc-font-scale: 1;
  --fc-zoom-factor: 1;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
  background: var(--bg-primary);
  color: var(--text-normal);
  user-select: none;
}
body {
  cursor: move;
}
::-webkit-scrollbar {
  cursor: default;
}
.card-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  padding: calc(5px / var(--fc-zoom-factor, 1));
  border: calc(1.5px / var(--fc-zoom-factor, 1)) solid var(--border-color);
  background: var(--bg-secondary);
}
.card-inner {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  border-radius: 5px;
  border: calc(1px / var(--fc-zoom-factor, 1)) solid var(--border-color);
  background: var(--bg-primary);
  overflow: hidden;
}
/* Visual bottom-right resize corner cue; pointer-events: none passes straight to native Win32 HTBOTTOMRIGHT */
.resize-grip {
  position: fixed;
  right: calc(2px / var(--fc-zoom-factor, 1));
  bottom: calc(2px / var(--fc-zoom-factor, 1));
  width: calc(11px / var(--fc-zoom-factor, 1));
  height: calc(11px / var(--fc-zoom-factor, 1));
  pointer-events: none;
  z-index: 90;
  opacity: 0.6;
  background:
    linear-gradient(135deg, transparent 52%, var(--text-muted) 52%, var(--text-muted) 61%, transparent 61%, transparent 74%, var(--text-muted) 74%, var(--text-muted) 83%, transparent 83%);
}
.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 5px;
  min-height: 38px;
  padding: 5px 8px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-color);
}
.hdr-left, .hdr-lang, .hdr-right {
  display: flex;
  align-items: center;
  gap: 4px;
}
.hdr-left, .hdr-right {
  flex-shrink: 0;
}
.hdr-lang {
  flex: 1 1 120px;
  min-width: 0;
}
.badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--bg-hover);
  color: var(--text-muted);
  white-space: nowrap;
}
.badge-window {
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--accent);
}
.badge-incognito {
  background: rgba(239, 68, 68, 0.16);
  color: #ef4444;
}
.detected-lang {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 78px;
}
.lang-arrow {
  font-size: 11px;
  color: var(--text-muted);
}
select.lang-select, select.theme-select {
  height: 24px;
  min-width: 0;
  max-width: 106px;
  padding: 0 4px;
  font-size: 11px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  background: var(--bg-primary);
  color: var(--text-normal);
  outline: none;
}
select.lang-select {
  flex: 0 1 104px;
}
select.theme-select {
  max-width: 96px;
  flex-shrink: 0;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 7px;
  font-size: 11.5px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  background: var(--bg-primary);
  color: var(--text-normal);
  cursor: pointer;
  white-space: nowrap;
}
.btn:hover:not(:disabled) {
  background: var(--bg-hover);
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.btn-icon {
  width: 24px;
  padding: 0;
  font-size: 12.5px;
}
.btn.is-active {
  background: var(--accent);
  color: var(--on-accent);
  border-color: var(--accent);
}
.btn-primary {
  background: var(--accent);
  color: var(--on-accent);
  border-color: var(--accent);
}
.btn-warning {
  background: rgba(245, 158, 11, 0.18);
  border-color: rgba(245, 158, 11, 0.55);
  color: var(--text-normal);
}
.btn-close:hover {
  background: #e11d48 !important;
  border-color: #e11d48 !important;
  color: #ffffff !important;
}
.source-drawer {
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-primary);
  flex-shrink: 0;
}
.source-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 10px;
}
.source-toggle {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
  font-weight: 600;
  padding: 2px 4px;
  cursor: pointer;
}
.source-toggle:hover { color: var(--text-normal); }
.source-bar-right {
  display: flex;
  align-items: center;
  gap: 6px;
}
.char-count {
  font-size: 11px;
  color: var(--text-muted);
}
.source-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0 10px 8px;
}
.source-drawer.is-collapsed .source-body {
  display: none;
}
textarea.source-input {
  width: 100%;
  min-height: 58px;
  max-height: 140px;
  resize: vertical;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  color: var(--text-normal);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.45;
  outline: none;
  user-select: text;
}
textarea.source-input:focus {
  border-color: var(--accent);
}
.draft-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
.guard-card {
  margin: 8px 10px 0;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.10);
  flex-shrink: 0;
}
.guard-title {
  font-size: 12.5px;
  font-weight: 600;
  margin-bottom: 4px;
}
.guard-reason {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-bottom: 6px;
}
.guard-preview {
  margin: 0 0 8px;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--bg-secondary);
  font-family: Consolas, monospace;
  font-size: 11.5px;
  white-space: pre-wrap;
  word-break: break-all;
}
.guard-actions {
  display: flex;
  gap: 6px;
}
.result-area {
  flex: 1 1 auto;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 12px 14px 16px;
  font-size: calc(13.8px * var(--fc-font-scale, 1));
  line-height: 1.68;
  letter-spacing: 0.008em;
}
.bilingual-box {
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: 7px;
  border-left: 3px solid var(--accent);
  background: var(--bg-secondary);
}
.bilingual-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  margin-bottom: 3px;
}
.bilingual-text {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 0.92em;
}
details.reasoning-box {
  margin-bottom: 10px;
  padding: 6px 9px;
  border-radius: 7px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  font-size: 12px;
}
details.reasoning-box summary {
  cursor: pointer;
  color: var(--text-muted);
  font-weight: 600;
}
details.reasoning-box pre {
  margin: 6px 0 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: Consolas, monospace;
  font-size: 11.5px;
  color: var(--text-muted);
}
.empty-state {
  padding: 26px 12px;
  text-align: center;
  color: var(--text-muted);
  font-size: 12.5px;
}
.markdown-pane {
  word-break: normal;
  overflow-wrap: anywhere;
  user-select: text;
}
.markdown-pane > :first-child { margin-top: 0; }
.markdown-pane > :last-child { margin-bottom: 0; }
.markdown-pane > hr:first-child { display: none; }
.markdown-pane p {
  margin: 0 0 9px;
  line-height: 1.68;
  overflow-wrap: anywhere;
}
.markdown-pane strong {
  font-weight: 650;
  color: var(--text-normal);
}
.markdown-pane h1,
.markdown-pane h2,
.markdown-pane h3,
.markdown-pane h4,
.markdown-pane h5,
.markdown-pane h6 {
  color: var(--text-normal);
  line-height: 1.38;
  letter-spacing: -0.005em;
  overflow-wrap: anywhere;
}
.markdown-pane h1 {
  font-size: 1.26em;
  font-weight: 700;
  margin: 16px 0 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-color);
}
.markdown-pane h2 {
  font-size: 1.15em;
  font-weight: 680;
  margin: 15px 0 9px;
  padding-bottom: 5px;
  border-bottom: 1px solid color-mix(in srgb, var(--border-color) 68%, transparent);
}
.markdown-pane h3 {
  font-size: 1.05em;
  font-weight: 680;
  margin: 14px 0 8px;
  padding-left: 8px;
  border-left: 3px solid var(--accent);
}
.markdown-pane h4,
.markdown-pane h5,
.markdown-pane h6 {
  font-size: 0.98em;
  font-weight: 650;
  margin: 11px 0 6px;
}
.markdown-pane hr {
  border: none;
  height: 1px;
  background: var(--border-color);
  margin: 15px 0 13px;
  opacity: 0.72;
}
.markdown-pane hr + h1,
.markdown-pane hr + h2,
.markdown-pane hr + h3,
.markdown-pane hr + h4 {
  margin-top: 2px;
}
.markdown-pane ul,
.markdown-pane ol {
  margin: 6px 0 11px;
  padding-left: 1.5em;
}
.markdown-pane ul ul,
.markdown-pane ol ul,
.markdown-pane ul ol,
.markdown-pane ol ol {
  margin: 4px 0 6px;
  padding-left: 1.2em;
}
.markdown-pane li {
  margin: 4px 0;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.markdown-pane > ol > li {
  margin: 7px 0;
}
.markdown-pane li > p {
  margin: 0 0 4px;
}
.markdown-pane li > p:last-child {
  margin-bottom: 0;
}
.markdown-pane ol > li::marker {
  font-weight: 650;
  color: var(--accent);
}
.markdown-pane ul > li::marker {
  color: color-mix(in srgb, var(--accent) 52%, var(--text-muted));
}
.markdown-pane blockquote {
  margin: 10px 0;
  padding: 7px 12px;
  border-left: 3px solid var(--accent);
  border-radius: 0 6px 6px 0;
  background: var(--bg-secondary);
  color: var(--text-muted);
}
.markdown-pane blockquote > :first-child { margin-top: 0; }
.markdown-pane blockquote > :last-child { margin-bottom: 0; }
.markdown-pane a {
  color: var(--accent);
  font-weight: 500;
  text-decoration: none;
  border-bottom: 1px dashed color-mix(in srgb, var(--accent) 55%, transparent);
  cursor: pointer;
  overflow-wrap: anywhere;
}
.markdown-pane a:hover {
  text-decoration: none;
  border-bottom-style: solid;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}
.markdown-pane a.fc-file-link {
  display: inline;
  padding: 1px 5px;
  margin: 0 1px;
  border-radius: 4px;
  font-size: 0.89em;
  font-family: "Cascadia Code", Consolas, "PingFang SC", "Microsoft YaHei UI", monospace;
  background: color-mix(in srgb, var(--accent) 9%, var(--bg-secondary));
  border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--border-color));
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 38%, var(--border-color));
}
.markdown-pane a.fc-file-link:hover {
  background: color-mix(in srgb, var(--accent) 16%, var(--bg-secondary));
  border-color: var(--accent);
}
.markdown-pane :not(pre) > code {
  padding: 1.5px 5.5px;
  margin: 0 1.5px;
  border-radius: 4.5px;
  font-family: "Cascadia Code", "JetBrains Mono", Consolas, "SFMono-Regular", monospace;
  font-size: 0.86em;
  background: color-mix(in srgb, var(--accent) 10%, var(--bg-secondary));
  border: 1px solid color-mix(in srgb, var(--border-color) 82%, transparent);
  color: color-mix(in srgb, var(--accent) 30%, var(--text-normal));
  word-break: break-word;
}
.markdown-pane a > code {
  background: transparent;
  border: none;
  padding: 0;
  margin: 0;
  color: inherit;
}
.markdown-pane pre {
  position: relative;
  margin: 10px 0;
  padding: 28px 11px 9px;
  border-radius: 7px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  overflow-x: auto;
}
.markdown-pane pre > code {
  font-family: "Cascadia Code", "JetBrains Mono", Consolas, monospace;
  font-size: 0.88em;
  line-height: 1.55;
  background: transparent;
  border: none;
  padding: 0;
  margin: 0;
  color: inherit;
}
.markdown-pane .fc-table-wrap {
  width: 100%;
  overflow-x: auto;
  margin: 12px 0 14px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
}
.markdown-pane table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.88em;
  line-height: 1.56;
  margin: 0;
}
.markdown-pane th,
.markdown-pane td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-color);
  border-right: 1px solid var(--border-color);
  text-align: left;
  vertical-align: top;
}
.markdown-pane th:last-child,
.markdown-pane td:last-child {
  border-right: none;
}
.markdown-pane tbody tr:last-child td {
  border-bottom: none;
}
.markdown-pane th {
  background: var(--bg-secondary);
  color: var(--text-normal);
  font-weight: 650;
  border-bottom-width: 1.5px;
  vertical-align: middle;
  white-space: nowrap;
}
.markdown-pane td {
  min-width: 64px;
  max-width: 22em;
  overflow-wrap: anywhere;
  word-break: normal;
}
.markdown-pane table.is-wide-table td:not(.is-col-index):not(.is-col-compact) {
  min-width: 170px;
}
.markdown-pane th.is-col-index,
.markdown-pane td.is-col-index {
  min-width: 2.3em;
  width: 2.7em;
  max-width: 3.6em;
  text-align: center;
  white-space: nowrap;
  font-weight: 650;
  color: var(--text-muted);
}
.markdown-pane th.is-col-compact,
.markdown-pane td.is-col-compact {
  min-width: 120px;
  max-width: 175px;
}
.markdown-pane tbody tr:nth-child(even) {
  background: color-mix(in srgb, var(--bg-secondary) 44%, transparent);
}
.markdown-pane tbody tr:hover {
  background: color-mix(in srgb, var(--accent) 7%, var(--bg-secondary));
}
.fc-code-copy-btn {
  position: absolute;
  top: 5px;
  right: 6px;
  height: 20px;
  padding: 0 7px;
  font-size: 10.5px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  border-radius: 5px;
  border: 1px solid var(--border-color);
  background: var(--bg-primary);
  color: var(--text-muted);
  cursor: pointer;
  opacity: 0.88;
  user-select: none;
}
.fc-code-copy-btn:hover {
  opacity: 1;
  color: var(--text-normal);
  background: var(--bg-hover);
}
.fc-code-copy-btn.is-copied {
  border-color: var(--accent);
  color: var(--accent);
  opacity: 1;
}
.card-toast {
  position: fixed;
  bottom: 42px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  background: var(--accent);
  color: var(--on-accent);
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.28);
  pointer-events: none;
  z-index: 50;
  transition: opacity 0.15s ease;
}
.streaming-pill {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
  font-style: italic;
}
.error-card {
  margin-top: 8px;
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid rgba(239, 68, 68, 0.5);
  background: rgba(239, 68, 68, 0.1);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.error-text {
  font-size: 12px;
  word-break: break-word;
}
.card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 10px;
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);
  flex-shrink: 0;
}
.footer-left {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1 1 auto;
}
select.model-select {
  height: 22px;
  padding: 0 5px;
  border-radius: 5px;
  border: 1px solid var(--border-color);
  background: var(--bg-primary);
  color: var(--text-normal);
  font-size: 11px;
  min-width: 0;
  max-width: 176px;
  flex: 0 1 176px;
  outline: none;
  cursor: pointer;
}
select.model-select:focus {
  border-color: var(--accent);
}
.btn-refresh-models {
  width: 22px;
  height: 22px;
  font-size: 12px;
  flex-shrink: 0;
}
@keyframes fcSpin {
  to { transform: rotate(360deg); }
}
.is-spinning {
  animation: fcSpin 0.85s linear infinite;
}
.footer-status {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.footer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 4px;
  flex-shrink: 0;
  max-width: 100%;
  margin-left: auto;
}
/* Unobtrusive bottom-right "font dimmer" pill: "+" and "−" remain hidden until hovered or keyboard-focused */
.font-dimmer {
  display: inline-flex;
  align-items: center;
  height: 22px;
  margin-left: 2px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--border-color) 80%, transparent);
  background: color-mix(in srgb, var(--bg-primary) 72%, transparent);
  opacity: 0.74;
  overflow: hidden;
  transition: opacity 0.16s ease, border-color 0.16s ease, background-color 0.16s ease, box-shadow 0.16s ease;
}
.font-dimmer.is-scaled {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border-color));
  opacity: 0.88;
}
.font-dimmer:hover,
.font-dimmer:has(:focus-visible),
.font-dimmer.is-kb-active {
  opacity: 1;
  background: var(--bg-primary);
  border-color: var(--accent);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.16);
}
.font-dimmer-label {
  height: 20px;
  padding: 0 6px;
  margin: 0;
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.font-dimmer.is-scaled .font-dimmer-label,
.font-dimmer:hover .font-dimmer-label,
.font-dimmer:has(:focus-visible) .font-dimmer-label,
.font-dimmer.is-kb-active .font-dimmer-label {
  color: var(--text-normal);
}
.font-dimmer-step {
  width: 0;
  min-width: 0;
  max-width: 0;
  height: 20px;
  padding: 0;
  margin: 0;
  border: none;
  background: transparent;
  color: var(--text-normal);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  opacity: 0;
  overflow: hidden;
  pointer-events: none;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: width 0.15s ease, min-width 0.15s ease, max-width 0.15s ease, opacity 0.14s ease, background-color 0.12s ease;
}
.font-dimmer:hover .font-dimmer-step,
.font-dimmer:has(:focus-visible) .font-dimmer-step,
.font-dimmer.is-kb-active .font-dimmer-step {
  width: 21px;
  min-width: 21px;
  max-width: 21px;
  opacity: 1;
  pointer-events: auto;
}
.font-dimmer-step:hover:not(.is-limit),
.font-dimmer-label:hover {
  background: var(--bg-hover);
}
.font-dimmer-step.is-limit {
  opacity: 0;
  cursor: not-allowed;
  color: var(--text-muted);
}
.font-dimmer:hover .font-dimmer-step.is-limit,
.font-dimmer:has(:focus-visible) .font-dimmer-step.is-limit,
.font-dimmer.is-kb-active .font-dimmer-step.is-limit {
  opacity: 0.35;
}
.font-dimmer-step:focus-visible,
.font-dimmer-label:focus-visible {
  outline: 1.5px solid var(--accent);
  outline-offset: -1.5px;
  border-radius: 4px;
}
.is-hidden { display: none !important; }
textarea.source-input,
input,
.markdown-pane p,
.markdown-pane h1,
.markdown-pane h2,
.markdown-pane h3,
.markdown-pane h4,
.markdown-pane h5,
.markdown-pane h6,
.markdown-pane li,
.markdown-pane pre,
.markdown-pane code,
.markdown-pane blockquote,
.markdown-pane .fc-table-wrap,
.markdown-pane table,
.markdown-pane .callout,
.bilingual-text,
details.reasoning-box pre,
.guard-preview,
.error-text {
  cursor: text;
  user-select: text;
}
button:not(:disabled),
select:not(:disabled),
summary,
.markdown-pane a,
.markdown-pane a *,
.font-dimmer-label,
.font-dimmer-step:not(.is-limit),
.fc-code-copy-btn,
.source-toggle {
  cursor: pointer;
}
button:disabled,
select:disabled,
.font-dimmer-step.is-limit {
  cursor: not-allowed;
}
.font-dimmer {
  cursor: default;
}
html.is-over-scrollbar,
html.is-over-scrollbar * {
  cursor: default !important;
}
html.is-dragging-window,
html.is-dragging-window * {
  cursor: move !important;
  user-select: none !important;
}
</style>
</head>
<body>
<div class="card-shell">
  <div class="resize-grip" aria-hidden="true"></div>
  <div class="card-inner">
  <div class="card-header">
    <div class="hdr-left">
      <span id="winBadge" class="badge badge-window">#1</span>
      <span id="incogBadge" class="badge badge-incognito is-hidden">Incognito</span>
    </div>
    <div class="hdr-lang no-drag">
      <span id="detectedLang" class="detected-lang">Auto</span>
      <span class="lang-arrow">→</span>
      <select id="targetLang" class="lang-select" aria-label="Target language">${langOptionsHtml}</select>
      <button id="swapBtn" class="btn btn-icon" type="button" title="Swap languages">⇄</button>
    </div>
    <div class="hdr-right no-drag">
      <span id="kindBadge" class="badge">Text</span>
      <button id="bilingualBtn" class="btn" type="button" title="Toggle bilingual view (Alt+B)">Bi</button>
      <button id="newBtn" class="btn btn-icon" type="button" title="New parallel floating card (Alt+Shift+N)">+</button>
      <button id="dockBtn" class="btn btn-icon" type="button" title="Collapse into Obsidian Right Sidebar">⇥</button>
      <select id="themeSelect" class="theme-select" aria-label="Theme mode" title="Floating card theme">
        <option value="system">Follow System</option>
        <option value="dark">Dark</option>
        <option value="light">Light</option>
      </select>
      <button id="pinBtn" class="btn btn-icon" type="button" title="Pin floating card (Alt+P)">📌</button>
      <button id="closeBtn" class="btn btn-icon btn-close" type="button" title="Close floating card (Alt+A / Esc)">✕</button>
    </div>
  </div>

  <div id="sourceDrawer" class="source-drawer">
    <div class="source-bar">
      <button id="sourceToggle" class="source-toggle" type="button">▾ Source</button>
      <div class="source-bar-right">
        <span id="charCount" class="char-count">0 chars</span>
        <button id="pasteBtn" class="btn" type="button">Paste &amp; Translate</button>
      </div>
    </div>
    <div class="source-body">
      <textarea id="sourceInput" class="source-input" rows="3" placeholder="Paste or type text… (Ctrl+Enter to translate)"></textarea>
      <div class="draft-actions">
        <button id="translateBtn" class="btn btn-primary" type="button">Translate</button>
        <button id="clearBtn" class="btn" type="button">Clear</button>
      </div>
    </div>
  </div>

  <div id="guardCard" class="guard-card is-hidden">
    <div class="guard-title">Clipboard Secret Guard</div>
    <div id="guardReason" class="guard-reason"></div>
    <pre id="guardPreview" class="guard-preview"></pre>
    <div class="guard-actions">
      <button id="bypassBtn" class="btn btn-warning" type="button">Translate Anyway</button>
      <button id="guardClearBtn" class="btn" type="button">Clear</button>
    </div>
  </div>

  <div class="result-area">
    <div id="bilingualBox" class="bilingual-box is-hidden">
      <div id="bilingualLabel" class="bilingual-label">Source</div>
      <div id="bilingualText" class="bilingual-text"></div>
    </div>
    <details id="reasoningBox" class="reasoning-box is-hidden">
      <summary>Reasoning</summary>
      <pre id="reasoningText"></pre>
    </details>
    <div id="emptyState" class="empty-state">Copy text anywhere and press Alt+A, or paste above to translate.</div>
    <div id="markdownPane" class="markdown-pane"></div>
    <div id="streamingPill" class="streaming-pill is-hidden">Streaming response…</div>
    <div id="errorCard" class="error-card is-hidden">
      <div id="errorText" class="error-text"></div>
      <button id="errorActionBtn" class="btn" type="button">Retry</button>
    </div>
  </div>

  <div class="card-footer">
    <div class="footer-left no-drag">
      <select id="modelSelect" class="model-select" aria-label="Select AI model" title="Switch model from available model list"></select>
      <button id="refreshModelsBtn" class="btn btn-icon btn-refresh-models" type="button" title="Refresh available model list">↻</button>
      <div id="footerStatus" class="footer-status">Ready</div>
    </div>
    <div class="footer-actions no-drag">
      <button id="speakCardBtn" class="btn btn-icon" type="button" title="Read aloud (Sherpa / System TTS)" aria-label="Read aloud">🔊</button>
      <button id="stopRetryBtn" class="btn" type="button">Retry</button>
      <button id="copyBtn" class="btn" type="button" title="Copy translation (Ctrl+Shift+C)">Copy</button>
      <button id="copyBiBtn" class="btn" type="button">Copy Bi</button>
      <button id="saveBtn" class="btn" type="button">Save</button>
      <div id="fontDimmer" class="font-dimmer no-drag" role="group" aria-label="Translated text font size">
        <button id="fontDecBtn" class="font-dimmer-step" type="button" aria-label="Decrease translated text font size" title="Decrease translated text size (−)">−</button>
        <button id="fontLabelBtn" class="font-dimmer-label" type="button" aria-label="Translated text font size 100%, activate to reset" title="Translated text size: 100% (click to reset)">Aa</button>
        <button id="fontIncBtn" class="font-dimmer-step" type="button" aria-label="Increase translated text font size" title="Increase translated text size (+)">+</button>
      </div>
    </div>
  </div>
  </div>
  <div id="cardToast" class="card-toast is-hidden" role="status" aria-live="polite" aria-atomic="true"></div>
</div>
<script nonce="${cspNonce}">
(() => {
  const $ = (id) => document.getElementById(id);
  const bridge = window.fcBridge;
  let latestHotkey = null;
  let isPinned = false;
  let isStreaming = false;
  let errorIsConfig = false;
  let collapsed = false;
  let lastAppliedHtml = null;
  let lastModelSig = null;
  let currentTextScalePct = ${TEXT_ZOOM_DEFAULT_PCT};
  let toastTimer = null;
  const TEXT_SCALE_MIN = ${TEXT_ZOOM_MIN_PCT};
  const TEXT_SCALE_MAX = ${TEXT_ZOOM_MAX_PCT};
  const TEXT_SCALE_STEP = ${TEXT_ZOOM_STEP_PCT};
  const TEXT_SCALE_DEFAULT = ${TEXT_ZOOM_DEFAULT_PCT};

  const send = (payload) => bridge && bridge.sendAction(payload);

  function applyTextScaleUi(rawPct) {
    const num = typeof rawPct === "number" && Number.isFinite(rawPct) && rawPct > 0 ? Math.round(rawPct) : TEXT_SCALE_DEFAULT;
    const clamped = Math.max(TEXT_SCALE_MIN, Math.min(TEXT_SCALE_MAX, num));
    currentTextScalePct = clamped;
    document.documentElement.style.setProperty("--fc-font-scale", String(clamped / 100));

    const dimmer = $("fontDimmer");
    const decBtn = $("fontDecBtn");
    const incBtn = $("fontIncBtn");
    const labelBtn = $("fontLabelBtn");
    if (!dimmer || !decBtn || !incBtn || !labelBtn) return;

    const atMin = clamped <= TEXT_SCALE_MIN;
    const atMax = clamped >= TEXT_SCALE_MAX;
    dimmer.classList.toggle("is-scaled", clamped !== TEXT_SCALE_DEFAULT);
    labelBtn.textContent = clamped === TEXT_SCALE_DEFAULT ? "Aa" : ("Aa " + clamped + "%");
    labelBtn.title = "Translated text size: " + clamped + "% (click to reset to " + TEXT_SCALE_DEFAULT + "%)";
    labelBtn.setAttribute(
      "aria-label",
      "Translated text font size " + clamped + "%, activate to reset to " + TEXT_SCALE_DEFAULT + "%",
    );
    decBtn.classList.toggle("is-limit", atMin);
    decBtn.setAttribute("aria-disabled", atMin ? "true" : "false");
    incBtn.classList.toggle("is-limit", atMax);
    incBtn.setAttribute("aria-disabled", atMax ? "true" : "false");
  }

  function showToast(msg) {
    const el = $("cardToast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("is-hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add("is-hidden");
    }, 1350);
  }

  function extractPreCodeText(preEl) {
    const codeEl = preEl.querySelector("code");
    if (codeEl) {
      return (codeEl.textContent || "").replace(/\\n$/, "");
    }
    let raw = "";
    for (const node of preEl.childNodes) {
      if (node.nodeType === 1 && node.classList && node.classList.contains("fc-code-copy-btn")) {
        continue;
      }
      raw += node.textContent || "";
    }
    return raw.replace(/\\n$/, "");
  }

  function enhanceMarkdownPane() {
    const pane = $("markdownPane");
    for (const pre of pane.querySelectorAll("pre")) {
      if (pre.querySelector(".fc-code-copy-btn")) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fc-code-copy-btn";
      btn.textContent = "Copy";
      btn.title = "Copy code block";
      pre.appendChild(btn);
    }
    for (const table of Array.from(pane.querySelectorAll("table"))) {
      if (!table.parentElement || !table.parentElement.classList.contains("fc-table-wrap")) {
        const wrap = document.createElement("div");
        wrap.className = "fc-table-wrap";
        table.parentNode.insertBefore(wrap, table);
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
            const len = (cell.textContent || "").trim().length;
            if (len > maxLen) maxLen = len;
          }
          const cls = col === 0 && maxLen <= 4 ? "is-col-index" : (maxLen > 0 && maxLen <= (col === 1 ? 60 : 42) ? "is-col-compact" : "");
          if (cls) {
            for (const tr of rows) {
              const cell = tr.children[col];
              if (cell) cell.classList.add(cls);
            }
          }
        }
      }
    }
    for (const a of pane.querySelectorAll("a[href]")) {
      const href = (a.getAttribute("href") || "").trim();
      if (href.toLowerCase().startsWith("file://")) {
        a.classList.add("fc-file-link");
        a.title = "Left-click: Copy file link";
      } else {
        a.title = "Left-click: Copy URL · Ctrl+Click: Open in browser";
      }
    }
  }

  $("targetLang").addEventListener("change", () => send({ type: "target-lang", value: $("targetLang").value }));
  $("swapBtn").addEventListener("click", () => send({ type: "swap-lang" }));
  $("bilingualBtn").addEventListener("click", () => send({ type: "toggle-bilingual" }));
  $("newBtn").addEventListener("click", (ev) => send({ type: "new-card", incognito: Boolean(ev.shiftKey) }));
  $("dockBtn").addEventListener("click", () => send({ type: "dock-to-sidebar" }));
  $("themeSelect").addEventListener("change", () => send({ type: "set-theme", value: $("themeSelect").value }));
  $("pinBtn").addEventListener("click", () => send({ type: "toggle-pin" }));
  $("closeBtn").addEventListener("click", () => send({ type: "close" }));

  $("sourceToggle").addEventListener("click", () => {
    collapsed = !collapsed;
    $("sourceDrawer").classList.toggle("is-collapsed", collapsed);
    $("sourceToggle").textContent = collapsed ? "▸ Source" : "▾ Source";
    send({ type: "set-collapsed", collapsed });
  });
  $("pasteBtn").addEventListener("click", () => send({ type: "paste-translate" }));
  $("sourceInput").addEventListener("input", () => {
    const val = $("sourceInput").value;
    $("charCount").textContent = val.length + " chars";
    send({ type: "draft-input", value: val });
  });
  $("sourceInput").addEventListener("keydown", (ev) => {
    if (!ev.isComposing && ev.keyCode !== 229 && ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      send({ type: "translate-draft", value: $("sourceInput").value });
    }
  });
  $("translateBtn").addEventListener("click", () => send({ type: "translate-draft", value: $("sourceInput").value }));
  $("clearBtn").addEventListener("click", () => {
    collapsed = false;
    $("sourceDrawer").classList.remove("is-collapsed");
    $("sourceToggle").textContent = "▾ Source";
    $("sourceInput").value = "";
    $("sourceInput").focus();
    send({ type: "clear-source" });
  });

  $("bypassBtn").addEventListener("click", () => send({ type: "bypass-guard" }));
  $("guardClearBtn").addEventListener("click", () => {
    $("sourceInput").value = "";
    send({ type: "clear-sensitive" });
  });

  $("errorActionBtn").addEventListener("click", () => {
    send({ type: errorIsConfig ? "open-settings" : "retry" });
  });
  $("speakCardBtn").addEventListener("click", () => {
    send({ type: "speak-card" });
  });
  $("stopRetryBtn").addEventListener("click", () => {
    send({ type: "stop-or-retry", draftValue: $("sourceInput").value });
  });
  $("copyBtn").addEventListener("click", () => {
    send({ type: "copy", bilingual: false });
    showToast("Copied translation");
  });
  $("copyBiBtn").addEventListener("click", () => {
    send({ type: "copy", bilingual: true });
    showToast("Copied bilingual text");
  });
  $("saveBtn").addEventListener("click", () => send({ type: "save-vault" }));
  $("modelSelect").addEventListener("change", () => {
    const val = $("modelSelect").value;
    if (!val) return;
    send({ type: "select-model", value: val });
    showToast("Model: " + val);
  });
  $("refreshModelsBtn").addEventListener("click", () => {
    send({ type: "refresh-models" });
    showToast("Refreshing models…");
  });
  $("fontDecBtn").addEventListener("click", () => {
    if (currentTextScalePct <= TEXT_SCALE_MIN) {
      showToast("Min text size (" + TEXT_SCALE_MIN + "%)");
      return;
    }
    const next = Math.max(TEXT_SCALE_MIN, currentTextScalePct - TEXT_SCALE_STEP);
    applyTextScaleUi(next);
    send({ type: "text-zoom", value: next });
    showToast("Text size: " + next + "%");
  });
  $("fontIncBtn").addEventListener("click", () => {
    if (currentTextScalePct >= TEXT_SCALE_MAX) {
      showToast("Max text size (" + TEXT_SCALE_MAX + "%)");
      return;
    }
    const next = Math.min(TEXT_SCALE_MAX, currentTextScalePct + TEXT_SCALE_STEP);
    applyTextScaleUi(next);
    send({ type: "text-zoom", value: next });
    showToast("Text size: " + next + "%");
  });
  $("fontLabelBtn").addEventListener("click", () => {
    applyTextScaleUi(TEXT_SCALE_DEFAULT);
    send({ type: "text-zoom", reset: true });
    showToast("Text size: " + TEXT_SCALE_DEFAULT + "%");
  });
  $("fontDimmer").addEventListener("pointerdown", () => {
    $("fontDimmer").classList.remove("is-kb-active");
  });
  $("fontDimmer").addEventListener("focusout", (ev) => {
    if (!ev.relatedTarget || !$("fontDimmer").contains(ev.relatedTarget)) {
      $("fontDimmer").classList.remove("is-kb-active");
    }
  });
  $("fontDimmer").addEventListener("keydown", (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === "ArrowRight" || ev.key === "ArrowUp" || ev.key === "+" || ev.key === "=") {
      ev.preventDefault();
      ev.stopPropagation();
      $("fontDimmer").classList.add("is-kb-active");
      $("fontIncBtn").click();
    } else if (ev.key === "ArrowLeft" || ev.key === "ArrowDown" || ev.key === "-" || ev.key === "_") {
      ev.preventDefault();
      ev.stopPropagation();
      $("fontDimmer").classList.add("is-kb-active");
      $("fontDecBtn").click();
    } else if (ev.key === "Home" || ev.key === "0") {
      ev.preventDefault();
      ev.stopPropagation();
      $("fontDimmer").classList.add("is-kb-active");
      $("fontLabelBtn").click();
    }
  });

  $("markdownPane").addEventListener("click", (ev) => {
    const copyCodeBtn = ev.target && ev.target.closest ? ev.target.closest(".fc-code-copy-btn") : null;
    if (copyCodeBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      const pre = copyCodeBtn.closest("pre");
      const codeText = pre ? extractPreCodeText(pre) : "";
      send({ type: "copy-text", text: codeText, kind: "code" });
      copyCodeBtn.textContent = "Copied!";
      copyCodeBtn.classList.add("is-copied");
      showToast("Copied code");
      setTimeout(() => {
        if (copyCodeBtn.isConnected) {
          copyCodeBtn.textContent = "Copy";
          copyCodeBtn.classList.remove("is-copied");
        }
      }, 1400);
      return;
    }

    const anchor = ev.target && ev.target.closest ? ev.target.closest("a") : null;
    if (anchor) {
      ev.preventDefault();
      ev.stopPropagation();
      const href = (anchor.getAttribute("href") || "").trim();
      if (!href) return;
      const isFileLink = href.toLowerCase().startsWith("file://");
      if ((ev.ctrlKey || ev.metaKey) && !isFileLink) {
        send({ type: "open-link", href });
        showToast("Opening in browser…");
      } else {
        send({ type: "copy-text", text: href, kind: isFileLink ? "file" : "url" });
        showToast(isFileLink ? "Copied file link" : "Copied URL");
      }
    }
  }, true);

  $("markdownPane").addEventListener("auxclick", (ev) => {
    const anchor = ev.target && ev.target.closest ? ev.target.closest("a") : null;
    if (anchor) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }, true);

  function normalizeEventKey(ev) {
    const code = ev.code || "";
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    const key = ev.key || "";
    return key.length === 1 ? key.toUpperCase() : key;
  }

  function matchesConfiguredHotkey(ev, spec) {
    if (!spec || !spec.valid) return false;
    if (Boolean(ev.ctrlKey) !== Boolean(spec.ctrl)) return false;
    if (Boolean(ev.altKey) !== Boolean(spec.alt)) return false;
    if (Boolean(ev.shiftKey) !== Boolean(spec.shift)) return false;
    if (Boolean(ev.metaKey) !== Boolean(spec.win)) return false;
    const actual = normalizeEventKey(ev);
    const expected = spec.keyName.length === 1 ? spec.keyName.toUpperCase() : spec.keyName;
    return actual === expected;
  }

  window.addEventListener("keydown", (ev) => {
    if (matchesConfiguredHotkey(ev, latestHotkey)) {
      ev.preventDefault();
      send({ type: "toggle-hotkey" });
      return;
    }
    const mod = ev.ctrlKey || ev.metaKey;
    const keyLower = (ev.key || "").toLowerCase();
    if (ev.key === "Escape") {
      ev.preventDefault();
      if (isStreaming) {
        send({ type: "stop-or-retry", draftValue: "" });
      } else if (!isPinned) {
        send({ type: "close" });
      }
      return;
    }
    if (mod && !ev.altKey && !ev.shiftKey && keyLower === "w") {
      ev.preventDefault();
      send({ type: "close" });
      return;
    }
    if (mod && !ev.altKey && !ev.shiftKey && keyLower === "n") {
      ev.preventDefault();
      $("clearBtn").click();
      return;
    }
    if (ev.altKey && !mod && !ev.shiftKey && keyLower === "p") {
      ev.preventDefault();
      send({ type: "toggle-pin" });
      return;
    }
    if (ev.altKey && !mod && !ev.shiftKey && keyLower === "b") {
      ev.preventDefault();
      send({ type: "toggle-bilingual" });
      return;
    }
    if (ev.altKey && ev.shiftKey && !mod && keyLower === "n") {
      ev.preventDefault();
      send({ type: "new-card", incognito: false });
      return;
    }
    if (ev.altKey && ev.shiftKey && !mod && keyLower === "i") {
      ev.preventDefault();
      send({ type: "new-card", incognito: true });
      return;
    }
    if (mod && ev.shiftKey && !ev.altKey && keyLower === "c") {
      ev.preventDefault();
      send({ type: "copy", bilingual: false });
      return;
    }
    if (mod && !ev.altKey && (ev.key === "=" || ev.key === "+" || ev.code === "Equal" || ev.code === "NumpadAdd")) {
      ev.preventDefault();
      send({ type: "zoom", delta: 10 });
      return;
    }
    if (mod && !ev.altKey && (ev.key === "-" || ev.key === "_" || ev.code === "Minus" || ev.code === "NumpadSubtract")) {
      ev.preventDefault();
      send({ type: "zoom", delta: -10 });
      return;
    }
    if (mod && !ev.altKey && !ev.shiftKey && (ev.key === "0" || ev.code === "Digit0" || ev.code === "Numpad0")) {
      ev.preventDefault();
      send({ type: "zoom", reset: true });
    }
  }, true);

  window.addEventListener("wheel", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.deltaY !== 0) {
      ev.preventDefault();
      send({ type: "zoom", delta: ev.deltaY < 0 ? 10 : -10 });
    }
  }, { passive: false });

  const NON_DRAG_SELECTOR = [
    "button",
    "select",
    "textarea",
    "input",
    "a",
    "summary",
    '[contenteditable="true"]',
    ".font-dimmer",
    ".no-window-drag",
    ".markdown-pane p",
    ".markdown-pane h1",
    ".markdown-pane h2",
    ".markdown-pane h3",
    ".markdown-pane h4",
    ".markdown-pane h5",
    ".markdown-pane h6",
    ".markdown-pane li",
    ".markdown-pane pre",
    ".markdown-pane code",
    ".markdown-pane blockquote",
    ".markdown-pane .fc-table-wrap",
    ".markdown-pane table",
    ".markdown-pane .callout",
    ".bilingual-text",
    "details.reasoning-box pre",
    ".guard-preview",
    ".error-text",
  ].join(", ");

  function isPointerOnScrollbar(ev) {
    let el = ev.target && ev.target.nodeType === 1
      ? ev.target
      : (ev.target && ev.target.parentElement ? ev.target.parentElement : null);
    while (el && el !== document.documentElement) {
      const rect = el.getBoundingClientRect();
      if (
        el.scrollHeight > el.clientHeight &&
        rect.width - el.clientWidth > 2 &&
        ev.clientX >= rect.left + el.clientLeft + el.clientWidth
      ) {
        return true;
      }
      if (
        el.scrollWidth > el.clientWidth &&
        rect.height - el.clientHeight > 2 &&
        ev.clientY >= rect.top + el.clientTop + el.clientHeight
      ) {
        return true;
      }
      if (el === document.body) break;
      el = el.parentElement;
    }
    return false;
  }

  let activeDragPointerId = null;
  let dragCaptured = false;
  let dragRafId = 0;

  function endWindowDrag() {
    if (dragRafId) {
      cancelAnimationFrame(dragRafId);
      dragRafId = 0;
    }
    if (activeDragPointerId === null) return;
    const pid = activeDragPointerId;
    const wasCaptured = dragCaptured;
    activeDragPointerId = null;
    dragCaptured = false;
    document.documentElement.classList.remove("is-dragging-window");
    if (wasCaptured) {
      try {
        if (document.documentElement.hasPointerCapture(pid)) {
          document.documentElement.releasePointerCapture(pid);
        }
      } catch {}
    }
    send({ type: "window-drag-end" });
  }

  window.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || ev.isPrimary === false) return;
    const targetEl = ev.target && ev.target.nodeType === 1
      ? ev.target
      : (ev.target && ev.target.parentElement ? ev.target.parentElement : null);
    if (!targetEl || targetEl.closest(NON_DRAG_SELECTOR) || isPointerOnScrollbar(ev)) {
      return;
    }
    activeDragPointerId = ev.pointerId;
    dragCaptured = false;
    document.documentElement.classList.remove("is-over-scrollbar");
    send({ type: "window-drag-start" });
  });

  window.addEventListener("pointerleave", () => {
    if (activeDragPointerId === null) {
      document.documentElement.classList.remove("is-over-scrollbar");
    }
  });

  window.addEventListener("pointermove", (ev) => {
    if (activeDragPointerId === null) {
      document.documentElement.classList.toggle("is-over-scrollbar", isPointerOnScrollbar(ev));
      return;
    }
    if (ev.pointerId !== activeDragPointerId) return;
    if ((ev.buttons & 1) === 0) {
      endWindowDrag();
      return;
    }
    if (!dragCaptured) {
      dragCaptured = true;
      document.documentElement.classList.add("is-dragging-window");
      try {
        document.documentElement.setPointerCapture(ev.pointerId);
      } catch {}
    }
    ev.preventDefault();
    if (!dragRafId) {
      dragRafId = requestAnimationFrame(() => {
        dragRafId = 0;
        if (activeDragPointerId !== null) {
          send({ type: "window-drag-move" });
        }
      });
    }
  });

  window.addEventListener("pointerup", (ev) => {
    if (activeDragPointerId !== null && ev.pointerId === activeDragPointerId) {
      endWindowDrag();
    }
  });

  window.addEventListener("pointercancel", (ev) => {
    if (activeDragPointerId !== null && ev.pointerId === activeDragPointerId) {
      endWindowDrag();
    }
  });

  document.documentElement.addEventListener("lostpointercapture", () => {
    endWindowDrag();
  });

  window.addEventListener("blur", () => {
    endWindowDrag();
  });

  bridge.onRender((s) => {
    latestHotkey = s.hotkeySpec || null;
    isPinned = Boolean(s.isPinned);
    isStreaming = Boolean(s.isStreaming);
    errorIsConfig = Boolean(s.errorIsConfig);

    const rootStyle = document.documentElement.style;
    if (s.theme) {
      rootStyle.setProperty("color-scheme", s.theme.isDark ? "dark" : "light");
      rootStyle.setProperty("--bg-primary", s.theme.bgPrimary);
      rootStyle.setProperty("--bg-secondary", s.theme.bgSecondary);
      rootStyle.setProperty("--bg-hover", s.theme.bgModifierHover);
      rootStyle.setProperty("--border-color", s.theme.border);
      rootStyle.setProperty("--text-normal", s.theme.textNormal);
      rootStyle.setProperty("--text-muted", s.theme.textMuted);
      rootStyle.setProperty("--accent", s.theme.accent);
      rootStyle.setProperty("--on-accent", s.theme.onAccent);
    }
    applyTextScaleUi(s.textScalePct);
    const zoomFactor = typeof s.fontScalePct === "number" && s.fontScalePct > 0 ? (s.fontScalePct / 100) : 1;
    rootStyle.setProperty("--fc-zoom-factor", String(zoomFactor));
    if (s.themeMode && $("themeSelect").value !== s.themeMode) {
      $("themeSelect").value = s.themeMode;
    }
    if (s.toastMessage) {
      showToast(s.toastMessage);
    }

    $("winBadge").textContent = "#" + s.windowNumber;
    $("incogBadge").classList.toggle("is-hidden", !s.isIncognito);
    $("detectedLang").textContent = s.detectedLangLabel;
    if (s.targetLang) {
      let hasOpt = false;
      for (const opt of $("targetLang").options) {
        if (opt.value === s.targetLang) { hasOpt = true; break; }
      }
      if (!hasOpt) {
        const opt = document.createElement("option");
        opt.value = s.targetLang;
        opt.textContent = s.targetLangLabel;
        $("targetLang").appendChild(opt);
      }
      $("targetLang").value = s.targetLang;
    }
    $("kindBadge").textContent = s.kindLabel;
    $("bilingualBtn").classList.toggle("is-active", Boolean(s.bilingualView));
    const pinnedState = Boolean(s.isPinned);
    $("pinBtn").classList.toggle("is-active", pinnedState);
    $("pinBtn").setAttribute("aria-pressed", pinnedState ? "true" : "false");
    $("pinBtn").title = pinnedState
      ? "Unpin floating card from top (Alt+P)"
      : "Pin floating card always on top (Alt+P)";

    const inputEl = $("sourceInput");
    inputEl.placeholder = s.placeholder;
    const isEditing = document.activeElement === inputEl;
    if ((!isEditing || s.forceInputSync) && inputEl.value !== s.displaySource) {
      inputEl.value = s.displaySource;
    }
    $("charCount").textContent = s.charCountLabel;

    $("guardCard").classList.toggle("is-hidden", !s.isGated);
    if (s.isGated) {
      $("guardReason").textContent = s.guardReason;
      $("guardPreview").textContent = s.guardPreview;
    }

    $("bilingualBox").classList.toggle("is-hidden", !s.showBilingual);
    if (s.showBilingual) {
      $("bilingualLabel").textContent = s.detectedLangLabel;
      $("bilingualText").textContent = s.bilingualSourceText;
    }

    $("reasoningBox").classList.toggle("is-hidden", !s.hasReasoning);
    if (s.hasReasoning) {
      $("reasoningText").textContent = s.reasoningText;
    }

    $("emptyState").classList.toggle("is-hidden", !s.showEmpty);
    $("streamingPill").classList.toggle("is-hidden", !s.isStreaming);
    const nextHtml = s.renderedHtml || "";
    if (nextHtml !== lastAppliedHtml) {
      lastAppliedHtml = nextHtml;
      $("markdownPane").innerHTML = nextHtml;
      enhanceMarkdownPane();
    }

    $("errorCard").classList.toggle("is-hidden", !s.showError);
    if (s.showError) {
      $("errorText").textContent = s.errorMessage;
      $("errorActionBtn").textContent = s.errorIsConfig ? "Open Settings" : "Retry";
    }

    if (typeof s.modelSig === "string" && s.modelSig !== lastModelSig) {
      lastModelSig = s.modelSig;
      const sel = $("modelSelect");
      while (sel.firstChild) sel.removeChild(sel.firstChild);
      const groups = Array.isArray(s.modelGroups) ? s.modelGroups : [];
      const active = (s.activeModel || "").trim();
      let totalCount = 0;
      let foundActive = false;
      for (const g of groups) {
        if (!g || !Array.isArray(g.models)) continue;
        totalCount += g.models.length;
        for (const m of g.models) {
          if (m && m.id === active) foundActive = true;
        }
      }
      if (!active) {
        const ph = document.createElement("option");
        ph.value = "";
        ph.textContent = s.modelsPending
          ? "Scanning models…"
          : totalCount > 0
            ? "Select model (" + totalCount + ")…"
            : "No model selected";
        sel.appendChild(ph);
      } else if (!foundActive) {
        const customOpt = document.createElement("option");
        customOpt.value = active;
        customOpt.textContent = active;
        sel.appendChild(customOpt);
      }
      const useGroups = groups.length > 1 || (groups.length === 1 && groups[0].provider !== "Other");
      for (const g of groups) {
        if (!g || !Array.isArray(g.models) || g.models.length === 0) continue;
        let container = sel;
        if (useGroups) {
          const og = document.createElement("optgroup");
          og.label = g.provider + " (" + g.models.length + ")";
          sel.appendChild(og);
          container = og;
        }
        for (const m of g.models) {
          if (!m || !m.id) continue;
          const opt = document.createElement("option");
          opt.value = m.id;
          opt.textContent = m.displayName && m.displayName !== m.id ? m.id + " — " + m.displayName : m.id;
          container.appendChild(opt);
        }
      }
      sel.value = active || "";
    }
    $("modelSelect").disabled = Boolean(s.modelsPending) && !s.activeModel;
    $("refreshModelsBtn").disabled = Boolean(s.modelsPending);
    $("refreshModelsBtn").classList.toggle("is-spinning", Boolean(s.modelsPending));

    $("footerStatus").textContent = s.footerStatus;
    $("speakCardBtn").disabled = !s.canSpeak;
    $("stopRetryBtn").textContent = s.isStreaming ? "Stop" : "Retry";
    $("stopRetryBtn").disabled = Boolean(s.disableStopRetry);
    $("copyBtn").disabled = !s.hasOutput;
    $("copyBiBtn").disabled = !s.canCopyBilingual;
    $("saveBtn").disabled = !s.canSave;
    $("saveBtn").title = s.isIncognito ? "Disabled in Incognito card" : "Save translation note to Vault";
  });

  send({ type: "ready" });
})();
</script>
</body>
</html>`;
}

export class DesktopFloatingManager {
	private readonly host: DesktopFloatingHost;
	private readonly cards = new Map<string, ManagedFloatingCard>();
	private readonly cardHtmlDataUrl: string;
	private unsubscribeStore: (() => void) | null = null;
	private mediaQueryList: MediaQueryList | null = null;
	private cachedCatalogUpdatedAt = -1;
	private cachedModelGroups: ModelProviderGroup[] = [];
	private readonly onSystemThemeChange = () => {
		if (!this.disposed && this.host.settings.floatingThemeMode === "system") {
			this.refreshThemeOnAllCards();
		}
	};
	private disposed = false;

	constructor(host: DesktopFloatingHost) {
		this.host = host;
		const nonce = randomBytes(16).toString("base64");
		this.cardHtmlDataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(buildFloatingCardHtml(nonce))}`;
		try {
			if (typeof window.matchMedia === "function") {
				this.mediaQueryList = window.matchMedia("(prefers-color-scheme: dark)");
				this.mediaQueryList.addEventListener("change", this.onSystemThemeChange);
			}
		} catch {
			this.mediaQueryList = null;
		}
		this.unsubscribeStore = this.host.store.subscribe((changedId) => {
			if (this.disposed) return;
			if (changedId !== null) {
				this.syncCardState(changedId);
				return;
			}
			for (const sid of Array.from(this.cards.keys())) {
				const s = this.host.store.getSession(sid);
				if (!s || s.surface !== "floating") {
					this.detachCardWindowOnly(sid);
				} else {
					this.syncCardState(sid);
				}
			}
		});
	}

	isSupported(): boolean {
		const rem = getElectronRemote();
		if (!rem?.BrowserWindow) return false;
		ensureFloatingPreloadFile(this.host.preloadPath);
		return existsSync(this.host.preloadPath);
	}

	getOpenFloatingCount(): number {
		return this.cards.size;
	}

	hasCard(sessionId: string): boolean {
		const card = this.cards.get(sessionId);
		return Boolean(card && !card.bw.isDestroyed());
	}

	hasCardWithHwnd(hwnd: number): boolean {
		if (!hwnd || !Number.isFinite(hwnd) || hwnd <= 0) return false;
		for (const card of this.cards.values()) {
			if (!card.bw.isDestroyed() && card.hwnd === hwnd) {
				return true;
			}
		}
		return false;
	}

	async readCardSelectionByHwnd(hwnd: number): Promise<{
		ok: boolean;
		text: string;
		anchor?: {
			clientX: number;
			clientY: number;
			clientW: number;
			clientH: number;
			screenX: number;
			screenY: number;
			screenW: number;
			screenH: number;
		};
	}> {
		if (!hwnd || !Number.isFinite(hwnd) || hwnd <= 0) {
			return { ok: false, text: "" };
		}
		for (const card of this.cards.values()) {
			if (!card.bw.isDestroyed() && card.hwnd === hwnd) {
				return this.readCardSelectionFromCard(card);
			}
		}
		return { ok: false, text: "" };
	}

	async readCardSelectionBySessionId(sessionId: string): Promise<{
		ok: boolean;
		text: string;
		anchor?: {
			clientX: number;
			clientY: number;
			clientW: number;
			clientH: number;
			screenX: number;
			screenY: number;
			screenW: number;
			screenH: number;
		};
	}> {
		if (!sessionId) {
			return { ok: false, text: "" };
		}
		const targetCard = this.cards.get(sessionId);
		if (!targetCard || targetCard.bw.isDestroyed()) {
			return { ok: false, text: "" };
		}
		return this.readCardSelectionFromCard(targetCard);
	}

	private async readCardSelectionFromCard(targetCard: ManagedFloatingCard): Promise<{
		ok: boolean;
		text: string;
		anchor?: {
			clientX: number;
			clientY: number;
			clientW: number;
			clientH: number;
			screenX: number;
			screenY: number;
			screenW: number;
			screenH: number;
		};
	}> {
		if (!targetCard || targetCard.bw.isDestroyed() || targetCard.bw.webContents.isDestroyed()) {
			return { ok: false, text: "" };
		}
		const exec = targetCard.bw.webContents.executeJavaScript;
		if (typeof exec !== "function") {
			return { ok: false, text: "" };
		}
		try {
			const result = await exec.call(
				targetCard.bw.webContents,
				`(() => {
					const ae = document.activeElement;
					if (ae && (ae.tagName === "TEXTAREA" || ae.tagName === "INPUT")) {
						const inputType = String(ae.type || "").toLowerCase();
						if (inputType === "password") return { ok: false, text: "" };
						const start = typeof ae.selectionStart === "number" ? ae.selectionStart : 0;
						const end = typeof ae.selectionEnd === "number" ? ae.selectionEnd : 0;
						const val = typeof ae.value === "string" ? ae.value : "";
						const text = end > start ? val.slice(start, end).trim() : "";
						if (!text) return { ok: false, text: "" };
						const r = ae.getBoundingClientRect();
						return { ok: true, text, dpr: window.devicePixelRatio || 1, rect: { left: r.left, top: r.top, width: Math.max(1, r.width), height: Math.max(1, Math.min(44, r.height)) } };
					}
					const sel = window.getSelection();
					if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return { ok: false, text: "" };
					const text = String(sel.toString() || "").trim();
					if (!text) return { ok: false, text: "" };
					const range = sel.getRangeAt(0);
					let r = range.getBoundingClientRect();
					if ((!r || (r.width === 0 && r.height === 0)) && typeof range.getClientRects === "function") {
						const rects = range.getClientRects();
						if (rects.length > 0) r = rects[0];
					}
					return {
						ok: true,
						text,
						dpr: window.devicePixelRatio || 1,
						rect: r ? { left: r.left, top: r.top, width: Math.max(1, r.width), height: Math.max(1, r.height) } : null
					};
				})()`,
				false,
			);
			const parsed = result as {
				ok?: boolean;
				text?: string;
				dpr?: number;
				rect?: { left: number; top: number; width: number; height: number } | null;
			} | null;
			const text = typeof parsed?.text === "string" ? parsed.text.trim() : "";
			if (!parsed?.ok || !text) {
				return { ok: false, text: "" };
			}
			let bounds: ScreenRect | null = null;
			try {
				bounds = targetCard.bw.getBounds();
			} catch {
				bounds = null;
			}
			const rawZoom = targetCard.bw.webContents.getZoomFactor?.();
			const zoom = typeof rawZoom === "number" && Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
			const dpr = typeof parsed.dpr === "number" && Number.isFinite(parsed.dpr) && parsed.dpr > 0 ? parsed.dpr : zoom;
			if (!bounds || !parsed.rect) {
				return { ok: true, text };
			}
			const dipX = Math.max(0, Math.round(parsed.rect.left * zoom));
			const dipY = Math.max(0, Math.round(parsed.rect.top * zoom));
			const dipW = Math.max(4, Math.round(parsed.rect.width * zoom));
			const dipH = Math.max(16, Math.min(120, Math.round(parsed.rect.height * zoom)));
			const clientX = Math.max(0, Math.round(parsed.rect.left * dpr));
			const clientY = Math.max(0, Math.round(parsed.rect.top * dpr));
			const clientW = Math.max(4, Math.round(parsed.rect.width * dpr));
			const clientH = Math.max(16, Math.min(Math.round(120 * (dpr / zoom)), Math.round(parsed.rect.height * dpr)));
			return {
				ok: true,
				text,
				anchor: {
					clientX,
					clientY,
					clientW,
					clientH,
					screenX: Math.round(bounds.x + dipX),
					screenY: Math.round(bounds.y + dipY),
					screenW: dipW,
					screenH: dipH,
				},
			};
		} catch {
			return { ok: false, text: "" };
		}
	}

	getFocusedSessionId(fgHwnd?: number): string | null {
		if (fgHwnd && fgHwnd > 0) {
			for (const card of this.cards.values()) {
				if (!card.bw.isDestroyed() && card.hwnd === fgHwnd) {
					return card.sessionId;
				}
			}
			return null;
		}
		for (const card of this.cards.values()) {
			try {
				if (!card.bw.isDestroyed() && card.bw.isFocused()) {
					return card.sessionId;
				}
			} catch {
				// Ignore destroyed BrowserWindow check.
			}
		}
		return null;
	}

	getActiveCardHwnds(): number[] {
		const out: number[] = [];
		for (const card of this.cards.values()) {
			if (!card.bw.isDestroyed() && card.hwnd > 0) {
				out.push(card.hwnd);
			}
		}
		return out;
	}

	zoomCardByHwnd(hwnd: number, delta: number): void {
		if (!hwnd || !Number.isFinite(delta)) return;
		for (const card of this.cards.values()) {
			if (!card.bw.isDestroyed() && card.hwnd === hwnd) {
				const session = this.host.store.getSession(card.sessionId);
				if (!session) return;
				const nextPct =
					delta === 0
						? 100
						: Math.max(70, Math.min(200, (session.fontScalePct || 100) + delta));
				card.pendingToast = `Zoom: ${nextPct}%`;
				if (nextPct === session.fontScalePct) {
					this.pushRenderPayload(card.sessionId, false);
				} else {
					this.host.store.patchSession(card.sessionId, { fontScalePct: nextPct });
				}
				return;
			}
		}
	}

	private notifyHelperCardHwnds(): void {
		this.host.syncFloatingCardHwnds(this.getActiveCardHwnds());
	}

	private applyCardAlwaysOnTop(
		card: ManagedFloatingCard,
		pinned: boolean,
		syncHelper = true,
	): void {
		card.appliedPinned = pinned;
		if (!card.bw.isDestroyed()) {
			try {
				if (pinned) {
					card.bw.setAlwaysOnTop(true, "floating");
				} else {
					card.bw.setAlwaysOnTop(false);
				}
			} catch {
				// Ignore destroyed window error.
			}
		}
		if (syncHelper && card.hwnd > 0) {
			this.host.setTopmostViaHelper(card.hwnd, pinned);
		}
	}

	syncAllCardsTopmostToHelper(): void {
		for (const card of this.cards.values()) {
			if (card.bw.isDestroyed() || card.hwnd <= 0) continue;
			const pinned = resolveFloatingWindowAlwaysOnTop(
				this.host.store.getSession(card.sessionId)?.isPinned ?? card.appliedPinned,
			);
			this.applyCardAlwaysOnTop(card, pinned, true);
		}
	}

	private resolveWorkAreaForBounds(
		screen: ElectronScreenLike | undefined,
		bounds: ScreenRect,
	): ScreenRect | null {
		if (!screen) return null;
		try {
			if (typeof screen.getDisplayMatching === "function") {
				return screen.getDisplayMatching(bounds).workArea;
			}
			const center = {
				x: bounds.x + Math.round(bounds.width / 2),
				y: bounds.y + Math.round(bounds.height / 2),
			};
			return screen.getDisplayNearestPoint(center).workArea;
		} catch {
			return null;
		}
	}

	private snapshotProgrammaticBounds(card: ManagedFloatingCard): void {
		if (card.bw.isDestroyed()) return;
		try {
			const actual = card.bw.getBounds();
			if (actual.width > 0 && actual.height > 0) {
				card.lastProgrammaticSize = {
					width: actual.width,
					height: actual.height,
				};
				card.lastProgrammaticPos = {
					x: actual.x,
					y: actual.y,
				};
			}
		} catch {
			// Ignore destroyed window read.
		}
	}

	cancelPendingPositionSaves(): void {
		for (const card of this.cards.values()) {
			if (card.moveSaveTimer !== null) {
				window.clearTimeout(card.moveSaveTimer);
				card.moveSaveTimer = null;
			}
			card.dragState = null;
			card.lastDragAppliedPos = null;
			card.positionResetWhileOpen = true;
			if (!card.bw.isDestroyed()) {
				try {
					const b = card.bw.getBounds();
					card.lastProgrammaticPos = { x: b.x, y: b.y };
				} catch {
					// Ignore destroyed window read.
				}
			}
		}
	}

	private commitWindowPositionNow(card: ManagedFloatingCard): void {
		if (this.disposed || card.bw.isDestroyed()) return;
		try {
			const bounds = card.bw.getBounds();
			card.lastProgrammaticPos = { x: bounds.x, y: bounds.y };
			void this.host.savePreferredFloatingCardPosition(bounds.x, bounds.y);
		} catch {
			// Ignore destroyed window read.
		}
	}

	private propagateCustomSizeLock(sourceCard: ManagedFloatingCard, width: number, height: number): void {
		sourceCard.hasCustomSize = true;
		sourceCard.baseWidth = width;
		sourceCard.baseHeight = height;
		for (const other of this.cards.values()) {
			if (other === sourceCard || other.bw.isDestroyed()) continue;
			if (!other.hasCustomSize) {
				other.hasCustomSize = true;
				try {
					const ob = other.bw.getBounds();
					if (ob.width > 0 && ob.height > 0) {
						const clampedOther = clampCardBaseDimensions(ob.width, ob.height);
						other.baseWidth = clampedOther.width;
						other.baseHeight = clampedOther.height;
					}
				} catch {
					// Ignore destroyed sibling window read.
				}
			}
		}
	}

	private commitManualResizeNow(card: ManagedFloatingCard): void {
		if (this.disposed || card.bw.isDestroyed()) return;
		try {
			const bounds = card.bw.getBounds();
			if (bounds.width <= 0 || bounds.height <= 0) return;
			if (isProgrammaticResizeEcho(bounds, card.lastProgrammaticSize)) {
				return;
			}
			// Store exact outer DIP window dimensions (never dividing by zoom factor) and lock outer size against UI zoom.
			const nextCustom = clampCardBaseDimensions(bounds.width, bounds.height);
			this.propagateCustomSizeLock(card, nextCustom.width, nextCustom.height);
			void this.host.savePreferredFloatingCardSize(nextCustom.width, nextCustom.height);
		} catch {
			// Ignore destroyed window resize read.
		}
	}

	private flushPendingResizeBeforeClose(card: ManagedFloatingCard): void {
		const hadPendingTimer = card.resizeSaveTimer !== null;
		if (card.resizeSaveTimer !== null) {
			window.clearTimeout(card.resizeSaveTimer);
			card.resizeSaveTimer = null;
		}
		const hadPendingMoveTimer = card.moveSaveTimer !== null;
		if (card.moveSaveTimer !== null) {
			window.clearTimeout(card.moveSaveTimer);
			card.moveSaveTimer = null;
		}
		const wasDragging = Boolean(card.dragState?.moved);
		card.dragState = null;
		card.lastDragAppliedPos = null;
		if (this.disposed || card.bw.isDestroyed()) return;
		try {
			const bounds = card.bw.getBounds();
			if (bounds.width <= 0 || bounds.height <= 0) return;

			if (
				hadPendingMoveTimer ||
				wasDragging ||
				(!card.wasCascadedOnOpen &&
					!card.positionResetWhileOpen &&
					Date.now() >= card.ignoreMoveUntil &&
					!isProgrammaticMoveEcho(bounds, card.lastProgrammaticPos))
			) {
				void this.host.savePreferredFloatingCardPosition(bounds.x, bounds.y);
			}

			if (
				!hadPendingTimer &&
				(Date.now() < card.ignoreResizeUntil ||
					isProgrammaticResizeEcho(bounds, card.lastProgrammaticSize))
			) {
				return;
			}
			if (isProgrammaticResizeEcho(bounds, card.lastProgrammaticSize)) {
				return;
			}
			const nextCustom = clampCardBaseDimensions(bounds.width, bounds.height);
			this.propagateCustomSizeLock(card, nextCustom.width, nextCustom.height);
			void this.host.savePreferredFloatingCardSize(nextCustom.width, nextCustom.height);
		} catch {
			// Ignore already destroyed BrowserWindow.
		}
	}

	private applyProportionalZoom(
		card: ManagedFloatingCard,
		scalePct: number,
		flushPendingResize = true,
	): void {
		if (card.bw.isDestroyed()) return;
		if (card.resizeSaveTimer !== null) {
			window.clearTimeout(card.resizeSaveTimer);
			card.resizeSaveTimer = null;
			if (flushPendingResize) {
				this.commitManualResizeNow(card);
			}
		}
		const lockedCustom =
			card.hasCustomSize || Boolean(this.host.settings.floatingCardCustomSize);
		if (lockedCustom && !card.hasCustomSize) {
			card.hasCustomSize = true;
		}
		const {
			scalePct: clamped,
			factor,
			width,
			height,
		} = computeScaledCardDimensions(
			scalePct,
			card.baseWidth,
			card.baseHeight,
			lockedCustom,
		);
		card.appliedScalePct = clamped;
		try {
			card.bw.webContents.setZoomFactor?.(factor);
			// Once the user has manually resized the floating window, zooming UI & text must NOT change outer window size.
			if (lockedCustom) {
				return;
			}
			card.ignoreResizeUntil = Date.now() + 260;
			card.ignoreMoveUntil = Date.now() + 260;
			const cur = card.bw.getBounds();
			const rem = getElectronRemote();
			const workArea = this.resolveWorkAreaForBounds(rem?.screen, cur);
			const clampedSize = clampCardDimensionsToWorkArea({ width, height }, workArea);
			let nextX = cur.x;
			let nextY = cur.y;
			if (workArea) {
				const maxX = Math.max(
					workArea.x,
					workArea.x + workArea.width - clampedSize.width,
				);
				const maxY = Math.max(
					workArea.y,
					workArea.y + workArea.height - clampedSize.height,
				);
				nextX = Math.max(workArea.x, Math.min(maxX, nextX));
				nextY = Math.max(workArea.y, Math.min(maxY, nextY));
			}
			if (card.dragState) {
				card.dragState.width = clampedSize.width;
				card.dragState.height = clampedSize.height;
			}
			card.lastProgrammaticSize = {
				width: clampedSize.width,
				height: clampedSize.height,
			};
			card.lastProgrammaticPos = {
				x: nextX,
				y: nextY,
			};
			card.bw.setBounds({
				x: nextX,
				y: nextY,
				width: clampedSize.width,
				height: clampedSize.height,
			});
			this.snapshotProgrammaticBounds(card);
		} catch {
			// Ignore resize errors if window is closing.
		}
	}

	resetAllCardsBaseSize(baseWidth = CARD_BASE_WIDTH, baseHeight = CARD_BASE_HEIGHT): void {
		const clampedBase = clampCardBaseDimensions(baseWidth, baseHeight);
		for (const card of this.cards.values()) {
			if (card.resizeSaveTimer !== null) {
				window.clearTimeout(card.resizeSaveTimer);
				card.resizeSaveTimer = null;
			}
			if (card.bw.isDestroyed()) continue;
			card.hasCustomSize = false;
			card.baseWidth = clampedBase.width;
			card.baseHeight = clampedBase.height;
			this.applyProportionalZoom(card, card.appliedScalePct, false);
		}
	}

	async openOrFocusCard(
		session: FloatingSession,
		opts?: { moveToCursor?: boolean },
	): Promise<boolean> {
		if (this.disposed) return false;
		const rem = getElectronRemote();
		const existing = this.cards.get(session.sessionId);
		if (existing && !existing.bw.isDestroyed()) {
			const scaled = computeScaledCardDimensions(
				session.fontScalePct,
				existing.baseWidth,
				existing.baseHeight,
				existing.hasCustomSize,
			);
			if (existing.appliedScalePct !== scaled.scalePct) {
				this.applyProportionalZoom(existing, scaled.scalePct);
			}
			if (opts?.moveToCursor) {
				let cardSize = { width: scaled.width, height: scaled.height };
				try {
					const b = existing.bw.getBounds();
					if (b.width > 0 && b.height > 0) {
						cardSize = { width: b.width, height: b.height };
					}
				} catch {
					// Fallback to scaled card dimensions.
				}
				const pos = this.computeCursorPosition(rem?.screen, cardSize, session.sessionId);
				existing.ignoreResizeUntil = Date.now() + 260;
				existing.ignoreMoveUntil = Date.now() + 260;
				existing.lastProgrammaticPos = { x: pos.x, y: pos.y };
				try {
					existing.bw.setBounds({
						x: pos.x,
						y: pos.y,
						width: cardSize.width,
						height: cardSize.height,
					});
					this.snapshotProgrammaticBounds(existing);
				} catch {
					// Ignore move errors on destroyed window.
				}
			}
			this.focusCard(session.sessionId);
			this.syncCardState(session.sessionId, true);
			return true;
		}

		if (!rem?.BrowserWindow || (!ensureFloatingPreloadFile(this.host.preloadPath) && !existsSync(this.host.preloadPath))) {
			return false;
		}

		const theme = readThemeTokens(this.host.settings.floatingThemeMode);
		const hasCustomSize = Boolean(this.host.settings.floatingCardCustomSize);
		const preferredBase = hasCustomSize
			? clampCardBaseDimensions(
					this.host.settings.floatingCardWidth,
					this.host.settings.floatingCardHeight,
				)
			: { width: CARD_BASE_WIDTH, height: CARD_BASE_HEIGHT };
		const rawScaled = computeScaledCardDimensions(
			session.fontScalePct,
			preferredBase.width,
			preferredBase.height,
			hasCustomSize,
		);
		const hasSavedPos =
			!opts?.moveToCursor &&
			Boolean(this.host.settings.floatingCardHasSavedPosition) &&
			isValidSavedCardCoordinate(this.host.settings.floatingCardX) &&
			isValidSavedCardCoordinate(this.host.settings.floatingCardY);

		let targetWorkArea: ScreenRect | null = null;
		let initialSize: { width: number; height: number };
		let x: number;
		let y: number;
		let cascaded = false;
		let clampedFromOffscreen = false;

		if (hasSavedPos) {
			const savedPos = {
				x: this.host.settings.floatingCardX,
				y: this.host.settings.floatingCardY,
			};
			targetWorkArea =
				this.resolveWorkAreaForBounds(rem.screen, {
					x: savedPos.x,
					y: savedPos.y,
					width: rawScaled.width,
					height: rawScaled.height,
				}) ?? this.getFallbackWorkArea();
			initialSize = clampCardDimensionsToWorkArea(
				{ width: rawScaled.width, height: rawScaled.height },
				targetWorkArea,
			);
			const remembered = computeRememberedCardPosition({
				savedPosition: savedPos,
				workArea: targetWorkArea,
				cardSize: initialSize,
				existingCardBounds: this.collectOpenCardBounds(),
			});
			x = remembered.position.x;
			y = remembered.position.y;
			cascaded = remembered.cascaded;
			clampedFromOffscreen =
				!cascaded && (x !== Math.round(savedPos.x) || y !== Math.round(savedPos.y));
		} else {
			try {
				if (rem.screen) {
					const cursorPt = rem.screen.getCursorScreenPoint();
					targetWorkArea = rem.screen.getDisplayNearestPoint(cursorPt).workArea;
				}
			} catch {
				targetWorkArea = null;
			}
			initialSize = clampCardDimensionsToWorkArea(
				{ width: rawScaled.width, height: rawScaled.height },
				targetWorkArea,
			);
			const pos = this.computeCursorPosition(rem.screen, initialSize);
			x = pos.x;
			y = pos.y;
			cascaded = this.cards.size > 0;
		}

		const initialPinned = resolveFloatingWindowAlwaysOnTop(session.isPinned);

		const bw = new rem.BrowserWindow({
			width: initialSize.width,
			height: initialSize.height,
			minWidth: CARD_MIN_WIDTH,
			minHeight: CARD_MIN_HEIGHT,
			x,
			y,
			frame: false,
			transparent: false,
			hasShadow: true,
			resizable: true,
			movable: true,
			minimizable: false,
			maximizable: false,
			fullscreenable: false,
			alwaysOnTop: initialPinned,
			skipTaskbar: true,
			autoHideMenuBar: true,
			show: false,
			backgroundColor: theme.bgPrimary,
			webPreferences: {
				preload: this.host.preloadPath,
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
				spellcheck: false,
				backgroundThrottling: false,
			},
		});

		bw.webContents.setBackgroundThrottling?.(false);
		bw.webContents.setWindowOpenHandler?.(() => ({ action: "deny" }));
		bw.webContents.on?.("will-navigate", (ev, url) => {
			if (url !== this.cardHtmlDataUrl) {
				ev.preventDefault();
			}
		});

		const hwnd = readNativeHwnd(bw.getNativeWindowHandle());
		if (hwnd > 0 && session.hwnd !== hwnd) {
			this.host.store.patchSession(session.sessionId, { hwnd });
		}

		const managed: ManagedFloatingCard = {
			sessionId: session.sessionId,
			bw,
			hwnd,
			isReady: false,
			closingSilently: false,
			sourceCollapsed: false,
			hasCustomSize,
			baseWidth: preferredBase.width,
			baseHeight: preferredBase.height,
			appliedScalePct: rawScaled.scalePct,
			appliedPinned: initialPinned,
			wasCascadedOnOpen: cascaded,
			positionResetWhileOpen: false,
			lastProgrammaticSize: {
				width: initialSize.width,
				height: initialSize.height,
			},
			lastProgrammaticPos: {
				x,
				y,
			},
			ignoreResizeUntil: Date.now() + 260,
			ignoreMoveUntil: Date.now() + 260,
			resizeSaveTimer: null,
			moveSaveTimer: null,
			dragState: null,
			lastDragAppliedPos: null,
			pendingToast: null,
			lastSentModelSig: null,
			lastMarkdownSource: null,
			renderedHtml: "",
			renderComp: null,
			renderTimer: null,
			lastRenderAt: 0,
			renderSeq: 0,
		};
		this.cards.set(session.sessionId, managed);
		this.notifyHelperCardHwnds();

		// Enforce exact outer DIP bounds immediately after construction because Electron on Windows with
		// `frame: false, resizable: true` (`WS_THICKFRAME`) otherwise inflates constructor width/height by +8/+6 DIP.
		try {
			bw.setBounds({
				x,
				y,
				width: initialSize.width,
				height: initialSize.height,
			});
		} catch {
			// Ignore pre-show setBounds error if unsupported.
		}

		// Snapshot actual OS-quantized initial bounds right after BrowserWindow creation so DPI rounding (+/- 1-2 DIP)
		// matches `lastProgrammaticSize` accurately without drifting across close/reopen cycles.
		try {
			const actualInit = bw.getBounds();
			if (actualInit.width > 0 && actualInit.height > 0) {
				managed.lastProgrammaticSize = {
					width: actualInit.width,
					height: actualInit.height,
				};
				managed.lastProgrammaticPos = {
					x: actualInit.x,
					y: actualInit.y,
				};
			}
		} catch {
			// Keep initialSize fallback.
		}

		bw.on("move", () => {
			if (
				this.disposed ||
				managed.closingSilently ||
				bw.isDestroyed() ||
				managed.dragState !== null ||
				Date.now() < managed.ignoreMoveUntil
			) {
				return;
			}
			try {
				const bounds = bw.getBounds();
				if (isProgrammaticMoveEcho(bounds, managed.lastProgrammaticPos)) {
					return;
				}
			} catch {
				return;
			}
			managed.lastProgrammaticPos = null;
			managed.wasCascadedOnOpen = false;
			managed.positionResetWhileOpen = false;
			if (managed.moveSaveTimer !== null) {
				window.clearTimeout(managed.moveSaveTimer);
			}
			managed.moveSaveTimer = window.setTimeout(() => {
				managed.moveSaveTimer = null;
				if (
					this.disposed ||
					managed.closingSilently ||
					bw.isDestroyed() ||
					managed.dragState !== null ||
					Date.now() < managed.ignoreMoveUntil
				) {
					return;
				}
				this.commitWindowPositionNow(managed);
			}, 180);
		});

		bw.on("resize", () => {
			if (
				this.disposed ||
				managed.closingSilently ||
				bw.isDestroyed() ||
				Date.now() < managed.ignoreResizeUntil
			) {
				return;
			}
			try {
				if (isProgrammaticResizeEcho(bw.getBounds(), managed.lastProgrammaticSize)) {
					return;
				}
			} catch {
				return;
			}
			// Clear lastProgrammaticSize once a genuine non-echo user resize begins so user can freely resize back near it
			managed.lastProgrammaticSize = null;
			if (managed.resizeSaveTimer !== null) {
				window.clearTimeout(managed.resizeSaveTimer);
			}
			managed.resizeSaveTimer = window.setTimeout(() => {
				managed.resizeSaveTimer = null;
				if (
					this.disposed ||
					managed.closingSilently ||
					bw.isDestroyed() ||
					Date.now() < managed.ignoreResizeUntil
				) {
					return;
				}
				this.commitManualResizeNow(managed);
			}, 180);
		});

		bw.webContents.ipc.on("fc-action", (_ev, rawPayload) => {
			if (!rawPayload || typeof rawPayload !== "object") return;
			this.handleCardAction(managed, rawPayload as Record<string, unknown>);
		});

		bw.on("close", () => {
			if (!managed.closingSilently && !this.disposed) {
				this.flushPendingResizeBeforeClose(managed);
			}
		});

		bw.on("closed", () => {
			this.cleanupCardResources(managed);
			if (this.cards.get(session.sessionId) === managed) {
				this.cards.delete(session.sessionId);
			}
			this.notifyHelperCardHwnds();
			if (!managed.closingSilently && !this.disposed) {
				const current = this.host.store.getSession(session.sessionId);
				if (current && current.surface === "floating") {
					this.host.store.removeSession(session.sessionId);
				}
				this.host.onFloatingCardClosed();
			}
		});

		try {
			await bw.loadURL(this.cardHtmlDataUrl);
		} catch (err) {
			this.detachCardWindowOnly(session.sessionId);
			throw err;
		}
		if (this.disposed || bw.isDestroyed()) {
			this.detachCardWindowOnly(session.sessionId);
			return false;
		}

		managed.appliedScalePct = rawScaled.scalePct;
		try {
			bw.webContents.setZoomFactor?.(rawScaled.factor);
		} catch {
			// Ignore zoom error if window is closing.
		}
		managed.ignoreResizeUntil = Date.now() + 260;
		managed.ignoreMoveUntil = Date.now() + 260;
		const livePinned = resolveFloatingWindowAlwaysOnTop(
			this.host.store.getSession(session.sessionId)?.isPinned ?? session.isPinned,
		);
		this.applyCardAlwaysOnTop(managed, livePinned, false);
		bw.show();
		this.snapshotProgrammaticBounds(managed);
		if ((!hasSavedPos || clampedFromOffscreen) && !cascaded) {
			try {
				const actualBounds = bw.getBounds();
				void this.host.savePreferredFloatingCardPosition(actualBounds.x, actualBounds.y);
			} catch {
				// Ignore destroyed window read.
			}
		}
		bw.focus();
		if (hwnd > 0) {
			this.host.focusViaHelper(hwnd, livePinned);
		}
		this.syncCardState(session.sessionId, true);
		return true;
	}

	focusCard(sessionId: string): void {
		const card = this.cards.get(sessionId);
		if (!card || card.bw.isDestroyed()) return;
		const isPinned = resolveFloatingWindowAlwaysOnTop(
			this.host.store.getSession(sessionId)?.isPinned ?? card.appliedPinned,
		);
		this.applyCardAlwaysOnTop(card, isPinned, false);
		try {
			card.bw.show();
			card.bw.focus();
		} catch {
			// Ignore destroyed window focus errors.
		}
		if (card.hwnd > 0) {
			this.host.focusViaHelper(card.hwnd, isPinned);
		}
	}

	closeCard(sessionId: string): void {
		const card = this.cards.get(sessionId);
		this.detachCardWindowOnly(sessionId);
		const current = this.host.store.getSession(sessionId);
		if (current && current.surface === "floating") {
			this.host.store.removeSession(sessionId);
		}
		if (card) {
			this.host.onFloatingCardClosed();
		}
	}

	detachCardWindowOnly(sessionId: string): void {
		const card = this.cards.get(sessionId);
		if (!card) return;
		if (!this.disposed) {
			this.flushPendingResizeBeforeClose(card);
		}
		card.closingSilently = true;
		this.cards.delete(sessionId);
		this.notifyHelperCardHwnds();
		this.cleanupCardResources(card);
		try {
			if (!card.bw.isDestroyed()) {
				card.bw.destroy();
			}
		} catch {
			// Ignore destruction error.
		}
	}

	closeAllUnpinnedCards(): void {
		for (const sessionId of Array.from(this.cards.keys())) {
			const session = this.host.store.getSession(sessionId);
			if (!session || !session.isPinned) {
				this.closeCard(sessionId);
			}
		}
	}

	refreshThemeOnAllCards(): void {
		const theme = readThemeTokens(this.host.settings.floatingThemeMode);
		for (const [sessionId, card] of this.cards.entries()) {
			if (!card.bw.isDestroyed()) {
				try {
					card.bw.setBackgroundColor?.(theme.bgPrimary);
				} catch {
					// Ignore background update error.
				}
				this.pushRenderPayload(sessionId, false);
			}
		}
	}

	refreshAllCardsUi(): void {
		for (const [sessionId, card] of this.cards.entries()) {
			if (!card.bw.isDestroyed()) {
				this.pushRenderPayload(sessionId, false);
			}
		}
	}

	disposeAll(): void {
		for (const card of this.cards.values()) {
			this.flushPendingResizeBeforeClose(card);
		}
		this.disposed = true;
		if (this.mediaQueryList) {
			try {
				this.mediaQueryList.removeEventListener("change", this.onSystemThemeChange);
			} catch {
				// Ignore listener removal failure.
			}
			this.mediaQueryList = null;
		}
		if (this.unsubscribeStore) {
			this.unsubscribeStore();
			this.unsubscribeStore = null;
		}
		for (const sessionId of Array.from(this.cards.keys())) {
			this.detachCardWindowOnly(sessionId);
		}
	}

	private cleanupCardResources(card: ManagedFloatingCard): void {
		if (card.resizeSaveTimer !== null) {
			window.clearTimeout(card.resizeSaveTimer);
			card.resizeSaveTimer = null;
		}
		if (card.moveSaveTimer !== null) {
			window.clearTimeout(card.moveSaveTimer);
			card.moveSaveTimer = null;
		}
		card.dragState = null;
		card.lastDragAppliedPos = null;
		if (card.renderTimer !== null) {
			window.clearTimeout(card.renderTimer);
			card.renderTimer = null;
		}
		if (card.renderComp) {
			card.renderComp.unload();
			card.renderComp = null;
		}
	}

	private getFallbackWorkArea(): ScreenRect {
		const screenLike = window.screen as Screen & { availLeft?: number; availTop?: number };
		return {
			x: screenLike.availLeft ?? 0,
			y: screenLike.availTop ?? 0,
			width: screenLike.availWidth || 1440,
			height: screenLike.availHeight || 900,
		};
	}

	private collectOpenCardBounds(excludeSessionId?: string): ScreenRect[] {
		const existingCardBounds: ScreenRect[] = [];
		for (const [sid, card] of this.cards.entries()) {
			if (sid === excludeSessionId || card.bw.isDestroyed()) continue;
			try {
				existingCardBounds.push(card.bw.getBounds());
			} catch {
				// Ignore destroyed window bounds.
			}
		}
		return existingCardBounds;
	}

	private computeCursorPosition(
		electronScreen?: ElectronScreenLike,
		cardSize: { width: number; height: number } = {
			width: CARD_BASE_WIDTH,
			height: CARD_BASE_HEIGHT,
		},
		excludeSessionId?: string,
	): { x: number; y: number } {
		const fallbackArea = this.getFallbackWorkArea();
		let cursor = {
			x: fallbackArea.x + Math.floor((fallbackArea.width - cardSize.width) / 2),
			y: fallbackArea.y + Math.floor((fallbackArea.height - cardSize.height) / 3),
		};
		let workArea: ScreenRect = fallbackArea;

		if (electronScreen) {
			try {
				cursor = electronScreen.getCursorScreenPoint();
				workArea = electronScreen.getDisplayNearestPoint(cursor).workArea;
			} catch {
				// Fall back to window.screen metrics.
			}
		}

		return computeCursorAnchoredPosition({
			cursor,
			workArea,
			cardSize,
			existingCardBounds: this.collectOpenCardBounds(excludeSessionId),
		});
	}

	private syncCardState(sessionId: string, forceInputSync = false): void {
		const card = this.cards.get(sessionId);
		if (!card || card.bw.isDestroyed()) return;
		const session = this.host.store.getSession(sessionId);
		if (!session || session.surface !== "floating") {
			this.detachCardWindowOnly(sessionId);
			return;
		}
		const wantPinned = resolveFloatingWindowAlwaysOnTop(session.isPinned);
		if (card.appliedPinned !== wantPinned) {
			this.applyCardAlwaysOnTop(card, wantPinned, true);
		}

		const markdown = session.status === "gated" ? "" : session.translatedText;
		const isStreaming = session.status === "streaming";

		if (card.lastMarkdownSource !== markdown) {
			this.scheduleCardMarkdownRender(card, markdown, isStreaming, forceInputSync);
		} else {
			this.pushRenderPayload(sessionId, forceInputSync);
		}
	}

	private scheduleCardMarkdownRender(
		card: ManagedFloatingCard,
		markdown: string,
		isStreaming: boolean,
		forceInputSync: boolean,
	): void {
		if (!isStreaming) {
			if (card.renderTimer !== null) {
				window.clearTimeout(card.renderTimer);
				card.renderTimer = null;
			}
			void this.renderCardMarkdownNow(card, markdown, forceInputSync);
			return;
		}

		const elapsed = Date.now() - card.lastRenderAt;
		if (elapsed >= STREAM_RENDER_THROTTLE_MS) {
			if (card.renderTimer !== null) {
				window.clearTimeout(card.renderTimer);
				card.renderTimer = null;
			}
			void this.renderCardMarkdownNow(card, markdown, forceInputSync);
			return;
		}

		this.pushRenderPayload(card.sessionId, forceInputSync);
		if (card.renderTimer === null) {
			const delay = Math.max(12, STREAM_RENDER_THROTTLE_MS - elapsed);
			card.renderTimer = window.setTimeout(() => {
				card.renderTimer = null;
				const current = this.host.store.getSession(card.sessionId);
				if (!current || current.surface !== "floating") return;
				const nextMd = current.status === "gated" ? "" : current.translatedText;
				void this.renderCardMarkdownNow(card, nextMd, false);
			}, delay);
		}
	}

	private async renderCardMarkdownNow(
		card: ManagedFloatingCard,
		markdown: string,
		forceInputSync: boolean,
	): Promise<void> {
		const seq = ++card.renderSeq;
		card.lastMarkdownSource = markdown;
		card.lastRenderAt = Date.now();

		if (!markdown) {
			if (card.renderComp) {
				card.renderComp.unload();
				card.renderComp = null;
			}
			card.renderedHtml = "";
			this.pushRenderPayload(card.sessionId, forceInputSync);
			return;
		}

		const comp = new Component();
		comp.load();
		const stagingEl = document.createElement("div");
		try {
			const safeMd = neutralizeUnsafeRawHtmlInMarkdown(markdown);
			await MarkdownRenderer.render(this.host.app, safeMd, stagingEl, "", comp);
			if (seq !== card.renderSeq || card.bw.isDestroyed()) {
				comp.unload();
				return;
			}
			if (card.renderComp) {
				card.renderComp.unload();
			}
			card.renderComp = comp;
			card.renderedHtml = sanitizeRenderedDomInPlace(stagingEl);
		} catch {
			comp.unload();
			if (seq !== card.renderSeq || card.bw.isDestroyed()) return;
			card.renderedHtml = `<pre>${escapePlainHtml(markdown)}</pre>`;
		}

		this.pushRenderPayload(card.sessionId, forceInputSync);
	}

	private pushRenderPayload(sessionId: string, forceInputSync: boolean): void {
		const card = this.cards.get(sessionId);
		if (!card || !card.isReady || card.bw.isDestroyed() || card.bw.webContents.isDestroyed()) {
			return;
		}
		const session = this.host.store.getSession(sessionId);
		if (!session || session.surface !== "floating") return;

		const isGated = session.status === "gated";
		const isStreaming = session.status === "streaming";
		const isError =
			session.status === "error" || (Boolean(session.errorMessage) && !isStreaming);
		const displaySource = session.hasDraftOverride
			? session.inputDraft
			: isGated
				? ""
				: session.sourceText;
		const scale = Math.max(70, Math.min(200, session.fontScalePct || 100));
		if (card.appliedScalePct !== scale) {
			this.applyProportionalZoom(card, scale);
		}
		const activeModel = this.host.settings.model.trim();
		const catalog = this.host.getModelCatalog();
		if (catalog.updatedAt !== this.cachedCatalogUpdatedAt) {
			this.cachedCatalogUpdatedAt = catalog.updatedAt;
			this.cachedModelGroups = groupModelsByProvider(catalog.models);
		}
		const currentModelSig = `${activeModel}|${catalog.pending ? 1 : 0}|${catalog.updatedAt}|${catalog.models.length}`;
		const includeModelGroups = card.lastSentModelSig !== currentModelSig;
		card.lastSentModelSig = currentModelSig;
		const textScalePct = clampTranslatedTextScalePct(
			this.host.settings.translationTextScalePct,
		);
		const zoomLabel = scale !== 100 ? ` · ${scale}%` : "";
		const hasOutput = Boolean(session.translatedText.trim());
		const hotkeySpec: HotkeySpec = parseHotkeySpec(this.host.settings.globalHotkey || "Alt+A");
		const themeMode = this.host.settings.floatingThemeMode || "system";
		const toastMessage = card.pendingToast;
		card.pendingToast = null;

		card.bw.webContents.send("fc-render", {
			theme: readThemeTokens(themeMode),
			themeMode,
			toastMessage,
			hotkeySpec,
			windowNumber: session.windowNumber,
			isIncognito: session.isIncognito,
			isPinned: session.isPinned,
			bilingualView: session.bilingualView,
			fontScalePct: scale,
			textScalePct,
			detectedLangLabel:
				session.visionImage && !session.sourceText.trim()
					? "Image"
					: session.detectedLang
						? getLanguageLabel(session.detectedLang)
						: "Auto",
			targetLang: session.targetLang,
			targetLangLabel: getLanguageLabel(session.targetLang),
			kindLabel: formatSourceKindLabel(session),
			placeholder: isGated
				? "Protected clipboard hidden — click Translate Anyway below or type new text"
				: "Paste or type text… (Ctrl+Enter to translate)",
			displaySource,
			forceInputSync,
			charCountLabel:
				isGated && !session.hasDraftOverride ? "Protected" : `${displaySource.length} chars`,
			isGated,
			guardReason:
				session.secretGuard?.reason || "Potential secret or restricted clipboard source detected.",
			guardPreview: session.secretGuard?.maskedPreview || "(masked)",
			showBilingual: session.bilingualView && Boolean(session.sourceText.trim()) && !isGated,
			bilingualSourceText: isGated ? "" : session.sourceText,
			hasReasoning: Boolean(session.reasoningText.trim()) && !isGated,
			reasoningText: isGated ? "" : session.reasoningText,
			showEmpty: !isGated && !hasOutput && !isStreaming && !isError,
			isStreaming,
			renderedHtml: isGated ? "" : card.renderedHtml,
			showError: isError && !isGated,
			errorMessage: session.errorMessage || "Translation failed.",
			errorIsConfig: session.errorIsConfig,
			activeModel,
			modelsPending: catalog.pending,
			...(includeModelGroups
				? {
						modelSig: currentModelSig,
						modelGroups: this.cachedModelGroups,
					}
				: {}),
			footerStatus: `${formatStatusLabel(session)}${zoomLabel}`,
			disableStopRetry:
				!isStreaming &&
				!session.sourceText.trim() &&
				!session.inputDraft.trim() &&
				!session.visionImage,
			hasOutput,
			canSpeak: !isGated && (hasOutput || Boolean(displaySource.trim())),
			canCopyBilingual: hasOutput && Boolean(session.sourceText.trim()),
			canSave: hasOutput && !session.isIncognito,
		});
	}

	private refuseCardActionIfPaused(card: ManagedFloatingCard): boolean {
		if (!isFloatingTranslationPaused(this.host.settings)) {
			return false;
		}
		card.pendingToast = "已暂停 — 请先开启划词助手";
		new Notice("划词助手当前已暂停，请先开启后再使用。");
		this.pushRenderPayload(card.sessionId, false);
		return true;
	}

	private handleCardAction(card: ManagedFloatingCard, payload: Record<string, unknown>): void {
		const session = this.host.store.getSession(card.sessionId);
		if (!session || session.surface !== "floating") return;

		switch (payload.type) {
			case "ready":
				card.isReady = true;
				this.syncCardState(card.sessionId, true);
				if (
					!this.host.getModelCatalog().connectionKey &&
					!this.host.getModelCatalog().pending
				) {
					void this.host.refreshAvailableModels({ silent: true });
				}
				break;
			case "select-model": {
				const modelId = typeof payload.value === "string" ? payload.value.trim() : "";
				if (modelId) {
					void this.host.setSelectedModel(modelId, {
						retranslateSessionId: session.sessionId,
					});
				}
				break;
			}
			case "refresh-models": {
				void this.host.refreshAvailableModels({ force: true, silent: true }).then((cat) => {
					card.pendingToast =
						cat.error || cat.notice
							? "Model refresh blocked — check API key in Settings"
							: `Loaded ${cat.models.length} models`;
					this.pushRenderPayload(card.sessionId, false);
				});
				break;
			}
			case "set-collapsed":
				card.sourceCollapsed = Boolean(payload.collapsed);
				break;
			case "close":
				this.closeCard(card.sessionId);
				break;
			case "toggle-hotkey":
				void this.host.onCardHotkeyToggle(card.sessionId);
				break;
			case "toggle-pin": {
				const nextPinned = !session.isPinned;
				card.pendingToast = nextPinned ? "已置顶 (Pinned)" : "已取消置顶 (Unpinned)";
				this.host.store.setPinned(session.sessionId, nextPinned);
				break;
			}
			case "toggle-bilingual":
				this.host.store.patchSession(session.sessionId, {
					bilingualView: !session.bilingualView,
				});
				break;
			case "new-card":
				void this.host.spawnParallelFloatingCard({
					isIncognito: Boolean(payload.incognito),
				});
				break;
			case "dock-to-sidebar":
				void this.host.dockFloatingSessionToSidebar(session.sessionId);
				break;
			case "set-theme": {
				const rawMode = payload.value;
				if (rawMode === "dark" || rawMode === "light" || rawMode === "system") {
					void this.host.setFloatingThemeMode(rawMode);
				}
				break;
			}
			case "target-lang": {
				const nextTarget = typeof payload.value === "string" ? payload.value : "";
				if (!nextTarget || nextTarget === session.targetLang) return;
				if (
					!this.host.store.changeTargetLanguageAndRetranslate(
						session.sessionId,
						nextTarget,
						this.host.settings,
						this.host.getApiKeys(),
					)
				) {
					this.refuseCardActionIfPaused(card);
				}
				break;
			}
			case "swap-lang":
				if (
					!this.host.store.swapLanguagesAndRetranslate(
						session.sessionId,
						this.host.settings,
						this.host.getApiKeys(),
					)
				) {
					this.refuseCardActionIfPaused(card);
				}
				break;
			case "draft-input":
				if (typeof payload.value === "string") {
					this.host.store.patchSession(session.sessionId, {
						inputDraft: payload.value,
						hasDraftOverride: true,
					});
				}
				break;
			case "translate-draft": {
				if (this.refuseCardActionIfPaused(card)) break;
				const draftStr = typeof payload.value === "string" ? payload.value : "";
				const rawInput = session.hasDraftOverride
					? draftStr
					: session.status === "gated"
						? session.sourceText
						: draftStr;
				const text = rawInput.trim();
				if (!text) {
					new Notice("Enter or paste text to translate.");
					return;
				}
				const matchesOriginal = text === session.sourceText.trim();
				const preserveExcluded = matchesOriginal ? session.clipboardExcludedByOs : false;
				const preserveRich = matchesOriginal ? session.hasRichFormat : false;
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
					this.refuseCardActionIfPaused(card);
					break;
				}
				this.syncCardState(session.sessionId, true);
				break;
			}
			case "paste-translate":
				if (this.refuseCardActionIfPaused(card)) break;
				void (async () => {
					const clip = await this.host.readClipboardText();
					if (this.disposed || this.refuseCardActionIfPaused(card)) return;
					if (!clip.text.trim()) {
						new Notice("Clipboard is empty.");
						return;
					}
					const { snapshot, guard } = this.host.store.buildSnapshot(
						clip.text,
						this.host.settings,
						clip.clipboardExcludedByOs,
						clip.hasRichFormat,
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
						this.refuseCardActionIfPaused(card);
						return;
					}
					this.syncCardState(session.sessionId, true);
				})();
				break;
			case "clear-source":
			case "clear-sensitive":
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
				this.syncCardState(session.sessionId, true);
				break;
			case "bypass-guard":
				if (this.refuseCardActionIfPaused(card)) break;
				this.host.store.startTranslation(
					session.sessionId,
					this.host.settings,
					this.host.getApiKeys(),
					undefined,
					true,
				);
				break;
			case "retry":
				if (this.refuseCardActionIfPaused(card)) break;
				this.host.store.startTranslation(
					session.sessionId,
					this.host.settings,
					this.host.getApiKeys(),
				);
				break;
			case "open-settings":
				this.host.openPluginSettings("translation");
				break;
			case "speak-card": {
				if (session.status === "gated") break;
				const textToSpeak = session.translatedText.trim() || session.sourceText.trim();
				if (textToSpeak) {
					this.host.speakText(textToSpeak);
				}
				break;
			}
			case "stop-or-retry": {
				if (session.status === "streaming") {
					this.host.store.stopStream(session.sessionId);
				} else if (session.sourceText.trim() || session.visionImage) {
					if (this.refuseCardActionIfPaused(card)) break;
					this.host.store.startTranslation(
						session.sessionId,
						this.host.settings,
						this.host.getApiKeys(),
					);
				} else if (typeof payload.draftValue === "string" && payload.draftValue.trim()) {
					this.handleCardAction(card, { type: "translate-draft", value: payload.draftValue });
				}
				break;
			}
			case "copy": {
				const bilingual = Boolean(payload.bilingual);
				if (!session.translatedText.trim()) return;
				const textToCopy = bilingual
					? `${session.sourceText.trim()}\n\n${session.translatedText.trim()}`
					: session.translatedText.trim();
				void this.host.writeClipboardText(textToCopy).then(
					() => new Notice(bilingual ? "Copied bilingual text." : "Copied translation."),
					(err) =>
						new Notice(`Failed to copy: ${err instanceof Error ? err.message : String(err)}`),
				);
				break;
			}
			case "save-vault":
				void this.host.saveSessionToVault(session.sessionId);
				break;
			case "zoom": {
				const nextPct = payload.reset
					? 100
					: typeof payload.delta === "number" && Number.isFinite(payload.delta)
						? Math.max(70, Math.min(200, (session.fontScalePct || 100) + payload.delta))
						: session.fontScalePct || 100;
				card.pendingToast = `Zoom: ${nextPct}%`;
				if (nextPct === session.fontScalePct) {
					this.pushRenderPayload(session.sessionId, false);
				} else {
					this.host.store.patchSession(session.sessionId, { fontScalePct: nextPct });
				}
				break;
			}
			case "text-zoom": {
				const curTextPct = clampTranslatedTextScalePct(
					this.host.settings.translationTextScalePct,
				);
				const nextTextPct = payload.reset
					? TEXT_ZOOM_DEFAULT_PCT
					: typeof payload.value === "number" && Number.isFinite(payload.value)
						? clampTranslatedTextScalePct(payload.value)
						: typeof payload.delta === "number" && Number.isFinite(payload.delta)
							? stepTranslatedTextScalePct(curTextPct, payload.delta)
							: curTextPct;
				void this.host.setTranslationTextScalePct(nextTextPct);
				break;
			}
			case "copy-text": {
				const textToCopy = typeof payload.text === "string" ? payload.text : "";
				if (!textToCopy) return;
				const kind =
					payload.kind === "url"
						? "URL"
						: payload.kind === "file"
							? "file link"
							: "code block";
				void this.host.writeClipboardText(textToCopy).then(
					() => new Notice(`Copied ${kind}.`),
					(err) =>
						new Notice(`Failed to copy: ${err instanceof Error ? err.message : String(err)}`),
				);
				break;
			}
			case "open-link": {
				const href = typeof payload.href === "string" ? payload.href.trim() : "";
				if (href && normalizeExternalBrowserUrl(href)) {
					void this.host.openExternalUrl(href);
				} else if (href) {
					new Notice("Only http:// and https:// URLs can be opened in the browser.");
				}
				break;
			}
			case "window-drag-start": {
				if (card.bw.isDestroyed()) break;
				const cur = getElectronRemote()?.screen?.getCursorScreenPoint();
				if (!cur || !Number.isFinite(cur.x) || !Number.isFinite(cur.y)) break;
				try {
					const b = card.bw.getBounds();
					if (b.width <= 0 || b.height <= 0) break;
					if (card.moveSaveTimer !== null) {
						window.clearTimeout(card.moveSaveTimer);
						card.moveSaveTimer = null;
						this.commitWindowPositionNow(card);
					}
					if (card.resizeSaveTimer !== null) {
						window.clearTimeout(card.resizeSaveTimer);
						card.resizeSaveTimer = null;
						this.commitManualResizeNow(card);
					}
					card.dragState = {
						startCursorX: cur.x,
						startCursorY: cur.y,
						startWinX: b.x,
						startWinY: b.y,
						width: b.width,
						height: b.height,
						moved: false,
					};
					card.lastDragAppliedPos = { x: b.x, y: b.y };
				} catch {
					// Ignore destroyed window bounds error.
				}
				break;
			}
			case "window-drag-move": {
				if (!card.dragState || card.bw.isDestroyed()) break;
				const cur = getElectronRemote()?.screen?.getCursorScreenPoint();
				if (!cur || !Number.isFinite(cur.x) || !Number.isFinite(cur.y)) break;
				const nextX = Math.round(
					card.dragState.startWinX + (cur.x - card.dragState.startCursorX),
				);
				const nextY = Math.round(
					card.dragState.startWinY + (cur.y - card.dragState.startCursorY),
				);
				if (
					card.lastDragAppliedPos &&
					card.lastDragAppliedPos.x === nextX &&
					card.lastDragAppliedPos.y === nextY
				) {
					break;
				}
				card.dragState.moved = true;
				card.lastDragAppliedPos = { x: nextX, y: nextY };
				card.ignoreResizeUntil = Date.now() + 260;
				card.ignoreMoveUntil = Date.now() + 260;
				card.lastProgrammaticPos = null;
				card.wasCascadedOnOpen = false;
				card.positionResetWhileOpen = false;
				try {
					card.bw.setBounds({
						x: nextX,
						y: nextY,
						width: card.dragState.width,
						height: card.dragState.height,
					});
				} catch {
					// Ignore setBounds error on closing window.
				}
				break;
			}
			case "window-drag-end": {
				if (card.dragState) {
					const didMove = card.dragState.moved;
					card.dragState = null;
					card.lastDragAppliedPos = null;
					if (didMove) {
						this.commitWindowPositionNow(card);
					}
				}
				break;
			}
		}
	}
}
