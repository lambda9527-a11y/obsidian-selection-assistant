import type { CardActionMode, ImageInput } from "../types.ts";

export const VIEW_TYPE_FLOATING_COMPANION = "selection-assistant-floating-view";

export type ApiFormat = "openai" | "anthropic";
export type ReasoningEffort = "default" | "none" | "low" | "medium" | "high";
export type WindowAllocationPolicy = "smart-multi" | "always-new";
export type FloatingSourceKind = "text" | "term" | "code" | "url";
export type FloatingThemeMode = "system" | "dark" | "light";

export type ApiErrorKind =
	| "auth"
	| "not_found"
	| "rate_limit"
	| "server"
	| "bad_request"
	| "network"
	| "stream"
	| "timeout"
	| "content_filter"
	| "empty"
	| "unknown";

export class ApiError extends Error {
	readonly kind: ApiErrorKind;
	readonly status?: number;

	constructor(message: string, kind: ApiErrorKind, status?: number) {
		super(message);
		this.name = "ApiError";
		this.kind = kind;
		this.status = status;
	}

	get isConfigOrAuthError(): boolean {
		return this.kind === "auth" || this.kind === "not_found" || this.kind === "bad_request";
	}
}

export class ConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConfigError";
	}
}

export class TranslationCancelled extends Error {
	constructor() {
		super("Translation cancelled");
		this.name = "TranslationCancelled";
	}
}

export type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

export interface StreamJobResult {
	text: string;
	truncated: boolean;
}

export interface StreamJob {
	result: Promise<StreamJobResult>;
	cancel: () => void;
}

export interface AvailableModelInfo {
	id: string;
	provider: string;
	displayName?: string;
}

export interface ModelCatalogState {
	connectionKey: string;
	models: AvailableModelInfo[];
	pending: boolean;
	error: string;
	notice: string;
	updatedAt: number;
}

export interface SecretGuardVerdict {
	blocked: boolean;
	reason: string;
	maskedPreview: string;
}

export interface ClipboardSnapshot {
	rawText: string;
	contentHash: string;
	kind: FloatingSourceKind;
	detectedLang: string;
	targetLang: string;
	clipboardExcludedByOs: boolean;
	hasRichFormat: boolean;
}

export type SessionStatus = "idle" | "gated" | "streaming" | "done" | "stopped" | "error";
export type SessionSurface = "floating" | "sidebar";

export interface FloatingSession {
	sessionId: string;
	surface: SessionSurface;
	windowNumber: number;
	dedupKey: string | null;
	createdAt: number;
	lastActiveAt: number;
	isPinned: boolean;
	isIncognito: boolean;
	bilingualView: boolean;
	fontScalePct: number;
	sourceText: string;
	inputDraft: string;
	hasDraftOverride: boolean;
	clipboardExcludedByOs: boolean;
	hasRichFormat: boolean;
	sourceKind: FloatingSourceKind;
	detectedLang: string;
	targetLang: string;
	translatedText: string;
	reasoningText: string;
	isTruncated: boolean;
	status: SessionStatus;
	errorMessage: string;
	errorIsConfig: boolean;
	secretGuard: SecretGuardVerdict | null;
	modelUsed: string;
	hwnd: number;
	actionMode?: CardActionMode;
	visionImage?: ImageInput;
	visionExplicitTarget?: boolean;
}

/**
 * Strict Priority 1-7 evaluation order (Round 2 Finding #4):
 * 1. INCOGNITO > 2. PINNED > 3. STREAMING > 4. ACTIVE_DRAFT > 5. MULTI_TURN > 6. MATCHING_DEDUP > 7. REUSABLE_IDLE
 */
export type WindowPriorityCategory =
	| "INCOGNITO"
	| "PINNED"
	| "STREAMING"
	| "ACTIVE_DRAFT"
	| "MULTI_TURN"
	| "MATCHING_DEDUP"
	| "REUSABLE_IDLE";

export interface HotkeySpec {
	valid: boolean;
	normalized: string;
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
	win: boolean;
	vk: number;
	keyName: string;
}

export type HelperState = "stopped" | "starting" | "running" | "unsupported" | "error";

export interface HelperStatusSnapshot {
	state: HelperState;
	pid: number | null;
	kbdHookActive: boolean;
	exePath: string;
	lastError: string;
}

export type HelperEvent =
	| {
			type: "ready";
			pid: number;
			kbdHookActive: boolean;
	  }
	| {
			type: "hotkey_fired";
			fgProcess: string;
			fgHwnd?: number;
			clipboardExcluded: boolean;
			hasRichFormat: boolean;
			tick: number;
	  }
	| {
			type: "card_zoom";
			hwnd: number;
			delta: number;
	  }
	| {
			type: "pong";
	  }
	| {
			type: "error";
			message: string;
	  };

