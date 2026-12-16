import type {
	CustomTtsModelEntry,
	DiagnosticRecord,
	Editability,
	HelperEvent,
	SelectionAssistantSettings,
	ToolbarButtonId,
	ToolbarHoverMap,
	TriggerKind,
	TtsEngineMode,
} from "./types.ts";
import { DEFAULT_SCREENSHOT_HOTKEY } from "./capture-paths.ts";
import { DEFAULT_CUSTOM_SECRET, DEFAULT_OPENAI_ENDPOINT, DEFAULT_OPENAI_MODEL } from "./connection.ts";
import { DEFAULT_EAST_SKIN_ID, DEFAULT_WEST_SKIN_ID } from "./skins.ts";
import { DEFAULT_TRANSLATION_CUSTOM_PROMPT } from "./translation-skills.ts";

export const DEFAULT_BLACKLIST: string[] = [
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

export const DEFAULT_TERMINALS: string[] = [
	"windowsterminal",
	"wt",
	"cmd",
	"powershell",
	"pwsh",
	"conhost",
	"openconsole",
	"wsl",
	"wslg",
	"bash",
	"mintty",
	"alacritty",
	"wezterm-gui",
	"hyper",
	"tabby",
	"putty",
	"termius",
	"herdr",
	"mobaxterm",
	"xshell",
	"securecrt",
	"kitty",
];

export const MIN_TOOLBAR_SCALE = 80;
export const MAX_TOOLBAR_SCALE = 160;
export const MIN_FONT_SCALE = 80;
export const MAX_FONT_SCALE = 180;
export const MAX_VISIBLE_TOOLBAR_BUTTONS = 4;
export const TOOLBAR_LAYOUT_VERSION = 2;
export const DEFAULT_TOOLBAR_ORDER: readonly ToolbarButtonId[] = [
	"translate",
	"copy",
	"screenshot",
	"explain",
	"speak",
	"summary",
	"optimize_prompt",
];
export const DEFAULT_TOOLBAR_HOVER_MAP: Readonly<ToolbarHoverMap> = {
	translate: "speak",
	explain: "summary",
	copy: "optimize_prompt",
};
const TOOLBAR_BUTTON_SET = new Set<string>(DEFAULT_TOOLBAR_ORDER);
const VALID_TRIGGERS = new Set<TriggerKind>(["drag", "dblclick", "hotkey", "alt_right_click"]);

export function normalizeToolbarOrder(value: unknown): ToolbarButtonId[] {
	const out: ToolbarButtonId[] = [];
	const seen = new Set<ToolbarButtonId>();
	if (Array.isArray(value)) {
		for (const item of value) {
			if (typeof item !== "string") continue;
			const clean = item.trim().toLowerCase() as ToolbarButtonId;
			if (TOOLBAR_BUTTON_SET.has(clean) && !seen.has(clean)) {
				seen.add(clean);
				out.push(clean);
			}
		}
	}
	for (const id of DEFAULT_TOOLBAR_ORDER) {
		if (!seen.has(id)) {
			seen.add(id);
			out.push(id);
		}
	}
	return out;
}

export function normalizeToolbarHoverMap(raw: unknown): ToolbarHoverMap {
	const out: ToolbarHoverMap = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
	for (const [rawKey, rawVal] of Object.entries(raw as Record<string, unknown>)) {
		if (typeof rawVal !== "string") continue;
		const key = rawKey.trim().toLowerCase() as ToolbarButtonId;
		const val = rawVal.trim().toLowerCase() as ToolbarButtonId;
		if (!TOOLBAR_BUTTON_SET.has(key) || !TOOLBAR_BUTTON_SET.has(val)) continue;
		if (key === val) continue;
		out[key] = val;
	}
	return out;
}

export interface ResolvedToolbarLayout {
	toolbarOrder: ToolbarButtonId[];
	toolbarHoverEnabled: boolean;
	toolbarHoverMap: ToolbarHoverMap;
	toolbarLayoutVersion: number;
	migrated: boolean;
}

export function resolveToolbarLayout(
	saved:
		| Partial<
				Pick<
					SelectionAssistantSettings,
					"toolbarOrder" | "toolbarHoverEnabled" | "toolbarHoverMap" | "toolbarLayoutVersion"
				>
		  >
		| null
		| undefined,
): ResolvedToolbarLayout {
	if (saved == null) {
		return {
			toolbarOrder: [...DEFAULT_TOOLBAR_ORDER],
			toolbarHoverEnabled: true,
			toolbarHoverMap: { ...DEFAULT_TOOLBAR_HOVER_MAP },
			toolbarLayoutVersion: TOOLBAR_LAYOUT_VERSION,
			migrated: false,
		};
	}

	const savedVersion = saved.toolbarLayoutVersion;
	const isLegacy =
		typeof savedVersion !== "number" ||
		!Number.isFinite(savedVersion) ||
		savedVersion < TOOLBAR_LAYOUT_VERSION;

	if (isLegacy) {
		return {
			toolbarOrder: [...DEFAULT_TOOLBAR_ORDER],
			toolbarHoverEnabled: true,
			toolbarHoverMap: { ...DEFAULT_TOOLBAR_HOVER_MAP },
			toolbarLayoutVersion: TOOLBAR_LAYOUT_VERSION,
			migrated: true,
		};
	}

	return {
		toolbarOrder: normalizeToolbarOrder(saved.toolbarOrder),
		toolbarHoverEnabled: typeof saved.toolbarHoverEnabled === "boolean" ? saved.toolbarHoverEnabled : true,
		toolbarHoverMap:
			saved.toolbarHoverMap === undefined
				? { ...DEFAULT_TOOLBAR_HOVER_MAP }
				: normalizeToolbarHoverMap(saved.toolbarHoverMap),
		toolbarLayoutVersion: Math.trunc(savedVersion),
		migrated: false,
	};
}

export function clampScale(value: unknown, min: number, max: number, fallback: number): number {
	const num = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(num)) return fallback;
	const rounded = Math.round(num / 5) * 5;
	return Math.max(min, Math.min(max, rounded));
}

