import type { SkinCategory } from "./skins.ts";

export type ApiFormat = "anthropic" | "openai";
export type ReasoningEffort = "none" | "low" | "default";
export type Editability = "editable" | "readonly" | "unknown";
export type TriggerKind = "drag" | "dblclick" | "hotkey" | "alt_right_click" | "none";
export type ToolbarButtonId = "translate" | "copy" | "screenshot" | "explain" | "speak" | "summary" | "optimize_prompt";
export type CardActionMode = "translate" | "summary" | "optimize_prompt" | "explain";
export type ToolbarHoverMap = Partial<Record<ToolbarButtonId, ToolbarButtonId>>;
export type TtsEngineMode = "system" | "sherpa";
export type SherpaModelFamily = "kokoro" | "vits" | "matcha" | "kitten";

export interface CustomTtsModelEntry {
	id: string;
	name: string;
	dirPath: string;
	language: "zh-en" | "zh" | "en" | "other";
}

export interface SherpaTtsPayload {
	enabled: boolean;
	modelId: string;
	modelName: string;
	runtimeDir: string;
	family: SherpaModelFamily;
	modelPath: string;
	voicesPath: string;
	tokensPath: string;
	dataDir: string;
	lexiconPath: string;
	vocoderPath: string;
	ruleFsts: string;
	ruleFars: string;
	speakerId: number;
	zhSpeakerId: number;
	enSpeakerId: number;
	threads: number;
	idleUnloadSec: number;
}

export interface CustomTranslationSkill {
	id: string;
	name: string;
	description: string;
	content: string;
	enabled: boolean;
}

export interface ActiveSkillInstruction {
	name: string;
	content: string;
}

export interface SelectionAssistantSettings {
	enabled: boolean;
	dragEnabled: boolean;
	dblClickEnabled: boolean;
	compatFallbackEnabled: boolean;
	apiFormat: ApiFormat;
	endpoint: string;
	apiKeySecret: string;
	customApiKeySecret: string;
	model: string;
	maxTokens: number;
	reasoningEffort: ReasoningEffort;
	primaryTargetLanguage: string;
	secondaryTargetLanguage: string;
	translationCustomPrompt: string;
	wordDictionaryCardEnabled: boolean;
	enabledSkillPaths: string[];
	extraSkillPaths: string[];
	customTranslationSkills: CustomTranslationSkill[];
	ttsVoice: string;
	ttsRate: number;
	ttsVolume: number;
	ttsEngine: TtsEngineMode;
	ttsSherpaModelId: string;
	ttsSherpaSpeakerId: number;
	ttsSherpaThreads: number;
	ttsModelStorageDir: string;
	ttsDownloadMirror: string;
	customTtsModels: CustomTtsModelEntry[];
	toolbarScale: number;
	translationFontScale: number;
	toolbarFontBold: boolean;
	toolbarTextColor: string;
	toolbarOrder: ToolbarButtonId[];
	toolbarHoverEnabled: boolean;
	toolbarHoverMap: ToolbarHoverMap;
	toolbarLayoutVersion: number;
	skinCategory: SkinCategory;
	eastSkinId: string;
	westSkinId: string;
	screenshotSaveDir: string;
	screenshotWindowFocusEnabled: boolean;
	screenshotHotkey: string;
	screenshotHotkeyDirectCapture: boolean;
	altRightClickToolbarEnabled: boolean;
	blacklist: string[];
}

export interface VoiceInfo {
	name: string;
	culture: string;
	gender: string;
}

export interface AnchorRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface DiagnosticRecord {
	timestamp: number;
	event: string;
	reason: string;
	processName: string;
	trigger: TriggerKind;
	strategy: string;
	editability: Editability;
}

export interface SherpaRuntimeStatus {
	ready: boolean;
	loaded: boolean;
	modelId: string;
	numSpeakers: number;
	sampleRate: number;
	error: string;
}

export interface SelfTestResult {
	pid: number;
	mouseHookActive: boolean;
	kbdHookActive: boolean;
	foregroundProcess: string;
	foregroundBlacklisted: boolean;
	foregroundTerminal: boolean;
	voiceCount: number;
	locked: boolean;
}

export interface Prompt {
	system: string;
	user: string;
}

export interface TranslateResult {
	text: string;
	truncated: boolean;
}

export interface TranslationJob {
	result: Promise<TranslateResult>;
	cancel: () => void;
}

export type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export class TranslationCancelled extends Error {
	constructor() {
		super("Translation cancelled");
	}
}

export type HelperEvent =
	| {
			type: "ready";
			pid: number;
			version: string;
			mouseHookActive: boolean;
			kbdHookActive: boolean;
			voices: VoiceInfo[];
			defaultPicturesDir?: string;
	  }
	| ({ type: "self_test_result" } & SelfTestResult)
	| {
			type: "obsidian_probe";
			probeId: string;
			trigger: TriggerKind;
			x: number;
			y: number;
			hwnd: string;
	  }
	| {
			type: "obsidian_content_rect_probe";
			probeId: string;
			hwnd: string;
			winX?: number;
			winY?: number;
			winW?: number;
			winH?: number;
	  }
	| {
			type: "obsidian_regions_probe";
			probeId: string;
			hwnd: string;
			winX?: number;
			winY?: number;
			winW?: number;
			winH?: number;
	  }
	| {
			type: "selection_offer";
			token: string;
			trigger: TriggerKind;
			processName: string;
			hwnd: string;
			pid: number;
			strategy: string;
			editability: Editability;
			isObsidian: boolean;
			rect: AnchorRect;
	  }
	| {
			type: "action_clicked";
			token: string;
			action: ToolbarButtonId;
			text: string;
			processName: string;
			hwnd: string;
			editability: Editability;
			strategy: string;
			isObsidian: boolean;
	  }
	| {
			type: "retranslate_requested";
			token: string;
			targetLanguage: string;
	  }
	| {
			type: "replace_obsidian";
			token: string;
			text: string;
	  }
	| {
			type: "replace_result";
			token: string;
			ok: boolean;
			reason: string;
	  }
	| {
			type: "cancel_translation";
			token: string;
			reason?: string;
	  }
	| {
			type: "tts_state";
			state: "speaking" | "idle" | "error";
			message: string;
			target?: "source" | "translation" | "selection" | "";
			engine?: TtsEngineMode;
			numSpeakers?: number;
			sampleRate?: number;
	  }
	| ({ type: "sherpa_status" } & SherpaRuntimeStatus)
	| {
			type: "ui_prefs_changed";
			toolbarScale?: number;
			translationFontScale?: number;
	  }
	| {
			type: "screenshot_result";
			ok: boolean;
			cancelled: boolean;
			mode: "standard" | "content_only" | "scroll";
			savedPath: string;
			copiedToClipboard: boolean;
			width: number;
			height: number;
			reason: string;
	  }
	| {
			type: "folder_picked";
			requestId: string;
			ok: boolean;
			path: string;
	  }
	| ({ type: "diagnostic" } & DiagnosticRecord);