export interface FloatingCompanionSettings {
	apiFormat: ApiFormat;
	endpoint: string;
	apiKeySecret: string;
	customApiKeySecret: string;
	model: string;
	maxTokens: number;
	reasoningEffort: ReasoningEffort;
	primaryTargetLanguage: string;
	secondaryTargetLanguage: string;
	wordDictionaryCardEnabled: boolean;
	translationCustomPrompt: string;
	globalHotkey: string;
	globalHotkeyEnabled: boolean;
	enableGlobalHotkeyInThisVault: boolean;
	fallbackElectronGlobalShortcut: boolean;
	bypassProcesses: string[];
	blacklist: string[];
	windowAllocationPolicy: WindowAllocationPolicy;
	maxConcurrentWindows: number;
	defaultPinned: boolean;
	defaultBilingual: boolean;
	defaultFontScalePct: number;
	translationTextScalePct: number;
	floatingCardWidth: number;
	floatingCardHeight: number;
	floatingCardCustomSize: boolean;
	floatingCardX: number;
	floatingCardY: number;
	floatingCardHasSavedPosition: boolean;
	floatingThemeMode: FloatingThemeMode;
	autoTranslateClipboardOnOpen: boolean;
	skipUrlAndCodeTranslation: boolean;
	secretGuardEnabled: boolean;
	saveFolder: string;
}

export const DEFAULT_SECURITY_BLACKLIST: readonly string[] = [
	"1password",
	"keepass",
	"keepassxc",
	"bitwarden",
	"enpass",
	"dashlane",
	"roboform",
	"mstsc",
	"credentialuibroker",
	"lockapp",
	"logonui",
	"consent",
];

export const DEFAULT_BYPASS_PROCESSES: readonly string[] = ["blender"];

export const DEFAULT_TECHNICAL_TRANSLATION_PROMPT = [
	"1. Preserve Technical Terms & Identifiers: In sentences, lists, and table cells, keep English technical terms, API/framework symbols, ADR/ticket IDs, company/institution names, product/model/library/tool names, file paths, and code identifiers in their original English (preserving backticks around code symbols) without forced translation or transliteration.",
	"2. Natural Technical Style: Eliminate stiff literal translationese; output clear, idiomatic, concise technical prose in the target language.",
	"3. Strict Markdown, Table & Link Structure Integrity: Preserve all headings (`#`–`######`), horizontal rules (`---`), nested numbered/bullet list hierarchy and indentation, GFM pipe tables (`| col | col |` — keep every table row on a single line with exact column count, using `<br>` if an in-cell line break is needed), Markdown links (`[label](https://...)`, `[label](file:///...)`, `[[wikilinks]]` — keep URLs and `file://` targets 100% verbatim), inline code, fenced code blocks, and LaTeX math (`$...$`, `$$...$$`) verbatim.",
].join("\n");

export const DEFAULT_SETTINGS: FloatingCompanionSettings = {
	apiFormat: "openai",
	endpoint: "http://127.0.0.1:8318/v1",
	apiKeySecret: "",
	customApiKeySecret: "localcliproxyapi",
	model: "zai-coding/glm-5.3-flash",
	maxTokens: 0,
	reasoningEffort: "none",
	primaryTargetLanguage: "zh-Hans",
	secondaryTargetLanguage: "en",
	wordDictionaryCardEnabled: true,
	translationCustomPrompt: DEFAULT_TECHNICAL_TRANSLATION_PROMPT,
	globalHotkey: "Alt+A",
	globalHotkeyEnabled: true,
	enableGlobalHotkeyInThisVault: true,
	fallbackElectronGlobalShortcut: false,
	bypassProcesses: [...DEFAULT_BYPASS_PROCESSES],
	blacklist: [...DEFAULT_SECURITY_BLACKLIST],
	windowAllocationPolicy: "smart-multi",
	maxConcurrentWindows: 8,
	defaultPinned: false,
	defaultBilingual: false,
	defaultFontScalePct: 100,
	translationTextScalePct: 100,
	floatingCardWidth: 548,
	floatingCardHeight: 500,
	floatingCardCustomSize: false,
	floatingCardX: 0,
	floatingCardY: 0,
	floatingCardHasSavedPosition: false,
	floatingThemeMode: "system",
	autoTranslateClipboardOnOpen: true,
	skipUrlAndCodeTranslation: true,
	secretGuardEnabled: true,
	saveFolder: "inbox",
};