/**
 * Normalizes a hex color string (#RGB, #RRGGBB, or RRGGBB) to uppercase #RRGGBB.
 * Returns "" for empty or invalid values (meaning "follow skin / theme default").
 */
export function normalizeHexColor(value: unknown): string {
	if (typeof value !== "string") return "";
	const trimmed = value.trim();
	if (!trimmed) return "";
	const body = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
	if (/^[0-9a-fA-F]{3}$/.test(body)) {
		const expanded = body
			.split("")
			.map((ch) => ch + ch)
			.join("")
			.toUpperCase();
		return `#${expanded}`;
	}
	if (/^[0-9a-fA-F]{6}$/.test(body)) {
		return `#${body.toUpperCase()}`;
	}
	return "";
}

export const DEFAULT_SETTINGS: SelectionAssistantSettings = {
	enabled: true,
	dragEnabled: true,
	dblClickEnabled: true,
	compatFallbackEnabled: true,
	apiFormat: "openai",
	endpoint: DEFAULT_OPENAI_ENDPOINT,
	apiKeySecret: "",
	customApiKeySecret: DEFAULT_CUSTOM_SECRET,
	model: DEFAULT_OPENAI_MODEL,
	maxTokens: 0,
	reasoningEffort: "none",
	primaryTargetLanguage: "zh-Hans",
	secondaryTargetLanguage: "en",
	translationCustomPrompt: DEFAULT_TRANSLATION_CUSTOM_PROMPT,
	wordDictionaryCardEnabled: true,
	enabledSkillPaths: [],
	extraSkillPaths: [],
	customTranslationSkills: [],
	ttsVoice: "auto",
	ttsRate: 0,
	ttsVolume: 100,
	ttsEngine: "system",
	ttsSherpaModelId: "",
	ttsSherpaSpeakerId: -1,
	ttsSherpaThreads: 0,
	ttsModelStorageDir: "",
	ttsDownloadMirror: "",
	customTtsModels: [],
	toolbarScale: 100,
	translationFontScale: 100,
	toolbarFontBold: true,
	toolbarTextColor: "",
	toolbarOrder: [...DEFAULT_TOOLBAR_ORDER],
	toolbarHoverEnabled: true,
	toolbarHoverMap: { ...DEFAULT_TOOLBAR_HOVER_MAP },
	toolbarLayoutVersion: TOOLBAR_LAYOUT_VERSION,
	skinCategory: "default",
	eastSkinId: DEFAULT_EAST_SKIN_ID,
	westSkinId: DEFAULT_WEST_SKIN_ID,
	screenshotSaveDir: "",
	screenshotWindowFocusEnabled: true,
	screenshotHotkey: DEFAULT_SCREENSHOT_HOTKEY,
	screenshotHotkeyDirectCapture: false,
	altRightClickToolbarEnabled: true,
	blacklist: [...DEFAULT_BLACKLIST],
};

export function normalizeProcessName(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/\.exe$/i, "");
}

export function normalizeTtsEngine(raw: unknown): TtsEngineMode {
	return raw === "sherpa" ? "sherpa" : "system";
}

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
	const n = typeof raw === "number" ? raw : Number(raw);
	if (!Number.isFinite(n)) return fallback;
	return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function normalizeSherpaSpeakerId(raw: unknown): number {
	return clampInt(raw, -1, 4096, -1);
}

export function normalizeSherpaThreads(raw: unknown): number {
	return clampInt(raw, 0, 16, 0);
}

/** Strict loopback allowlist for plaintext HTTP model/mirror downloads (excludes *.localhost and arbitrary 127.x). */
export function isStrictLoopbackHost(hostname: string): boolean {
	const low = hostname.trim().toLowerCase();
	return low === "127.0.0.1" || low === "localhost" || low === "::1" || low === "[::1]";
}

export function normalizeDownloadMirror(raw: unknown): string {
	if (typeof raw !== "string") return "";
	const trimmed = raw.trim();
	if (!trimmed) return "";
	try {
		const testUrl = trimmed.includes("{url}")
			? trimmed.replace("{url}", "https://github.com/test")
			: trimmed;
		const parsed = new URL(testUrl);
		if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isStrictLoopbackHost(parsed.hostname))) {
			return "";
		}
		return trimmed;
	} catch {
		return "";
	}
}

export function normalizeCustomTtsModels(raw: unknown): CustomTtsModelEntry[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: CustomTtsModelEntry[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const id = typeof rec.id === "string" ? rec.id.trim().slice(0, 64) : "";
		const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 80) : "";
		const dirPath = typeof rec.dirPath === "string" ? rec.dirPath.trim().slice(0, 500) : "";
		const langRaw = rec.language;
		const language: CustomTtsModelEntry["language"] =
			langRaw === "zh-en" || langRaw === "zh" || langRaw === "en" || langRaw === "other" ? langRaw : "zh-en";
		if (!id || !name || !dirPath || seen.has(id)) continue;
		seen.add(id);
		out.push({ id, name, dirPath, language });
	}
	return out;
}

export function normalizeProcessList(items: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of items) {
		const clean = normalizeProcessName(raw);
		if (clean && !seen.has(clean)) {
			seen.add(clean);
			out.push(clean);
		}
	}
	return out;
}

export function isProcessInList(processName: string, list: readonly string[]): boolean {
	const clean = normalizeProcessName(processName);
	if (!clean) return false;
	return list.some((entry) => normalizeProcessName(entry) === clean);
}

export function canOfferReplace(editability: Editability, processName: string, terminals: readonly string[] = DEFAULT_TERMINALS): boolean {
	if (isProcessInList(processName, terminals)) return false;
	if (editability === "readonly") return false;
	// Show Replace for confirmed editable fields and opaque DirectUI/Qt apps (e.g. WeChat/Telegram) where editability is unknown.
	return editability === "editable" || editability === "unknown";
}

/**
 * Privacy-preserving diagnostic ring buffer: stores ONLY structured metadata, never selected or translated text.
 */
export class DiagnosticBuffer {
	private readonly capacity: number;
	private readonly items: DiagnosticRecord[] = [];

	constructor(capacity = 30) {
		this.capacity = Math.max(1, capacity);
	}

	push(input: Partial<DiagnosticRecord> & { event: string; reason: string }): DiagnosticRecord {
		const rec: DiagnosticRecord = {
			timestamp: typeof input.timestamp === "number" ? input.timestamp : Date.now(),
			event: String(input.event).slice(0, 40),
			reason: String(input.reason).slice(0, 120),
			processName: normalizeProcessName(input.processName ?? "").slice(0, 64),
			trigger: input.trigger && VALID_TRIGGERS.has(input.trigger) ? input.trigger : "none",
			strategy: String(input.strategy ?? "none").slice(0, 32),
			editability: (input.editability === "editable" || input.editability === "readonly" ? input.editability : "unknown") as Editability,
		};
		this.items.unshift(rec);
		if (this.items.length > this.capacity) {
			this.items.length = this.capacity;
		}
		return rec;
	}

	list(): DiagnosticRecord[] {
		return [...this.items];
	}

	latest(): DiagnosticRecord | undefined {
		return this.items[0];
	}

	clear(): void {
		this.items.length = 0;
	}
}

/**
 * Incremental NDJSON line parser tolerant of CRLF and partial chunk boundaries.
 */
export class NdjsonLineParser {
	private buffer = "";

	push(chunk: string): HelperEvent[] {
		this.buffer += chunk;
		const lines = this.buffer.split(/\r?\n/);
		this.buffer = lines.pop() ?? "";
		const events: HelperEvent[] = [];
		for (const raw of lines) {
			const trimmed = raw.trim();
			if (!trimmed) continue;
			try {
				const parsed = JSON.parse(trimmed);
				if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
					events.push(parsed as HelperEvent);
				}
			} catch {
				// Ignore non-JSON noise lines.
			}
		}
		return events;
	}

	reset(): void {
		this.buffer = "";
	}
}
