import { createHash } from "node:crypto";
import path from "node:path";
import {
	FileSystemAdapter,
	MarkdownView,
	Menu,
	Notice,
	Plugin,
	WorkspaceLeaf,
	normalizePath,
	type Modifier,
} from "obsidian";
import {
	DEFAULT_SCREENSHOT_HOTKEY,
	resolveEffectiveScreenshotDir,
	resolveThreeWayHotkeyCollisions,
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
import { resolveEndpointConnection as resolveFloatingEndpointConnection } from "./floating/connection.ts";
import {
	CARD_BASE_HEIGHT,
	CARD_BASE_WIDTH,
	DesktopFloatingManager,
	clampCardBaseDimensions,
	type DesktopFloatingHost,
} from "./floating/desktop-floating-manager.ts";
import { isValidSavedCardCoordinate } from "./floating/cursor-position.ts";
import { FloatingCompanionView, type FloatingViewHost } from "./floating/floating-view.ts";
import { parseHotkeySpec as parseFloatingHotkeySpec, toObsidianHotkey } from "./floating/hotkey.ts";
import { normalizeExternalBrowserUrl } from "./floating/html-sanitize.ts";
import { corsSafeFetch } from "./floating/http.ts";
import { listAvailableModels } from "./floating/models.ts";
import { ensureFloatingPreloadFile } from "./floating/preload-bootstrap.ts";
import { maskSecretPreview } from "./floating/secret-guard.ts";
import { FloatingSessionStore } from "./floating/session-store.ts";
import { clampTranslatedTextScalePct } from "./floating/text-zoom.ts";
import {
	ConfigError as FloatingConfigError,
	TranslationCancelled as FloatingTranslationCancelled,
	VIEW_TYPE_FLOATING_COMPANION,
	type FloatingSession,
	type FloatingThemeMode,
	type ModelCatalogState,
} from "./floating/types.ts";
import { HelperBridge, type HelperStatusSnapshot } from "./helper-bridge.ts";
import {
	InAppOverlayManager,
	InAppSpeechController,
	type InAppCardErrorAction,
} from "./in-app-overlay.ts";
import { isPureModifierKey, isSelectAllKeyEvent } from "./in-app-overlay-utils.ts";
import { getLanguage, LANGUAGES, resolveSmartTargetLanguage, type Language } from "./languages.ts";
import {
	probeObsidianContentRect,
	probeObsidianSelection,
	probeObsidianSubRegions,
	readObsidianSelection,
	replaceObsidianSelection,
	type ObsidianSelectionAnchor,
	type ObsidianSelectionTargetSnapshot,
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
	DEFAULT_BYPASS_PROCESSES,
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
	type ReasoningEffort,
	type ScreenshotTranslateEngine,
	type SelectionAssistantSettings,
	type SherpaTtsPayload,
	type TranslationJob,
	type WindowAllocationPolicy,
} from "./types.ts";

const MODEL_SCAN_TIMEOUT_MS = 15_000;
const EMPTY_MODEL_CATALOG: ModelCatalogState = {
	connectionKey: "",
	models: [],
	pending: false,
	error: "",
	notice: "",
	updatedAt: 0,
};

const LEGACY_FLOATING_KEYS = [
	"globalHotkey",
	"globalHotkeyEnabled",
	"enableGlobalHotkeyInThisVault",
	"fallbackElectronGlobalShortcut",
	"bypassProcesses",
	"windowAllocationPolicy",
	"maxConcurrentWindows",
	"defaultPinned",
	"defaultBilingual",
	"defaultFontScalePct",
	"translationTextScalePct",
	"floatingCardWidth",
	"floatingCardHeight",
	"floatingCardCustomSize",
	"floatingCardX",
	"floatingCardY",
	"floatingCardHasSavedPosition",
	"floatingThemeMode",
	"autoTranslateClipboardOnOpen",
	"skipUrlAndCodeTranslation",
	"secretGuardEnabled",
	"saveFolder",
] as const;

type LegacyFloatingKey = (typeof LEGACY_FLOATING_KEYS)[number];

const LEGACY_ATOMIC_CONNECTION_KEYS = [
	"apiFormat",
	"endpoint",
	"customApiKeySecret",
	"model",
	"maxTokens",
	"reasoningEffort",
] as const;

const LEGACY_ATOMIC_CONNECTION_GROUP = [
	...LEGACY_ATOMIC_CONNECTION_KEYS,
	"apiKeySecret",
] as const;

const LEGACY_SHARED_PREF_KEYS = [
	"primaryTargetLanguage",
	"secondaryTargetLanguage",
	"wordDictionaryCardEnabled",
	"translationCustomPrompt",
] as const;

const LEGACY_COUPLED_KEY_GROUPS: ReadonlyArray<readonly string[]> = [
	LEGACY_ATOMIC_CONNECTION_GROUP,
	["floatingCardCustomSize", "floatingCardWidth", "floatingCardHeight"],
	["floatingCardHasSavedPosition", "floatingCardX", "floatingCardY"],
];

export type LegacyImportedKey =
	| LegacyFloatingKey
	| (typeof LEGACY_ATOMIC_CONNECTION_KEYS)[number]
	| (typeof LEGACY_SHARED_PREF_KEYS)[number]
	| "anthropicApiKeySecret"
	| "apiKeySecret"
	| "blacklistProcesses";

const ALL_MIGRATABLE_LEGACY_KEYS: readonly string[] = [
	...LEGACY_FLOATING_KEYS,
	...LEGACY_ATOMIC_CONNECTION_GROUP,
	...LEGACY_SHARED_PREF_KEYS,
];
const ALL_MIGRATABLE_LEGACY_KEY_SET = new Set<string>(ALL_MIGRATABLE_LEGACY_KEYS);

export type LegacyFloatingLoadResult =
	| { status: "missing" }
	| { status: "failed"; error: string }
	| { status: "loaded"; data: Record<string, unknown> };

export function computeShouldHelperRun(
	settings: Pick<SelectionAssistantSettings, "enabled">,
): boolean {
	return Boolean(settings.enabled);
}

export function resolveObsidianEventFloatingCardTarget(opts: {
	isFloatingCard?: boolean;
	cardHwnd: number;
	hasCardWithHwnd: (hwnd: number) => boolean;
	getFocusedCardSessionId: (hwnd?: number) => string | null;
}): { isCard: boolean; cardHwnd: number; sessionId: string | null } {
	if (opts.isFloatingCard || (opts.cardHwnd > 0 && opts.hasCardWithHwnd(opts.cardHwnd))) {
		const sessionId =
			(opts.cardHwnd > 0 ? opts.getFocusedCardSessionId(opts.cardHwnd) : null) ??
			opts.getFocusedCardSessionId() ??
			null;
		return { isCard: true, cardHwnd: opts.cardHwnd, sessionId };
	}
	const focusedSessionId = opts.getFocusedCardSessionId();
	if (focusedSessionId) {
		return { isCard: true, cardHwnd: 0, sessionId: focusedSessionId };
	}
	return { isCard: false, cardHwnd: 0, sessionId: null };
}

export function snapshotPendingMigrationBaseline(
	settings: SelectionAssistantSettings,
): Record<string, string> {
	const snap: Record<string, string> = {};
	const rec = settings as unknown as Record<string, unknown>;
	for (const key of ALL_MIGRATABLE_LEGACY_KEYS) {
		snap[key] = JSON.stringify(rec[key]);
	}
	return snap;
}

export function pruneUserModifiedPendingMigrationKeys(
	settings: SelectionAssistantSettings,
	baseline: Record<string, string> | null,
): void {
	if (
		settings.migratedFromFloatingCompanion ||
		!Array.isArray(settings.pendingLegacyMigrationUnsetKeys) ||
		!baseline
	) {
		return;
	}
	const rec = settings as unknown as Record<string, unknown>;
	const modifiedKeys = new Set<string>();
	for (const key of ALL_MIGRATABLE_LEGACY_KEYS) {
		const curJson = JSON.stringify(rec[key]);
		if (Object.prototype.hasOwnProperty.call(baseline, key) && curJson !== baseline[key]) {
			baseline[key] = curJson;
			modifiedKeys.add(key);
		}
	}
	if (modifiedKeys.size === 0) return;
	for (const group of LEGACY_COUPLED_KEY_GROUPS) {
		if (group.some((k) => modifiedKeys.has(k))) {
			for (const k of group) {
				modifiedKeys.add(k);
			}
		}
	}
	settings.pendingLegacyMigrationUnsetKeys = settings.pendingLegacyMigrationUnsetKeys.filter(
		(key) => !modifiedKeys.has(key),
	);
}

export function isLegacyFloatingCompanionEnabled(app: {
	plugins?: {
		enabledPlugins?: Set<string>;
		plugins?: Record<string, unknown>;
	};
}): boolean {
	const mgr = app?.plugins;
	if (!mgr) return false;
	if (mgr.enabledPlugins && typeof mgr.enabledPlugins.has === "function") {
		if (mgr.enabledPlugins.has("floating-companion")) return true;
	}
	return Boolean(
		mgr.plugins &&
			typeof mgr.plugins === "object" &&
			Object.prototype.hasOwnProperty.call(mgr.plugins, "floating-companion"),
	);
}

interface ElectronBrowserWindowLike {
	webContents?: {
		setBackgroundThrottling?: (allowed: boolean) => void;
	};
}

interface ElectronGlobalShortcutLike {
	register(accelerator: string, callback: () => void): boolean;
	unregister(accelerator: string): void;
}

export interface FloatingTriggerOptions {
	forceNewWindow?: boolean;
	isIncognito?: boolean;
	prefillText?: string;
	clipboardExcludedByOs?: boolean;
	hasRichFormat?: boolean;
	fgHwnd?: number;
}

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

function formatLocalTimestamp(date: Date): string {
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

function toElectronAccelerator(raw: string): string | null {
	const spec = parseFloatingHotkeySpec(raw);
	if (!spec.valid) return null;
	const parts: string[] = [];
	if (spec.ctrl) parts.push("Control");
	if (spec.alt) parts.push("Alt");
	if (spec.shift) parts.push("Shift");
	if (spec.win) parts.push("Super");
	parts.push(spec.keyName.length === 1 ? spec.keyName.toUpperCase() : spec.keyName);
	return parts.join("+");
}

function getElectronGlobalShortcut(): ElectronGlobalShortcutLike | null {
	try {
		const req = (window as unknown as { require?: (id: string) => unknown }).require;
		if (typeof req !== "function") return null;
		const electron = req("electron") as {
			globalShortcut?: ElectronGlobalShortcutLike;
			remote?: { globalShortcut?: ElectronGlobalShortcutLike };
		} | null;
		return electron?.remote?.globalShortcut ?? electron?.globalShortcut ?? null;
	} catch {
		return null;
	}
}

function getMainElectronWindow(): ElectronBrowserWindowLike | undefined {
	return (window as unknown as { electronWindow?: ElectronBrowserWindowLike }).electronWindow;
}

function normalizeReasoningEffort(raw: unknown): ReasoningEffort {
	if (
		raw === "default" ||
		raw === "none" ||
		raw === "low" ||
		raw === "medium" ||
		raw === "high"
	) {
		return raw;
	}
	return DEFAULT_SETTINGS.reasoningEffort;
}

function clampBoundedInt(raw: unknown, min: number, max: number, fallback: number): number {
	const num = typeof raw === "number" ? raw : Number(raw);
	if (!Number.isFinite(num)) return fallback;
	return Math.max(min, Math.min(max, Math.round(num)));
}

function normalizeAllocationPolicy(raw: unknown): WindowAllocationPolicy {
	return raw === "always-new" ? "always-new" : "smart-multi";
}

function normalizeFloatingThemeMode(raw: unknown): FloatingThemeMode {
	return raw === "dark" || raw === "light" ? raw : "system";
}

function parseHwndNumber(hwndStr: string | undefined, hwndNum?: number): number {
	if (typeof hwndNum === "number" && Number.isFinite(hwndNum) && hwndNum > 0) {
		return Math.trunc(hwndNum);
	}
	if (!hwndStr) return 0;
	const clean = hwndStr.trim().replace(/^0x/i, "");
	if (!clean) return 0;
	const parsed = Number.parseInt(clean, 16);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function normalizeLegacyLoadInput(
	legacyInput: LegacyFloatingLoadResult | Record<string, unknown> | null,
): LegacyFloatingLoadResult {
	if (!legacyInput || typeof legacyInput !== "object") {
		return { status: "missing" };
	}
	if (
		"status" in legacyInput &&
		(legacyInput.status === "missing" ||
			legacyInput.status === "failed" ||
			legacyInput.status === "loaded")
	) {
		return legacyInput as LegacyFloatingLoadResult;
	}
	return { status: "loaded", data: legacyInput };
}

export function migrateLegacyFloatingSettings(
	saved: Partial<SelectionAssistantSettings> | null,
	current: SelectionAssistantSettings,
	legacyInput: LegacyFloatingLoadResult | Record<string, unknown> | null,
	vaultBase: string | undefined,
): {
	settings: SelectionAssistantSettings;
	migrated: boolean;
	retryLater: boolean;
	persistPendingKeys: boolean;
	importedKeys: LegacyImportedKey[];
	hotkeyCollisionReason: string;
} {
	const loadState = normalizeLegacyLoadInput(legacyInput);
	const hasSavedKey = (key: string): boolean =>
		saved !== null &&
		typeof saved === "object" &&
		Object.prototype.hasOwnProperty.call(saved, key) &&
		(saved as Record<string, unknown>)[key] !== undefined;
	const hasPendingSnapshot = Array.isArray(saved?.pendingLegacyMigrationUnsetKeys);
	const pendingSet = hasPendingSnapshot
		? new Set(
				saved!.pendingLegacyMigrationUnsetKeys!.filter(
					(k): k is string => typeof k === "string" && ALL_MIGRATABLE_LEGACY_KEY_SET.has(k),
				),
			)
		: null;
	const isEligibleForImport = (key: string): boolean =>
		pendingSet !== null ? pendingSet.has(key) : !hasSavedKey(key);

	if (loadState.status === "failed") {
		const pendingUnset = ALL_MIGRATABLE_LEGACY_KEYS.filter((k) => isEligibleForImport(k));
		return {
			settings: {
				...current,
				migratedFromFloatingCompanion: false,
				pendingLegacyMigrationUnsetKeys: pendingUnset,
			},
			migrated: false,
			retryLater: true,
			persistPendingKeys: !hasPendingSnapshot,
			importedKeys: [],
			hotkeyCollisionReason: "",
		};
	}
	if (loadState.status === "missing") {
		const clean: SelectionAssistantSettings = {
			...current,
			migratedFromFloatingCompanion: true,
			pendingLegacyMigrationUnsetKeys: null,
		};
		return {
			settings: clean,
			migrated: !current.migratedFromFloatingCompanion || hasPendingSnapshot,
			retryLater: false,
			persistPendingKeys: false,
			importedKeys: [],
			hotkeyCollisionReason: "",
		};
	}

	const legacyRaw = loadState.data;
	const merged: Partial<SelectionAssistantSettings> = {
		...current,
		pendingLegacyMigrationUnsetKeys: null,
	};
	const importedKeys: LegacyImportedKey[] = [];

	for (const key of LEGACY_FLOATING_KEYS) {
		if (!isEligibleForImport(key)) continue;
		if (!Object.prototype.hasOwnProperty.call(legacyRaw, key)) continue;
		const val = legacyRaw[key];
		if (val === undefined) continue;
		(merged as Record<string, unknown>)[key] = val;
		importedKeys.push(key);
	}

	for (const key of LEGACY_SHARED_PREF_KEYS) {
		if (!isEligibleForImport(key)) continue;
		if (!Object.prototype.hasOwnProperty.call(legacyRaw, key)) continue;
		const val = legacyRaw[key];
		if (val === undefined) continue;
		(merged as Record<string, unknown>)[key] = val;
		importedKeys.push(key);
	}

	const canImportConnectionGroup = LEGACY_ATOMIC_CONNECTION_GROUP.every((key) =>
		isEligibleForImport(key),
	);
	if (canImportConnectionGroup) {
		for (const key of LEGACY_ATOMIC_CONNECTION_KEYS) {
			if (!Object.prototype.hasOwnProperty.call(legacyRaw, key)) continue;
			const val = legacyRaw[key];
			if (val === undefined) continue;
			(merged as Record<string, unknown>)[key] = val;
			importedKeys.push(key);
		}

		const legacyApiSecret =
			typeof legacyRaw.apiKeySecret === "string" && legacyRaw.apiKeySecret.trim()
				? legacyRaw.apiKeySecret.trim()
				: "";
		const legacyAnthropicSecret =
			typeof legacyRaw.anthropicApiKeySecret === "string" &&
			legacyRaw.anthropicApiKeySecret.trim()
				? legacyRaw.anthropicApiKeySecret.trim()
				: "";
		if (legacyApiSecret) {
			merged.apiKeySecret = legacyApiSecret;
			importedKeys.push("apiKeySecret");
		} else if (legacyAnthropicSecret) {
			merged.apiKeySecret = legacyAnthropicSecret;
			importedKeys.push("anthropicApiKeySecret");
		}
	}

	const legacyBlA = Array.isArray(legacyRaw.blacklistProcesses)
		? (legacyRaw.blacklistProcesses as string[])
		: [];
	const legacyBlB = Array.isArray(legacyRaw.blacklist) ? (legacyRaw.blacklist as string[]) : [];
	if (legacyBlA.length > 0 || legacyBlB.length > 0) {
		const baseBlacklist = normalizeProcessList(
			Array.isArray(saved?.blacklist) ? saved.blacklist : current.blacklist,
		);
		const unionBlacklist = normalizeProcessList([
			...baseBlacklist,
			...legacyBlA,
			...legacyBlB,
		]);
		if (unionBlacklist.length !== baseBlacklist.length) {
			merged.blacklist = unionBlacklist;
			importedKeys.push("blacklistProcesses");
		}
	}

	// Preserve existing custom size even if legacy file stored width/height with floatingCardCustomSize: true
	const rehydratedRes = hydrateSettings(merged, vaultBase);
	const rehydrated = rehydratedRes.settings;
	rehydrated.migratedFromFloatingCompanion = true;
	rehydrated.pendingLegacyMigrationUnsetKeys = null;
	return {
		settings: rehydrated,
		migrated: true,
		retryLater: false,
		persistPendingKeys: false,
		importedKeys,
		hotkeyCollisionReason: rehydratedRes.hotkeyCollisionReason,
	};
}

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

export function hydrateSettings(
	saved: Partial<SelectionAssistantSettings> | null,
	vaultBase: string | undefined,
): {
	settings: SelectionAssistantSettings;
	migrated: boolean;
	hotkeyCollisionReason: string;
} {
	const boolOr = (val: unknown, fallback: boolean): boolean => (typeof val === "boolean" ? val : fallback);
	const trimmedStr = (val: unknown): string => (typeof val === "string" ? val.trim() : "");
	const layout = resolveToolbarLayout(saved);
	const resolvedHotkeys = resolveThreeWayHotkeyCollisions({
		screenshotHotkey: saved?.screenshotHotkey ?? DEFAULT_SCREENSHOT_HOTKEY,
		screenshotTranslateHotkey: saved?.screenshotTranslateHotkey,
		globalHotkey: trimmedStr(saved?.globalHotkey) || DEFAULT_SETTINGS.globalHotkey,
		globalHotkeyEnabled: boolOr(saved?.globalHotkeyEnabled, DEFAULT_SETTINGS.globalHotkeyEnabled),
	});
	const hasCustomSize = saved?.floatingCardCustomSize === true;
	const clampedSize = hasCustomSize
		? clampCardBaseDimensions(saved?.floatingCardWidth, saved?.floatingCardHeight)
		: { width: CARD_BASE_WIDTH, height: CARD_BASE_HEIGHT };
	const hasSavedPosition =
		saved?.floatingCardHasSavedPosition === true &&
		isValidSavedCardCoordinate(saved?.floatingCardX) &&
		isValidSavedCardCoordinate(saved?.floatingCardY);
	return {
		migrated: layout.migrated || Boolean(resolvedHotkeys.collisionReason),
		hotkeyCollisionReason: resolvedHotkeys.collisionReason,
		settings: {
			...DEFAULT_SETTINGS,
			...saved,
			reasoningEffort: normalizeReasoningEffort(saved?.reasoningEffort),
			selectAllToolbarEnabled: boolOr(
				saved?.selectAllToolbarEnabled,
				DEFAULT_SETTINGS.selectAllToolbarEnabled,
			),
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
			screenshotHotkey: resolvedHotkeys.screenshotHotkey,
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
			screenshotTranslateHotkey: resolvedHotkeys.screenshotTranslateHotkey,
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
			globalHotkey: resolvedHotkeys.globalHotkey,
			globalHotkeyEnabled: resolvedHotkeys.globalHotkeyEnabled,
			enableGlobalHotkeyInThisVault: boolOr(
				saved?.enableGlobalHotkeyInThisVault,
				DEFAULT_SETTINGS.enableGlobalHotkeyInThisVault,
			),
			fallbackElectronGlobalShortcut: boolOr(
				saved?.fallbackElectronGlobalShortcut,
				DEFAULT_SETTINGS.fallbackElectronGlobalShortcut,
			),
			bypassProcesses: normalizeProcessList(
				Array.isArray(saved?.bypassProcesses) ? saved.bypassProcesses : DEFAULT_BYPASS_PROCESSES,
			),
			windowAllocationPolicy: normalizeAllocationPolicy(saved?.windowAllocationPolicy),
			maxConcurrentWindows: clampBoundedInt(
				saved?.maxConcurrentWindows,
				1,
				20,
				DEFAULT_SETTINGS.maxConcurrentWindows,
			),
			defaultPinned: boolOr(saved?.defaultPinned, DEFAULT_SETTINGS.defaultPinned),
			defaultBilingual: boolOr(saved?.defaultBilingual, DEFAULT_SETTINGS.defaultBilingual),
			defaultFontScalePct: clampBoundedInt(
				saved?.defaultFontScalePct,
				70,
				200,
				DEFAULT_SETTINGS.defaultFontScalePct,
			),
			translationTextScalePct: clampTranslatedTextScalePct(saved?.translationTextScalePct),
			floatingCardWidth: clampedSize.width,
			floatingCardHeight: clampedSize.height,
			floatingCardCustomSize: hasCustomSize,
			floatingCardX: hasSavedPosition ? Math.round(saved!.floatingCardX!) : 0,
			floatingCardY: hasSavedPosition ? Math.round(saved!.floatingCardY!) : 0,
			floatingCardHasSavedPosition: hasSavedPosition,
			floatingThemeMode: normalizeFloatingThemeMode(saved?.floatingThemeMode),
			autoTranslateClipboardOnOpen: boolOr(
				saved?.autoTranslateClipboardOnOpen,
				DEFAULT_SETTINGS.autoTranslateClipboardOnOpen,
			),
			skipUrlAndCodeTranslation: boolOr(
				saved?.skipUrlAndCodeTranslation,
				DEFAULT_SETTINGS.skipUrlAndCodeTranslation,
			),
			secretGuardEnabled: boolOr(saved?.secretGuardEnabled, DEFAULT_SETTINGS.secretGuardEnabled),
			saveFolder: trimmedStr(saved?.saveFolder) || DEFAULT_SETTINGS.saveFolder,
			migratedFromFloatingCompanion: boolOr(saved?.migratedFromFloatingCompanion, false),
			pendingLegacyMigrationUnsetKeys:
				!boolOr(saved?.migratedFromFloatingCompanion, false) &&
				Array.isArray(saved?.pendingLegacyMigrationUnsetKeys)
					? saved!.pendingLegacyMigrationUnsetKeys!.filter(
							(k): k is string =>
								typeof k === "string" && ALL_MIGRATABLE_LEGACY_KEY_SET.has(k),
						)
					: null,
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
	obsidianTarget?: ObsidianSelectionTargetSnapshot;
	lastTarget: Language;
	job?: TranslationJob;
}

export default class SelectionAssistantPlugin
	extends Plugin
	implements FloatingViewHost, DesktopFloatingHost
{
	settings: SelectionAssistantSettings = { ...DEFAULT_SETTINGS };
	readonly diagnostics = new DiagnosticBuffer(40);
	readonly ttsDownloader = new OfflineTtsDownloadManager();
	store!: FloatingSessionStore;
	desktopFloating!: DesktopFloatingManager;
	preloadPath = "";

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
	private saveQueue: Promise<void> = Promise.resolve();
	private modelCatalog: ModelCatalogState = { ...EMPTY_MODEL_CATALOG };
	private readonly modelCatalogListeners = new Set<(state: ModelCatalogState) => void>();
	private modelScanAbort: AbortController | null = null;
	private modelScanSeq = 0;
	private registeredFallbackAccelerator: string | null = null;
	private readonly markdownActionViews = new WeakSet<MarkdownView>();
	private readonly addedMarkdownActionEls = new Set<HTMLElement>();
	private primaryCommandRegistered = false;
	private primaryCommandSignature = "";
	private activatingSidebarPromise: Promise<WorkspaceLeaf | null> | null = null;
	private isUnloaded = false;
	private throttlingDisabledByStream = false;
	private lastHelperFloatingHotkeyAt = 0;
	private lastCardSelectionByHwnd = new Map<number, string>();
	private lastCardSelectionBySessionId = new Map<string, string>();
	private pendingMigrationBaseline: Record<string, string> | null = null;
	private floatingTtsActive = false;
	private floatingTtsText = "";
	private warnedLegacyPluginConflict = false;

	private warnIfLegacyFloatingCompanionEnabled(): void {
		if (this.warnedLegacyPluginConflict) return;
		const appWithPlugins = this.app as unknown as {
			plugins?: { enabledPlugins?: Set<string>; plugins?: Record<string, unknown> };
		};
		if (!isLegacyFloatingCompanionEnabled(appWithPlugins)) return;
		this.warnedLegacyPluginConflict = true;
		this.recordDiagnostic({
			event: "plugin_conflict",
			reason: "legacy-floating-companion-enabled",
			processName: "obsidian",
			strategy: "startup",
		});
		new Notice(
			"检测到旧版独立插件 Floating Companion 仍处于启用状态：请在「设置 → 第三方插件」中关闭 Floating Companion，避免悬浮热键重复触发。",
			9000,
		);
	}

	async onload(): Promise<void> {
		this.isUnloaded = false;
		const saved = (await this.loadData()) as Partial<SelectionAssistantSettings> | null;
		const hydrated = hydrateSettings(saved, this.getVaultBasePath());
		this.settings = hydrated.settings;
		const migratedLegacy = await this.migrateLegacyFloatingCompanionDataIfNeeded(saved);
		if (Array.isArray(this.settings.pendingLegacyMigrationUnsetKeys)) {
			this.pendingMigrationBaseline = snapshotPendingMigrationBaseline(this.settings);
		}
		if (hydrated.migrated || migratedLegacy.migrated || migratedLegacy.persistPendingKeys) {
			this.scheduleSaveSettings(500);
		}
		const startupHotkeyCollision =
			migratedLegacy.hotkeyCollisionReason || hydrated.hotkeyCollisionReason;
		if (startupHotkeyCollision) {
			this.recordDiagnostic({
				event: "hotkey_conflict",
				reason: startupHotkeyCollision,
				processName: "obsidian",
				strategy: "startup",
			});
			new Notice(
				`快捷键冲突保护：悬浮翻译热键 (${this.settings.globalHotkey}) 与截图热键冲突，已自动保留截图热键并暂停全局悬浮热键（可在设置中重新指定）。`,
				7000,
			);
		}
		this.preloadPath = this.resolvePluginAssetPath("floating-preload.cjs");
		ensureFloatingPreloadFile(this.preloadPath);
		this.warnIfLegacyFloatingCompanionEnabled();

		this.store = new FloatingSessionStore({
			onActiveStreamCountChange: (count) => this.handleActiveStreamCountChange(count),
			defaultFetchFn: corsSafeFetch,
			getActiveSkills: () =>
				resolveActiveTranslationSkills(this.settings, {
					vaultBasePath: this.getVaultBasePath(),
				}).skills,
			runVisionStream: (req) => {
				const conn = this.getVisionConnection();
				const primary = getLanguage(this.settings.primaryTargetLanguage) ?? LANGUAGES[0];
				const secondary = getLanguage(this.settings.secondaryTargetLanguage) ?? LANGUAGES[1];
				const explicitTarget = req.explicitTargetCode
					? getLanguage(req.explicitTargetCode)
					: undefined;
				const customPrompt = normalizeCustomPrompt(this.settings.translationCustomPrompt);
				const skills = resolveActiveTranslationSkills(this.settings, {
					vaultBasePath: this.getVaultBasePath(),
				}).skills;
				const job = startImageTranslation(conn, {
					image: req.image,
					primary,
					secondary,
					explicitTarget,
					customPrompt,
					skills,
					onReasoning: req.onReasoning,
					onText: req.onDelta,
					fetchFn: req.fetchFn,
				});
				return { model: conn.model, job };
			},
		});
		this.desktopFloating = new DesktopFloatingManager(this);
		this.register(this.store.subscribe(() => this.updateStatusBar()));

		this.registerView(
			VIEW_TYPE_FLOATING_COMPANION,
			(leaf) => new FloatingCompanionView(leaf, this),
		);

		this.testSpeech = new InAppSpeechController({
			onStateChange: (state) => {
				if (!state.speaking) {
					this.floatingTtsActive = false;
					this.floatingTtsText = "";
				}
			},
			onError: (msg) => {
				this.floatingTtsActive = false;
				this.floatingTtsText = "";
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
					this.helper.syncFloatingCardHwnds(this.desktopFloating?.getActiveCardHwnds() ?? []);
					this.desktopFloating?.syncAllCardsTopmostToHelper();
				}
				this.wasCompanionRunning = nowRunning;
				this.syncFallbackGlobalShortcut();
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
				if (this.desktopFloating?.getFocusedSessionId()) {
					this.recordDiagnostic({
						event: "replace",
						reason: "window-changed",
						processName: "obsidian",
						strategy: "inapp",
						editability: "readonly",
					});
					return { ok: false, reason: "window-changed" };
				}
				if (
					!this.activeSession ||
					this.activeSession.host !== "inapp" ||
					this.activeSession.editability !== "editable" ||
					!this.activeSession.obsidianTarget
				) {
					this.recordDiagnostic({
						event: "replace",
						reason: "selection-changed",
						processName: "obsidian",
						strategy: "inapp",
						editability: "readonly",
					});
					return { ok: false, reason: "selection-changed" };
				}
				const res = replaceObsidianSelection(
					this.app,
					text,
					this.activeSession.obsidianTarget,
				);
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
			onPinToFloatingCard: (info) => {
				if (this.isUnloaded || !this.settings.enabled) {
					if (!this.isUnloaded) {
						new Notice("划词助手当前已暂停，请先开启后再使用。");
					}
					return false;
				}
				if (!info.isImage && !info.sourceText.trim() && !info.translatedText.trim()) {
					new Notice("当前没有可转入悬浮窗的内容。");
					return false;
				}
				void this.promoteSelectionToFloatingCard({
					token: this.activeSession?.host === "inapp" ? this.activeSession.token : undefined,
					sourceText: info.sourceText,
					translatedText: info.translatedText,
					targetLang: info.targetLangCode,
					mode: info.mode,
					isComplete: info.isComplete,
					isTruncated: info.isTruncated,
				});
				return true;
			},
		});

		this.register(this.inAppOverlay.attachWindow(window));
		if (process.platform === "darwin") {
			this.register(this.attachMacGestureNotifier(window));
		} else {
			this.register(this.attachCompanionSelectAllNotifier(window));
		}
		this.registerEvent(
			this.app.workspace.on("window-open", (_workspaceWin, win) => {
				const detach = this.inAppOverlay.attachWindow(win);
				this.popoutDisposers.set(win, detach);
				if (process.platform === "darwin") {
					this.macGestureDisposers.set(win, this.attachMacGestureNotifier(win));
				} else {
					this.macGestureDisposers.set(win, this.attachCompanionSelectAllNotifier(win));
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

		const ribbonEl = this.addRibbonIcon(
			"languages",
			"Floating Companion & Selection Assistant (点击打开右侧栏 · Ctrl/中键新标签 · 右键窗口菜单)",
			(evt) => {
				if (evt.ctrlKey || evt.metaKey) {
					void this.createNewSidebarTab({
						isIncognito: evt.shiftKey,
						translateClipboard: this.settings.autoTranslateClipboardOnOpen,
					});
					return;
				}
				void this.activateRightSidebarView({ focusInput: true });
			},
		);
		this.registerDomEvent(ribbonEl, "auxclick", (evt) => {
			if (evt.button === 1) {
				evt.preventDefault();
				void this.createNewSidebarTab({
					isIncognito: false,
					translateClipboard: this.settings.autoTranslateClipboardOnOpen,
				});
			}
		});
		this.registerDomEvent(ribbonEl, "contextmenu", (evt) => {
			evt.preventDefault();
			this.showWindowManagerMenu(evt);
		});

		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass("sa-status-item");
		this.registerDomEvent(this.statusBarEl, "click", () => {
			void this.toggleEnabled();
		});
		this.registerDomEvent(this.statusBarEl, "contextmenu", (evt) => {
			evt.preventDefault();
			this.showWindowManagerMenu(evt);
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

		this.registerFloatingCommands();
		this.registerMarkdownHeaderActions();

		this.registerEvent(
			this.app.workspace.on("css-change", () => {
				this.syncHelperState();
				this.desktopFloating?.refreshThemeOnAllCards();
			}),
		);

		this.registerDomEvent(window, "beforeunload", () => {
			this.unregisterFallbackShortcut();
			this.desktopFloating?.disposeAll();
			this.helper?.stop();
		});

		if (this.shouldHelperRun()) {
			this.helper.start(this.settings, this.currentTheme());
		}
		this.syncFallbackGlobalShortcut();

		this.app.workspace.onLayoutReady(() => {
			this.warnIfLegacyFloatingCompanionEnabled();
			this.attachMarkdownActionToOpenLeaves();
			this.updateStatusBar();
			void this.refreshAvailableModels({ silent: true });
		});
	}

	onunload(): void {
		this.isUnloaded = true;
		this.modelScanAbort?.abort();
		this.modelScanAbort = null;
		this.modelCatalogListeners.clear();
		this.unregisterFallbackShortcut();
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
			void this.persistSettingsData();
		}
		this.clearActiveSession(true);
		this.lastCardSelectionByHwnd.clear();
		this.lastCardSelectionBySessionId.clear();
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
		this.desktopFloating?.disposeAll();
		this.ttsDownloader.cancelAll();
		this.helper?.stop();
		for (const btnEl of this.addedMarkdownActionEls) {
			try {
				btnEl.remove();
			} catch {
				// ignore
			}
		}
		this.addedMarkdownActionEls.clear();
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_FLOATING_COMPANION)) {
			try {
				leaf.detach();
			} catch {
				// ignore
			}
		}
		this.store?.disposeAll();
		if (this.throttlingDisabledByStream) {
			getMainElectronWindow()?.webContents?.setBackgroundThrottling?.(true);
			this.throttlingDisabledByStream = false;
		}
	}

	private persistSettingsData(): Promise<void> {
		pruneUserModifiedPendingMigrationKeys(this.settings, this.pendingMigrationBaseline);
		const next = this.saveQueue.then(
			() => this.saveData(this.settings),
			() => this.saveData(this.settings),
		);
		this.saveQueue = next.catch(() => {
			// Keep queue alive even if disk save fails.
		});
		return next;
	}

	async saveSettings(): Promise<void> {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		await this.persistSettingsData();
		this.syncPrimaryCommandBinding();
		this.syncFallbackGlobalShortcut();
		this.desktopFloating?.refreshThemeOnAllCards();
		this.notifyModelCatalogListeners();
		this.updateStatusBar();
	}

	scheduleSaveSettings(delayMs = 250): void {
		if (this.saveTimer) clearTimeout(this.saveTimer);
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			void this.persistSettingsData();
		}, delayMs);
	}

	private resolvePluginAssetPath(fileName: string): string {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) return "";
		return path.join(
			adapter.getBasePath(),
			this.app.vault.configDir,
			"plugins",
			this.manifest.id,
			fileName,
		);
	}

	private shouldHelperRun(): boolean {
		return computeShouldHelperRun(this.settings);
	}

	private async migrateLegacyFloatingCompanionDataIfNeeded(
		saved: Partial<SelectionAssistantSettings> | null,
	): Promise<{
		migrated: boolean;
		persistPendingKeys: boolean;
		hotkeyCollisionReason: string;
	}> {
		if (this.settings.migratedFromFloatingCompanion) {
			return { migrated: false, persistPendingKeys: false, hotkeyCollisionReason: "" };
		}
		const legacyPath = normalizePath(
			`${this.app.vault.configDir}/plugins/floating-companion/data.json`,
		);
		let loadResult: LegacyFloatingLoadResult;
		try {
			const exists = await this.app.vault.adapter.exists(legacyPath);
			if (!exists) {
				loadResult = { status: "missing" };
			} else {
				const rawText = await this.app.vault.adapter.read(legacyPath);
				const parsed: unknown = JSON.parse(rawText);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					loadResult = {
						status: "loaded",
						data: parsed as Record<string, unknown>,
					};
				} else {
					loadResult = {
						status: "failed",
						error: "invalid-json-root",
					};
				}
			}
		} catch (err) {
			loadResult = {
				status: "failed",
				error: err instanceof Error ? err.message : String(err),
			};
		}
		const migrated = migrateLegacyFloatingSettings(
			saved,
			this.settings,
			loadResult,
			this.getVaultBasePath(),
		);
		this.settings = migrated.settings;
		if (loadResult.status === "failed") {
			this.recordDiagnostic({
				event: "migrate_error",
				reason: `floating-companion:${loadResult.error.slice(0, 80)}`,
				processName: "obsidian",
				strategy: "migration",
			});
			return {
				migrated: false,
				persistPendingKeys: migrated.persistPendingKeys,
				hotkeyCollisionReason: "",
			};
		}
		if (migrated.importedKeys.length > 0) {
			this.recordDiagnostic({
				event: "migrate",
				reason: `floating-companion:${migrated.importedKeys.length}`,
				processName: "obsidian",
				strategy: "migration",
			});
		}
		return {
			migrated: migrated.migrated,
			persistPendingKeys: false,
			hotkeyCollisionReason: migrated.hotkeyCollisionReason,
		};
	}

	private async toggleEnabled(): Promise<void> {
		this.settings.enabled = !this.settings.enabled;
		await this.saveSettings();
		this.syncHelperState();
		if (this.settings.enabled && !this.modelCatalog.connectionKey && !this.modelCatalog.pending) {
			void this.refreshAvailableModels({ silent: true });
		}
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
			this.store?.stopAllStreams();
			this.inAppOverlay?.dismissAll();
			this.inAppOverlay?.stopSpeech();
			this.testSpeech?.stop();
			this.floatingTtsActive = false;
			this.floatingTtsText = "";
		}
		const helperSt = this.helper.getStatus().state;
		if (this.shouldHelperRun()) {
			if (helperSt === "stopped" || helperSt === "error") {
				this.helper.start(this.settings, theme);
			} else {
				this.helper.configure(this.settings, theme);
			}
		} else if (helperSt !== "stopped") {
			this.helper.stop();
		}
		this.syncPrimaryCommandBinding();
		this.syncFallbackGlobalShortcut();
		this.desktopFloating?.refreshThemeOnAllCards();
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
		this.floatingTtsActive = false;
		this.floatingTtsText = "";
		if (this.helper.getStatus().state === "running") {
			this.helper.send({ type: "stop_speak" });
		}
		this.inAppOverlay?.stopSpeech();
		this.testSpeech?.stop();
	}

	speakText(text: string): void {
		const trimmed = text.trim();
		if (!trimmed) return;
		if (this.floatingTtsActive && this.floatingTtsText === trimmed) {
			this.stopSpeak();
			return;
		}
		this.floatingTtsActive = true;
		this.floatingTtsText = trimmed;
		if (this.helper.getStatus().state === "running") {
			this.helper.send({
				type: "speak",
				text: trimmed,
				target: "selection",
				voice: this.settings.ttsVoice,
				rate: this.settings.ttsRate,
				volume: this.settings.ttsVolume,
			});
			return;
		}
		this.inAppOverlay?.stopSpeech();
		const targetWin = typeof activeWindow !== "undefined" ? activeWindow : window;
		const detected = detectLanguage(trimmed).language?.code ?? "zh-Hans";
		this.testSpeech.speak(
			targetWin,
			trimmed,
			"selection",
			detected,
			this.settings.ttsRate,
			this.settings.ttsVolume,
			this.settings.ttsVoice,
		);
	}

	getApiKeys(): ApiKeys {
		return this.apiKeys();
	}

	getModelCatalog(): ModelCatalogState {
		return this.modelCatalog;
	}

	subscribeModelCatalog(listener: (state: ModelCatalogState) => void): () => void {
		this.modelCatalogListeners.add(listener);
		return () => {
			this.modelCatalogListeners.delete(listener);
		};
	}

	private notifyModelCatalogListeners(): void {
		for (const fn of Array.from(this.modelCatalogListeners)) {
			try {
				fn(this.modelCatalog);
			} catch {
				// ignore listener error
			}
		}
	}

	listVaultSecretIds(): string[] {
		const raw = (this.app.secretStorage as { listSecrets?: () => string[] } | undefined)?.listSecrets?.();
		return Array.isArray(raw) ? raw.filter((id) => typeof id === "string" && id.trim().length > 0) : [];
	}

	getMissingSecretDiagnostic(): {
		slot: "custom" | "anthropic";
		missingId: string;
		availableIds: string[];
	} | null {
		const storage = this.app.secretStorage;
		if (!storage) return null;
		const availableIds = this.listVaultSecretIds();
		let isOfficialAnthropic = false;
		if (this.settings.apiFormat === "anthropic") {
			try {
				const conn = resolveFloatingEndpointConnection(this.settings, { anthropic: "x", custom: "x" });
				isOfficialAnthropic = conn.official;
			} catch {
				isOfficialAnthropic = !this.settings.endpoint.trim();
			}
		}
		const slot: "custom" | "anthropic" = isOfficialAnthropic ? "anthropic" : "custom";
		const configuredId = (
			slot === "anthropic" ? this.settings.apiKeySecret : this.settings.customApiKeySecret
		).trim();
		if (!configuredId) return null;
		if (storage.getSecret(configuredId)) return null;
		if (availableIds.includes(configuredId)) return null;
		return { slot, missingId: configuredId, availableIds };
	}

	async refreshAvailableModels(opts?: {
		force?: boolean;
		silent?: boolean;
	}): Promise<ModelCatalogState> {
		if (this.isUnloaded) return this.modelCatalog;
		if (opts?.silent && !opts?.force && !this.settings.enabled) {
			return this.modelCatalog;
		}

		let conn;
		try {
			conn = resolveFloatingEndpointConnection(this.settings, this.getApiKeys());
		} catch (err) {
			this.modelScanAbort?.abort();
			this.modelScanAbort = null;
			this.modelScanSeq++;
			const msg = err instanceof Error ? err.message : String(err);
			const diag = this.getMissingSecretDiagnostic();
			const diagHint = diag
				? ` (Secret ID "${diag.missingId}" not found in Obsidian Keychain${diag.availableIds.length ? `; available: ${diag.availableIds.join(", ")}` : ""})`
				: "";
			const fullMsg = `${msg}${diagHint}`;
			this.modelCatalog = {
				...EMPTY_MODEL_CATALOG,
				notice: err instanceof FloatingConfigError ? fullMsg : "",
				error: err instanceof FloatingConfigError ? "" : fullMsg,
				updatedAt: Date.now(),
			};
			if (!opts?.silent) {
				new Notice(`Model refresh blocked: ${fullMsg}`);
			}
			this.notifyModelCatalogListeners();
			this.desktopFloating?.refreshAllCardsUi();
			return this.modelCatalog;
		}

		const keyDigest = conn.apiKey
			? `sha256:${createHash("sha256").update(conn.apiKey).digest("hex")}`
			: "nokey";
		const connectionKey = JSON.stringify([conn.format, conn.endpoint, keyDigest]);

		if (
			!opts?.force &&
			connectionKey === this.modelCatalog.connectionKey &&
			(this.modelCatalog.pending || (!this.modelCatalog.error && this.modelCatalog.models.length > 0))
		) {
			return this.modelCatalog;
		}

		this.modelScanAbort?.abort();
		const seq = ++this.modelScanSeq;
		const abort = new AbortController();
		this.modelScanAbort = abort;

		this.modelCatalog = {
			connectionKey,
			models: connectionKey === this.modelCatalog.connectionKey ? this.modelCatalog.models : [],
			pending: true,
			error: "",
			notice: "",
			updatedAt: Date.now(),
		};
		this.notifyModelCatalogListeners();
		this.desktopFloating?.refreshAllCardsUi();

		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			abort.abort();
		}, MODEL_SCAN_TIMEOUT_MS);

		try {
			const models = await listAvailableModels(conn, corsSafeFetch, abort.signal);
			if (seq !== this.modelScanSeq || this.isUnloaded) return this.modelCatalog;
			this.modelScanAbort = null;
			this.modelCatalog = {
				connectionKey,
				models,
				pending: false,
				error: "",
				notice: "",
				updatedAt: Date.now(),
			};
			if (!opts?.silent) {
				new Notice(`已刷新模型列表：共 ${models.length} 个可用模型。`);
			}
		} catch (err) {
			if (seq !== this.modelScanSeq || this.isUnloaded) return this.modelCatalog;
			this.modelScanAbort = null;
			if (err instanceof FloatingTranslationCancelled && !timedOut) {
				return this.modelCatalog;
			}
			let msg = timedOut
				? `${conn.endpoint} 在 ${MODEL_SCAN_TIMEOUT_MS / 1000}s 内未响应`
				: err instanceof Error
					? err.message
					: String(err);
			const diag = this.getMissingSecretDiagnostic();
			if (diag) {
				msg += ` — Secret ID "${diag.missingId}" 不在 Obsidian Keychain 中${diag.availableIds.length ? ` (可用: ${diag.availableIds.join(", ")})` : ""}`;
			}
			this.modelCatalog = {
				connectionKey,
				models: [],
				pending: false,
				error: msg,
				notice: "",
				updatedAt: Date.now(),
			};
			if (!opts?.silent) {
				new Notice(`模型列表刷新失败：${msg}`);
			}
		} finally {
			clearTimeout(timer);
		}

		this.notifyModelCatalogListeners();
		this.desktopFloating?.refreshAllCardsUi();
		return this.modelCatalog;
	}

	async setSelectedModel(
		modelId: string,
		opts?: { retranslateSessionId?: string },
	): Promise<void> {
		const trimmed = modelId.trim();
		if (!trimmed) return;
		const changed = this.settings.model !== trimmed;
		this.settings.model = trimmed;
		if (changed) {
			await this.saveSettings();
		} else {
			this.desktopFloating?.refreshAllCardsUi();
			this.notifyModelCatalogListeners();
		}
		if (this.settings.enabled && opts?.retranslateSessionId) {
			const session = this.store.getSession(opts.retranslateSessionId);
			if (
				session &&
				(session.sourceText.trim() || session.visionImage) &&
				session.status !== "gated"
			) {
				this.store.startTranslation(session.sessionId, this.settings, this.getApiKeys());
			}
		}
	}

	focusViaHelper(hwnd: number, topmost: boolean): void {
		if (hwnd > 0) {
			this.helper.focusHwnd(hwnd, topmost);
		}
	}

	setTopmostViaHelper(hwnd: number, topmost: boolean): void {
		if (hwnd > 0) {
			this.helper.setTopmost(hwnd, topmost);
		}
	}

	syncFloatingCardHwnds(hwnds: readonly number[]): void {
		this.helper.syncFloatingCardHwnds(hwnds);
	}

	async setFloatingThemeMode(mode: FloatingThemeMode): Promise<void> {
		if (this.settings.floatingThemeMode === mode) {
			this.desktopFloating?.refreshThemeOnAllCards();
			return;
		}
		this.settings.floatingThemeMode = mode;
		await this.saveSettings();
	}

	async setTranslationTextScalePct(nextPct: number): Promise<number> {
		const clamped = clampTranslatedTextScalePct(nextPct);
		if (this.settings.translationTextScalePct === clamped) {
			this.desktopFloating?.refreshAllCardsUi();
			this.notifyModelCatalogListeners();
			return clamped;
		}
		this.settings.translationTextScalePct = clamped;
		this.desktopFloating?.refreshAllCardsUi();
		this.notifyModelCatalogListeners();
		await this.persistSettingsData().catch((err) => {
			console.warn("[SelectionAssistant] Failed to persist translationTextScalePct:", err);
		});
		return clamped;
	}

	async savePreferredFloatingCardSize(outerWidth: number, outerHeight: number): Promise<void> {
		const clamped = clampCardBaseDimensions(outerWidth, outerHeight);
		if (
			this.settings.floatingCardCustomSize &&
			this.settings.floatingCardWidth === clamped.width &&
			this.settings.floatingCardHeight === clamped.height
		) {
			return;
		}
		this.settings.floatingCardWidth = clamped.width;
		this.settings.floatingCardHeight = clamped.height;
		this.settings.floatingCardCustomSize = true;
		this.notifyModelCatalogListeners();
		await this.persistSettingsData().catch((err) => {
			console.warn("[SelectionAssistant] Failed to persist floatingCardWidth/Height:", err);
		});
	}

	async resetFloatingCardSize(): Promise<void> {
		this.settings.floatingCardWidth = CARD_BASE_WIDTH;
		this.settings.floatingCardHeight = CARD_BASE_HEIGHT;
		this.settings.floatingCardCustomSize = false;
		this.desktopFloating?.resetAllCardsBaseSize(CARD_BASE_WIDTH, CARD_BASE_HEIGHT);
		this.notifyModelCatalogListeners();
		await this.persistSettingsData();
	}

	async savePreferredFloatingCardPosition(x: number, y: number): Promise<void> {
		if (!isValidSavedCardCoordinate(x) || !isValidSavedCardCoordinate(y)) return;
		const nextX = Math.round(x);
		const nextY = Math.round(y);
		if (
			this.settings.floatingCardHasSavedPosition &&
			this.settings.floatingCardX === nextX &&
			this.settings.floatingCardY === nextY
		) {
			return;
		}
		this.settings.floatingCardX = nextX;
		this.settings.floatingCardY = nextY;
		this.settings.floatingCardHasSavedPosition = true;
		this.notifyModelCatalogListeners();
		await this.persistSettingsData().catch((err) => {
			console.warn("[SelectionAssistant] Failed to persist floatingCardX/Y:", err);
		});
	}

	async resetFloatingCardPosition(): Promise<void> {
		this.desktopFloating?.cancelPendingPositionSaves();
		this.settings.floatingCardHasSavedPosition = false;
		this.settings.floatingCardX = 0;
		this.settings.floatingCardY = 0;
		this.notifyModelCatalogListeners();
		await this.persistSettingsData().catch((err) => {
			console.warn("[SelectionAssistant] Failed to reset floatingCardX/Y:", err);
		});
	}

	onFloatingCardClosed(): void {
		const liveHwnds = new Set(this.desktopFloating?.getActiveCardHwnds() ?? []);
		for (const h of Array.from(this.lastCardSelectionByHwnd.keys())) {
			if (!liveHwnds.has(h)) {
				this.lastCardSelectionByHwnd.delete(h);
			}
		}
		const liveSessions = new Set(
			(this.store?.getSessionsBySurface("floating") ?? []).map((s) => s.sessionId),
		);
		for (const sid of Array.from(this.lastCardSelectionBySessionId.keys())) {
			if (!liveSessions.has(sid) || !this.desktopFloating?.hasCard(sid)) {
				this.lastCardSelectionBySessionId.delete(sid);
			}
		}
		this.updateStatusBar();
	}

	async onCardHotkeyToggle(sessionId: string): Promise<void> {
		if (Date.now() - this.lastHelperFloatingHotkeyAt < 250) return;
		this.desktopFloating.closeCard(sessionId);
	}

	async readClipboardText(): Promise<{
		text: string;
		hasRichFormat: boolean;
		clipboardExcludedByOs: boolean;
	}> {
		let hasRichFormat = false;
		let clipboardExcludedByOs = false;
		let text = "";
		try {
			const req = (window as unknown as { require?: (id: string) => unknown }).require;
			const electron =
				typeof req === "function"
					? (req("electron") as {
							clipboard?: {
								readText: () => string;
								availableFormats?: () => string[];
								has?: (format: string) => boolean;
							};
						} | null)
					: null;
			if (electron?.clipboard) {
				text = electron.clipboard.readText() ?? "";
				const formats = electron.clipboard.availableFormats?.() ?? [];
				hasRichFormat = formats.some((f) => f === "text/html" || f === "text/rtf");
				clipboardExcludedByOs = Boolean(
					electron.clipboard.has?.("ExcludeClipboardContentFromMonitorProcessing") ||
						electron.clipboard.has?.("ClipboardViewerIgnore"),
				);
				if (text) return { text, hasRichFormat, clipboardExcludedByOs };
			}
		} catch {
			// Fall back to browser Clipboard API.
		}
		try {
			text = await navigator.clipboard.readText();
		} catch {
			text = "";
		}
		return { text, hasRichFormat, clipboardExcludedByOs };
	}

	async writeClipboardText(text: string): Promise<void> {
		try {
			const req = (window as unknown as { require?: (id: string) => unknown }).require;
			const electron =
				typeof req === "function"
					? (req("electron") as {
							clipboard?: {
								writeText?: (val: string) => void;
							};
						} | null)
					: null;
			if (typeof electron?.clipboard?.writeText === "function") {
				electron.clipboard.writeText(text);
				return;
			}
		} catch {
			// Fall back to browser Clipboard API.
		}
		await navigator.clipboard.writeText(text);
	}

	async openExternalUrl(rawUrl: string): Promise<boolean> {
		const safeUrl = normalizeExternalBrowserUrl(rawUrl);
		if (!safeUrl) {
			new Notice("仅支持在浏览器中打开 http:// 或 https:// 链接。");
			return false;
		}
		try {
			const req = (window as unknown as { require?: (id: string) => unknown }).require;
			const electron =
				typeof req === "function"
					? (req("electron") as {
							shell?: {
								openExternal?: (url: string) => Promise<void>;
							};
						} | null)
					: null;
			if (typeof electron?.shell?.openExternal === "function") {
				await electron.shell.openExternal(safeUrl);
				return true;
			}
		} catch (err) {
			new Notice(`打开浏览器失败：${err instanceof Error ? err.message : String(err)}`);
			return false;
		}
		window.open(safeUrl, "_blank", "noopener,noreferrer");
		return true;
	}

	private async ensureRightSidebarLeaf(selectSessionId?: string): Promise<WorkspaceLeaf | null> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_FLOATING_COMPANION)[0] ?? null;
		if (existing) return existing;
		if (this.activatingSidebarPromise) return this.activatingSidebarPromise;
		this.activatingSidebarPromise = (async () => {
			try {
				const again = workspace.getLeavesOfType(VIEW_TYPE_FLOATING_COMPANION)[0] ?? null;
				if (again) return again;
				const leaf = workspace.getRightLeaf(false) ?? workspace.getRightLeaf(true);
				if (!leaf) return null;
				await leaf.setViewState({
					type: VIEW_TYPE_FLOATING_COMPANION,
					active: true,
					state: selectSessionId ? { sessionId: selectSessionId } : {},
				});
				return leaf;
			} finally {
				this.activatingSidebarPromise = null;
			}
		})();
		return this.activatingSidebarPromise;
	}

	async activateRightSidebarView(opts?: {
		selectSessionId?: string;
		focusInput?: boolean;
	}): Promise<FloatingCompanionView | null> {
		if (this.isUnloaded) return null;
		const leaf = await this.ensureRightSidebarLeaf(opts?.selectSessionId);
		if (!leaf || this.isUnloaded) return null;
		await this.app.workspace.revealLeaf(leaf);

		const view = leaf.view instanceof FloatingCompanionView ? leaf.view : null;
		if (view) {
			if (opts?.selectSessionId) view.selectSession(opts.selectSessionId);
			if (opts?.focusInput) view.focusInput();
		}
		this.updateStatusBar();
		return view;
	}

	async toggleRightSidebarView(): Promise<void> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_FLOATING_COMPANION)[0];
		if (existing && existing.view.containerEl.isShown()) {
			const root = existing.getRoot();
			if (root === workspace.rightSplit && !workspace.rightSplit.collapsed) {
				workspace.rightSplit.collapse();
				return;
			}
		}
		await this.activateRightSidebarView({ focusInput: true });
	}

	async createNewSidebarTab(options?: {
		isIncognito?: boolean;
		prefillText?: string;
		translateClipboard?: boolean;
	}): Promise<FloatingSession> {
		let rawText = options?.prefillText ?? "";
		let hasRichFormat = false;
		let clipboardExcludedByOs = false;

		if (
			!rawText &&
			this.settings.enabled &&
			options?.translateClipboard &&
			!options?.isIncognito
		) {
			const clip = await this.readClipboardText();
			rawText = clip.text;
			hasRichFormat = clip.hasRichFormat;
			clipboardExcludedByOs = clip.clipboardExcludedByOs;
		}

		const hasText = rawText.trim().length > 0 || clipboardExcludedByOs;
		const built = hasText
			? this.store.buildSnapshot(rawText, this.settings, clipboardExcludedByOs, hasRichFormat)
			: null;

		const session = this.store.createSession({
			snapshot: built?.snapshot ?? null,
			guard: built?.guard ?? null,
			settings: this.settings,
			incognito: options?.isIncognito ?? false,
			surface: "sidebar",
		});

		await this.activateRightSidebarView({
			selectSessionId: session.sessionId,
			focusInput: !rawText.trim(),
		});

		if (this.settings.enabled && rawText.trim() && !built?.guard.blocked) {
			this.store.startTranslation(session.sessionId, this.settings, this.getApiKeys());
		}

		this.updateStatusBar();
		return session;
	}

	async dockFloatingSessionToSidebar(sessionId: string): Promise<void> {
		const session = this.store.getSession(sessionId);
		if (!session) return;
		this.desktopFloating.detachCardWindowOnly(sessionId);
		this.store.setSurface(sessionId, "sidebar");
		await this.activateRightSidebarView({ selectSessionId: sessionId });
		this.updateStatusBar();
	}

	async floatSidebarSessionToDesktop(sessionId: string): Promise<void> {
		const session = this.store.getSession(sessionId);
		if (!session) return;
		if (!this.desktopFloating.isSupported()) {
			new Notice("当前环境不支持独立桌面悬浮窗。");
			return;
		}
		this.store.setSurface(sessionId, "floating");
		let ok = false;
		try {
			ok = await this.desktopFloating.openOrFocusCard(session);
		} catch (err) {
			console.warn("[SelectionAssistant] Failed to open desktop floating card:", err);
			ok = false;
		}
		if (!ok) {
			this.store.setSurface(sessionId, "sidebar");
			await this.activateRightSidebarView({ selectSessionId: sessionId });
		}
		this.updateStatusBar();
	}

	async spawnParallelFloatingCard(options?: {
		isIncognito?: boolean;
		prefillText?: string;
	}): Promise<void> {
		await this.handleFloatingTrigger({
			forceNewWindow: true,
			isIncognito: options?.isIncognito ?? false,
			prefillText: options?.prefillText,
		});
	}

	async saveSessionToVault(sessionId: string): Promise<void> {
		const session = this.store.getSession(sessionId);
		if (session?.isIncognito) {
			new Notice("无痕会话禁止保存到 Vault（请使用复制）。");
			return;
		}
		if (!session || !session.translatedText.trim()) {
			new Notice("暂无可保存的译文。");
			return;
		}

		const folder = normalizePath(this.settings.saveFolder.trim() || "inbox");
		if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
			await this.app.vault.createFolder(folder);
		}

		const stamp = formatLocalTimestamp(new Date());
		let candidate = normalizePath(`${folder}/${stamp}-translation.md`);
		let suffix = 2;
		while (this.app.vault.getAbstractFileByPath(candidate)) {
			candidate = normalizePath(`${folder}/${stamp}-translation-${suffix}.md`);
			suffix += 1;
		}

		const frontmatter = [
			"---",
			`created: ${new Date().toISOString()}`,
			`source_kind: ${session.sourceKind}`,
			`detected_lang: ${session.detectedLang || "unknown"}`,
			`target_lang: ${session.targetLang}`,
			`model: ${session.modelUsed || this.settings.model}`,
			"---",
		].join("\n");

		const sections = [
			frontmatter,
			"",
			"## Source",
			"",
			session.sourceText.trim(),
			"",
			"## Translation",
			"",
			session.translatedText.trim(),
		];
		if (session.reasoningText.trim()) {
			sections.push("", "## Reasoning", "", session.reasoningText.trim());
		}

		const file = await this.app.vault.create(candidate, `${sections.join("\n")}\n`);
		new Notice(`已保存译文至 ${file.path}`);
	}

	async promoteSelectionToFloatingCard(info: {
		token?: string;
		sourceText: string;
		translatedText: string;
		targetLang: string;
		mode?: CardActionMode;
		isComplete?: boolean;
		isTruncated?: boolean;
	}): Promise<void> {
		if (!this.settings.enabled) {
			new Notice("划词助手当前已暂停，请先开启后再使用。");
			return;
		}
		const matchingActive =
			info.token && this.activeSession?.token === info.token ? this.activeSession : null;
		const effectiveMode: CardActionMode = info.mode ?? matchingActive?.mode ?? "translate";
		const visionImage =
			matchingActive?.sessionKind === "screenshot" &&
			matchingActive.screenshotEngine === "vision_llm"
				? matchingActive.image
				: undefined;
		const visionExplicitTarget = Boolean(matchingActive?.explicitTargetSelected);
		const fallbackSource = info.sourceText || matchingActive?.sourceText || "";
		const fallbackTarget =
			info.targetLang === "auto"
				? (matchingActive?.lastTarget.code ?? "")
				: info.targetLang;

		if (matchingActive) {
			this.clearActiveSession(true);
		}

		const rawSource = fallbackSource.trim();
		const rawTranslated = info.translatedText.trim();
		if (!rawSource && !rawTranslated && !visionImage) {
			new Notice("当前没有可转入悬浮窗的内容。");
			return;
		}
		const alreadyDone = Boolean(info.isComplete && rawTranslated);
		const built = rawSource
			? this.store.buildSnapshot(rawSource, this.settings, false, false)
			: null;
		const effectiveTarget =
			fallbackTarget.trim() ||
			built?.snapshot.targetLang ||
			this.settings.primaryTargetLanguage;
		if (built) {
			built.snapshot.targetLang = effectiveTarget;
		}

		const session = this.store.createSession({
			snapshot: built?.snapshot ?? null,
			guard: alreadyDone ? { blocked: false, reason: "", maskedPreview: "" } : (built?.guard ?? null),
			settings: this.settings,
			incognito: false,
			surface: "floating",
			actionMode: effectiveMode,
			visionImage,
			visionExplicitTarget,
		});
		const initialStatus = alreadyDone
			? "done"
			: built?.guard.blocked
				? "gated"
				: "idle";
		if (rawTranslated || effectiveTarget) {
			this.store.patchSession(session.sessionId, {
				...(alreadyDone && rawTranslated ? { translatedText: info.translatedText } : {}),
				...(alreadyDone && info.isTruncated ? { isTruncated: true } : {}),
				targetLang: effectiveTarget,
				status: initialStatus,
			});
		}

		if (this.isUnloaded) return;

		if (!this.desktopFloating.isSupported()) {
			this.store.setSurface(session.sessionId, "sidebar");
			await this.activateRightSidebarView({ selectSessionId: session.sessionId });
		} else {
			let opened = false;
			try {
				opened = await this.desktopFloating.openOrFocusCard(session);
			} catch {
				opened = false;
			}
			if (this.isUnloaded) return;
			if (!opened) {
				this.store.setSurface(session.sessionId, "sidebar");
				await this.activateRightSidebarView({ selectSessionId: session.sessionId });
			}
		}

		if (this.isUnloaded || !this.settings.enabled) return;
		if (!alreadyDone && (rawSource || visionImage) && !built?.guard.blocked) {
			this.store.startTranslation(session.sessionId, this.settings, this.getApiKeys());
		}
		this.updateStatusBar();
	}

	async handleFloatingTrigger(opts?: FloatingTriggerOptions): Promise<void> {
		if (this.isUnloaded) return;
		if (!this.settings.enabled) {
			new Notice("划词助手当前已暂停，请先开启后再使用。");
			return;
		}
		if (!this.store.acquireTriggerLock()) return;
		try {
			const forceNew = Boolean(opts?.forceNewWindow);
			const incognito = Boolean(opts?.isIncognito);

			const focusedSessionId = this.desktopFloating.getFocusedSessionId(opts?.fgHwnd);
			if (!forceNew && !incognito && focusedSessionId) {
				this.desktopFloating.closeCard(focusedSessionId);
				return;
			}

			let rawText = opts?.prefillText ?? "";
			let hasRichFormat = opts?.hasRichFormat ?? false;
			let clipboardExcludedByOs = opts?.clipboardExcludedByOs ?? false;

			if (!rawText && !incognito && this.settings.autoTranslateClipboardOnOpen) {
				const clip = await this.readClipboardText();
				if (this.isUnloaded || !this.settings.enabled) return;
				rawText = clip.text;
				hasRichFormat = hasRichFormat || clip.hasRichFormat;
				clipboardExcludedByOs = clipboardExcludedByOs || clip.clipboardExcludedByOs;
			}

			const { snapshot, guard } = this.store.buildSnapshot(
				rawText,
				this.settings,
				clipboardExcludedByOs,
				hasRichFormat,
			);

			const route = this.store.routeIncomingTrigger({
				snapshot,
				guard,
				settings: this.settings,
				forceNew,
				incognito,
				focusedSessionId,
			});

			if (route.action === "toggle-close" && route.session) {
				this.desktopFloating.closeCard(route.session.sessionId);
				return;
			}

			if (route.action === "cap-blocked") {
				if (route.session) {
					this.desktopFloating.focusCard(route.session.sessionId);
				}
				new Notice(
					`已达最大并发悬浮窗上限 (${this.settings.maxConcurrentWindows}) — 可取消钉住/关闭旧窗，或按 Alt+Shift+N 强开新窗。`,
				);
				return;
			}

			if (route.action === "focus" && route.session) {
				await this.desktopFloating.openOrFocusCard(route.session);
				return;
			}

			if (!this.desktopFloating.isSupported()) {
				await this.createNewSidebarTab({
					isIncognito: incognito,
					prefillText: rawText || undefined,
					translateClipboard: false,
				});
				return;
			}

			let session: FloatingSession;
			if (route.action === "reuse" && route.session) {
				session =
					this.store.updateSessionInPlace(route.session.sessionId, snapshot, guard) ??
					route.session;
				const ok = await this.desktopFloating.openOrFocusCard(session);
				if (!ok || this.isUnloaded) return;
			} else {
				session = this.store.createSession({
					snapshot,
					guard,
					settings: this.settings,
					incognito,
					surface: "floating",
				});
				let opened = false;
				try {
					opened = await this.desktopFloating.openOrFocusCard(session);
				} catch (err) {
					this.store.removeSession(session.sessionId);
					throw err;
				}
				if (!opened || this.isUnloaded) {
					this.store.removeSession(session.sessionId);
					return;
				}
			}

			const shouldTranslate =
				this.settings.enabled &&
				Boolean(rawText.trim()) &&
				!guard.blocked &&
				(Boolean(opts?.prefillText) || this.settings.autoTranslateClipboardOnOpen);
			if (shouldTranslate) {
				this.store.startTranslation(session.sessionId, this.settings, this.getApiKeys());
			}
		} finally {
			this.store.releaseTriggerLock();
			this.updateStatusBar();
		}
	}

	private syncPrimaryCommandBinding(): void {
		const bindHotkey =
			this.settings.enabled &&
			this.settings.globalHotkeyEnabled &&
			this.settings.enableGlobalHotkeyInThisVault;
		const hotkeys = bindHotkey
			? this.buildCommandHotkeys(this.settings.globalHotkey || "Alt+A")
			: undefined;
		const signature = `${bindHotkey}:${this.settings.globalHotkey || "Alt+A"}`;
		if (this.primaryCommandRegistered && this.primaryCommandSignature === signature) {
			return;
		}
		if (this.primaryCommandRegistered) {
			this.removeCommand("translate-clipboard-floating");
		}
		this.addCommand({
			id: "translate-clipboard-floating",
			name: "Toggle floating clipboard translation card (开关剪贴板悬浮翻译卡)",
			...(hotkeys ? { hotkeys } : {}),
			callback: () => {
				if (!this.settings.enabled) {
					new Notice("划词助手当前已暂停，请先开启后再使用。");
					return;
				}
				if (Date.now() - this.lastHelperFloatingHotkeyAt < 250) return;
				void this.handleFloatingTrigger({ forceNewWindow: false });
			},
		});
		this.primaryCommandRegistered = true;
		this.primaryCommandSignature = signature;
	}

	private registerFloatingCommands(): void {
		this.syncPrimaryCommandBinding();

		this.addCommand({
			id: "toggle-sidebar-companion-view",
			name: "Toggle Floating Companion sidebar (开关右侧栏翻译面板)",
			callback: () => {
				void this.toggleRightSidebarView();
			},
		});

		this.addCommand({
			id: "new-sidebar-translation-tab",
			name: "New translation tab in Right Sidebar (在右侧栏新建翻译标签)",
			callback: () => {
				void this.createNewSidebarTab({
					isIncognito: false,
					translateClipboard: this.settings.autoTranslateClipboardOnOpen,
				});
			},
		});

		this.addCommand({
			id: "open-parallel-floating-window",
			name: "Open parallel desktop floating card (新建并行多开悬浮窗)",
			hotkeys: this.buildCommandHotkeys("Alt+Shift+N"),
			callback: () => {
				void this.spawnParallelFloatingCard({ isIncognito: false });
			},
		});

		this.addCommand({
			id: "open-incognito-floating-window",
			name: "Open incognito desktop floating card (新建无痕悬浮窗)",
			hotkeys: this.buildCommandHotkeys("Alt+Shift+I"),
			callback: () => {
				void this.spawnParallelFloatingCard({ isIncognito: true });
			},
		});

		this.addCommand({
			id: "close-unpinned-floating-windows",
			name: "Close all unpinned desktop floating cards (关闭所有未钉住悬浮窗)",
			callback: () => {
				this.desktopFloating.closeAllUnpinnedCards();
			},
		});

		this.addCommand({
			id: "pin-selection-to-floating-card",
			name: "Pin current selection to floating card (将当前选区转入独立悬浮窗)",
			callback: () => {
				if (!this.settings.enabled) {
					new Notice("划词助手当前已暂停，请先开启后再使用。");
					return;
				}
				const snap = readObsidianSelection(this.app);
				if (!snap.ok) {
					new Notice(snap.isPassword ? "安全策略：密码输入框禁止取词。" : "请先选中一段文本。");
					return;
				}
				void this.promoteSelectionToFloatingCard({
					sourceText: snap.text,
					translatedText: "",
					targetLang: this.settings.primaryTargetLanguage,
					isComplete: false,
				});
			},
		});
	}

	private buildCommandHotkeys(
		raw: string,
	): Array<{ modifiers: Modifier[]; key: string }> | undefined {
		const spec = parseFloatingHotkeySpec(raw);
		if (!spec.valid) return undefined;
		const converted = toObsidianHotkey(spec) as
			| { modifiers: Modifier[]; key: string }
			| null
			| undefined;
		return converted ? [converted] : undefined;
	}

	private registerMarkdownHeaderActions(): void {
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				if (leaf?.view instanceof MarkdownView) {
					this.attachMarkdownAction(leaf.view);
				}
			}),
		);
		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				this.attachMarkdownActionToOpenLeaves();
			}),
		);
	}

	private attachMarkdownActionToOpenLeaves(): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof MarkdownView) {
				this.attachMarkdownAction(leaf.view);
			}
		});
	}

	private attachMarkdownAction(view: MarkdownView): void {
		if (this.isUnloaded || this.markdownActionViews.has(view)) return;
		this.markdownActionViews.add(view);
		const actionEl = view.addAction("languages", "在右侧栏翻译（Floating Companion）", () => {
			if (this.isUnloaded) return;
			if (!this.settings.enabled) {
				new Notice("划词助手当前已暂停，请先开启后再使用。");
				return;
			}
			const selection = view.editor?.getSelection()?.trim();
			void this.createNewSidebarTab({
				prefillText: selection || undefined,
				translateClipboard: !selection && this.settings.autoTranslateClipboardOnOpen,
			});
		});
		this.addedMarkdownActionEls.add(actionEl);
	}

	private handleActiveStreamCountChange(count: number): void {
		const mainWebContents = getMainElectronWindow()?.webContents;
		if (count > 0 && !this.throttlingDisabledByStream) {
			mainWebContents?.setBackgroundThrottling?.(false);
			this.throttlingDisabledByStream = true;
		} else if (count === 0 && this.throttlingDisabledByStream) {
			mainWebContents?.setBackgroundThrottling?.(true);
			this.throttlingDisabledByStream = false;
		}
		this.updateStatusBar();
	}

	private syncFallbackGlobalShortcut(): void {
		this.unregisterFallbackShortcut();

		const helperState = this.helper?.getStatus().state ?? "stopped";
		const helperUnavailable =
			process.platform !== "win32" || helperState === "error" || helperState === "stopped";

		const enabled =
			!this.isUnloaded &&
			this.settings.enabled &&
			helperUnavailable &&
			this.settings.fallbackElectronGlobalShortcut &&
			this.settings.globalHotkeyEnabled &&
			this.settings.enableGlobalHotkeyInThisVault;
		if (!enabled) return;

		const gs = getElectronGlobalShortcut();
		const accelerator = toElectronAccelerator(this.settings.globalHotkey);
		if (!gs || !accelerator) return;

		try {
			gs.unregister(accelerator);
			const ok = gs.register(accelerator, () => {
				void this.handleFloatingTrigger({ forceNewWindow: false });
			});
			if (ok) this.registeredFallbackAccelerator = accelerator;
		} catch (err) {
			console.warn("[SelectionAssistant] Fallback globalShortcut registration failed:", err);
		}
	}

	private unregisterFallbackShortcut(): void {
		if (!this.registeredFallbackAccelerator) return;
		const gs = getElectronGlobalShortcut();
		try {
			gs?.unregister(this.registeredFallbackAccelerator);
		} catch {
			// ignore
		}
		this.registeredFallbackAccelerator = null;
	}

	private formatMenuPreview(session: FloatingSession): string {
		const isProtected = session.status === "gated" || Boolean(session.secretGuard?.blocked);
		const rawSource = (
			(session.hasDraftOverride ? session.inputDraft : session.sourceText) ||
			session.sourceText ||
			""
		)
			.replace(/\s+/g, " ")
			.trim();
		return isProtected
			? (session.secretGuard?.maskedPreview || maskSecretPreview(rawSource || "Protected")).slice(0, 28)
			: (rawSource || "Empty").slice(0, 28);
	}

	showWindowManagerMenu(evt: MouseEvent): void {
		const menu = new Menu();
		const floatingSessions = this.store.getSessionsBySurface("floating");
		const sidebarSessions = this.store.getSessionsBySurface("sidebar");

		for (const session of floatingSessions) {
			const preview = this.formatMenuPreview(session);
			const flags = [
				"Floating",
				session.isPinned ? "Pinned" : "",
				session.isIncognito ? "Incognito" : "",
				session.status === "streaming" ? "Streaming" : "",
			]
				.filter(Boolean)
				.join(" · ");
			menu.addItem((item) =>
				item
					.setTitle(`#${session.windowNumber} [${flags}]: ${preview}`)
					.setIcon(session.isPinned ? "pin" : "layers")
					.onClick(() => {
						void this.desktopFloating.openOrFocusCard(session);
					}),
			);
		}

		for (const session of sidebarSessions) {
			const preview = this.formatMenuPreview(session);
			const flags = [
				"Sidebar",
				session.isIncognito ? "Incognito" : "",
				session.status === "streaming" ? "Streaming" : "",
			]
				.filter(Boolean)
				.join(" · ");
			menu.addItem((item) =>
				item
					.setTitle(`Tab #${session.windowNumber} [${flags}]: ${preview}`)
					.setIcon("panel-right")
					.onClick(() => {
						void this.activateRightSidebarView({ selectSessionId: session.sessionId });
					}),
			);
		}

		if (floatingSessions.length > 0 || sidebarSessions.length > 0) {
			menu.addSeparator();
		}

		menu.addItem((item) =>
			item
				.setTitle("打开右侧栏翻译面板")
				.setIcon("panel-right")
				.onClick(() => {
					void this.activateRightSidebarView({ focusInput: true });
				}),
		);
		menu.addItem((item) =>
			item
				.setTitle("新建右侧栏翻译标签")
				.setIcon("plus")
				.onClick(() => {
					void this.createNewSidebarTab({
						isIncognito: false,
						translateClipboard: this.settings.autoTranslateClipboardOnOpen,
					});
				}),
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(`开关桌面悬浮翻译卡 (${this.settings.globalHotkey || "Alt+A"})`)
				.setIcon("layers")
				.onClick(() => {
					void this.handleFloatingTrigger({ forceNewWindow: false });
				}),
		);
		menu.addItem((item) =>
			item
				.setTitle("新建并行多开悬浮窗 (Alt+Shift+N)")
				.setIcon("copy-plus")
				.onClick(() => {
					void this.spawnParallelFloatingCard({ isIncognito: false });
				}),
		);
		menu.addItem((item) =>
			item
				.setTitle("新建无痕悬浮窗 (Alt+Shift+I)")
				.setIcon("eye-off")
				.onClick(() => {
					void this.spawnParallelFloatingCard({ isIncognito: true });
				}),
		);
		if (floatingSessions.length > 0) {
			menu.addItem((item) =>
				item
					.setTitle("关闭所有未钉住悬浮窗")
					.setIcon("x-circle")
					.onClick(() => {
						this.desktopFloating.closeAllUnpinnedCards();
					}),
			);
		}
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(this.settings.enabled ? "暂停全局划词助手" : "开启全局划词助手")
				.setIcon("power")
				.onClick(() => {
					void this.toggleEnabled();
				}),
		);

		menu.showAtMouseEvent(evt);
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
		const floatingCount = this.store ? this.store.getSessionsBySurface("floating").length : 0;
		const streamingSuffix = this.store?.hasActiveStreams() ? " · 译…" : "";
		const floatPart = ` · 悬浮: ${floatingCount}${streamingSuffix}`;
		this.statusBarEl.toggleClass("is-active", active);
		if (!this.settings.enabled) {
			this.statusBarEl.setText(`划词: 关${floatPart}`);
			this.statusBarEl.setAttr("aria-label", "划词翻译已暂停（左键开启 · 右键窗口菜单）");
		} else if (st.state === "running") {
			this.statusBarEl.setText(`划词: 开${floatPart}`);
			this.statusBarEl.setAttr("aria-label", `划词助手运行中 (PID ${st.pid})（左键暂停 · 右键窗口菜单）`);
		} else if (st.state === "starting") {
			this.statusBarEl.setText(`划词: 启动中${floatPart}`);
			this.statusBarEl.setAttr(
				"aria-label",
				`正在启动 ${process.platform === "darwin" ? "macOS" : "Windows"} 原生划词助手…（右键窗口菜单）`,
			);
		} else {
			this.statusBarEl.setText(`划词: 异常${floatPart}`);
			this.statusBarEl.setAttr("aria-label", `${st.lastError || "划词助手未运行"}（右键窗口菜单）`);
		}
	}

	private attachCompanionSelectAllNotifier(win: Window): () => void {
		let probeTimer: ReturnType<typeof win.setTimeout> | null = null;
		const clearProbe = () => {
			if (probeTimer !== null) {
				win.clearTimeout(probeTimer);
				probeTimer = null;
			}
		};
		const onKeyDown = (ev: KeyboardEvent) => {
			const isCtrlA =
				ev.ctrlKey &&
				!ev.metaKey &&
				!ev.altKey &&
				!ev.shiftKey &&
				(ev.code === "KeyA" || (typeof ev.key === "string" && ev.key.toLowerCase() === "a"));
			if (isCtrlA && ev.repeat) return;
			if (isSelectAllKeyEvent(ev, false)) {
				if (!this.settings.enabled || !this.settings.selectAllToolbarEnabled) return;
				if (this.helper.getStatus().state !== "running") return;
				clearProbe();
				probeTimer = win.setTimeout(() => {
					probeTimer = null;
					if (!this.settings.enabled || !this.settings.selectAllToolbarEnabled) return;
					if (this.helper.getStatus().state !== "running") return;
					const probe = probeObsidianSelection(this.app);
					if (probe.hasSelection && !probe.isPassword && probe.isEditable) {
						this.helper.notifyObsidianGesture(
							"select_all",
							probe.anchor?.screenX ?? win.screenX,
							probe.anchor?.screenY ?? win.screenY,
						);
					}
				}, 65);
			} else if (!isPureModifierKey(ev.key)) {
				clearProbe();
			}
		};
		win.document.addEventListener("keydown", onKeyDown, true);
		return () => {
			clearProbe();
			win.document.removeEventListener("keydown", onKeyDown, true);
		};
	}

	private attachMacGestureNotifier(win: Window): () => void {
		let downX = 0;
		let downY = 0;
		let downAt = 0;
		let probeTimer: ReturnType<typeof setTimeout> | null = null;
		let pendingTrigger: "drag" | "dblclick" | "select_all" | null = null;
		const clearProbe = () => {
			if (probeTimer) {
				clearTimeout(probeTimer);
				probeTimer = null;
			}
			pendingTrigger = null;
		};
		const schedule = (
			trigger: "drag" | "dblclick" | "select_all",
			screenX: number,
			screenY: number,
			delayMs = 35,
		) => {
			clearProbe();
			pendingTrigger = trigger;
			probeTimer = setTimeout(() => {
				probeTimer = null;
				pendingTrigger = null;
				if (!this.settings.enabled) return;
				if (this.helper.getStatus().state !== "running") return;
				if (trigger === "drag" && !this.settings.dragEnabled) return;
				if (trigger === "dblclick" && !this.settings.dblClickEnabled) return;
				if (trigger === "select_all" && !this.settings.selectAllToolbarEnabled) return;
				const probe = probeObsidianSelection(this.app);
				if (trigger === "select_all") {
					if (probe.hasSelection && !probe.isPassword && probe.isEditable) {
						this.helper.notifyObsidianGesture(
							"select_all",
							probe.anchor?.screenX ?? win.screenX,
							probe.anchor?.screenY ?? win.screenY,
						);
					}
					return;
				}
				if (probe.hasSelection) {
					this.helper.notifyObsidianGesture(trigger, screenX, screenY);
				}
			}, delayMs);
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
		const onKeyDown = (ev: KeyboardEvent) => {
			const isCmdA =
				ev.metaKey &&
				!ev.ctrlKey &&
				!ev.altKey &&
				!ev.shiftKey &&
				(ev.code === "KeyA" || (typeof ev.key === "string" && ev.key.toLowerCase() === "a"));
			if (isCmdA && ev.repeat) return;
			if (isSelectAllKeyEvent(ev, true)) {
				if (this.settings.enabled && this.settings.selectAllToolbarEnabled) {
					schedule("select_all", win.screenX, win.screenY, 45);
				}
			} else if (!isPureModifierKey(ev.key) && pendingTrigger === "select_all") {
				clearProbe();
			}
		};
		win.document.addEventListener("mousedown", onMouseDown, true);
		win.document.addEventListener("mouseup", onMouseUp, true);
		win.document.addEventListener("dblclick", onDblClick, true);
		win.document.addEventListener("keydown", onKeyDown, true);
		return () => {
			clearProbe();
			win.document.removeEventListener("mousedown", onMouseDown, true);
			win.document.removeEventListener("mouseup", onMouseUp, true);
			win.document.removeEventListener("dblclick", onDblClick, true);
			win.document.removeEventListener("keydown", onKeyDown, true);
		};
	}

	private runSelectionCommand(mode: CardActionMode | "speak"): void {
		if (!this.settings.enabled) {
			new Notice("划词助手当前已暂停，请先开启后再使用。");
			return;
		}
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
		targetSnapshot?: ObsidianSelectionTargetSnapshot;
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
			editability: req.editable && req.targetSnapshot ? "editable" : "readonly",
			isObsidian: true,
			obsidianTarget: req.editable ? req.targetSnapshot : undefined,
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

			case "ready":
				this.helper.syncFloatingCardHwnds(this.desktopFloating?.getActiveCardHwnds() ?? []);
				this.desktopFloating?.syncAllCardsTopmostToHelper();
				break;

			case "floating_hotkey_fired":
				if (
					!this.settings.enabled ||
					!this.settings.enableGlobalHotkeyInThisVault ||
					!this.settings.globalHotkeyEnabled
				) {
					break;
				}
				this.lastHelperFloatingHotkeyAt = Date.now();
				void this.handleFloatingTrigger({
					clipboardExcludedByOs: ev.clipboardExcluded,
					hasRichFormat: ev.hasRichFormat,
					fgHwnd: ev.fgHwnd,
				});
				break;

			case "floating_card_zoom":
				this.desktopFloating?.zoomCardByHwnd(ev.hwnd, ev.delta);
				break;

			case "pin_to_floating_card":
				void this.promoteSelectionToFloatingCard({
					token: ev.token,
					sourceText: ev.sourceText,
					translatedText: ev.translatedText,
					targetLang: ev.targetLanguage,
					mode: ev.mode && isCardActionMode(ev.mode) ? ev.mode : undefined,
					isComplete: Boolean(ev.isComplete),
					isTruncated: Boolean(ev.isTruncated),
				});
				break;

			case "obsidian_probe": {
				const cardTarget = this.resolveTargetFloatingCard(ev);
				if (cardTarget.isCard) {
					if (ev.trigger === "select_all") {
						this.helper.send({
							type: "obsidian_probe_result",
							probeId: ev.probeId,
							hasSelection: false,
							isPassword: false,
							isEditable: false,
						});
						break;
					}
					const readPromise: Promise<{
						ok: boolean;
						text: string;
						anchor?: ObsidianSelectionAnchor;
					}> =
						cardTarget.cardHwnd > 0
							? this.desktopFloating.readCardSelectionByHwnd(cardTarget.cardHwnd)
							: cardTarget.sessionId
								? this.desktopFloating.readCardSelectionBySessionId(cardTarget.sessionId)
								: Promise.resolve({ ok: false, text: "" });
					void readPromise.then((sel) => {
						if (cardTarget.cardHwnd > 0) {
							if (sel.ok && sel.text) {
								this.lastCardSelectionByHwnd.set(cardTarget.cardHwnd, sel.text);
							} else {
								this.lastCardSelectionByHwnd.delete(cardTarget.cardHwnd);
							}
						}
						if (cardTarget.sessionId) {
							if (sel.ok && sel.text) {
								this.lastCardSelectionBySessionId.set(cardTarget.sessionId, sel.text);
							} else {
								this.lastCardSelectionBySessionId.delete(cardTarget.sessionId);
							}
						}
						this.helper.send({
							type: "obsidian_probe_result",
							probeId: ev.probeId,
							hasSelection: sel.ok,
							isPassword: false,
							isEditable: false,
							...(sel.anchor ? { anchor: sel.anchor } : {}),
						});
					});
					break;
				}
				const probe = probeObsidianSelection(this.app);
				if (ev.trigger === "select_all" && !probe.isEditable) {
					this.helper.send({
						type: "obsidian_probe_result",
						probeId: ev.probeId,
						hasSelection: false,
						isPassword: probe.isPassword,
						isEditable: false,
					});
					break;
				}
				this.helper.send({
					type: "obsidian_probe_result",
					probeId: ev.probeId,
					hasSelection: probe.hasSelection,
					isPassword: probe.isPassword,
					isEditable: probe.isEditable,
					...(probe.anchor ? { anchor: probe.anchor } : {}),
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
				if (this.desktopFloating?.getFocusedSessionId()) {
					this.helper.send({
						type: "obsidian_replace_done",
						token: ev.token,
						ok: false,
						reason: "window-changed",
					});
					this.recordDiagnostic({
						event: "rejected",
						reason: "window-changed",
						processName: "obsidian",
						strategy: "obsidian",
						editability: "readonly",
					});
					break;
				}
				if (
					!this.activeSession ||
					this.activeSession.token !== ev.token ||
					!this.activeSession.isObsidian ||
					this.activeSession.editability !== "editable" ||
					!this.activeSession.obsidianTarget
				) {
					this.helper.send({
						type: "obsidian_replace_done",
						token: ev.token,
						ok: false,
						reason: "rejected:not-editable",
					});
					this.recordDiagnostic({
						event: "rejected",
						reason: "rejected:not-editable",
						processName: "obsidian",
						strategy: "obsidian",
						editability: "readonly",
					});
					break;
				}
				const res = replaceObsidianSelection(
					this.app,
					ev.text,
					this.activeSession.obsidianTarget,
				);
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
				if (ev.state === "idle" || ev.state === "error") {
					if (!ev.target || ev.target === "selection") {
						this.floatingTtsActive = false;
						this.floatingTtsText = "";
					}
				}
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

	private resolveTargetFloatingCard(ev: {
		isFloatingCard?: boolean;
		hwnd?: string;
		hwndNum?: number;
	}): { isCard: boolean; cardHwnd: number; sessionId: string | null } {
		const cardHwnd = parseHwndNumber(ev.hwnd, ev.hwndNum);
		return resolveObsidianEventFloatingCardTarget({
			isFloatingCard: ev.isFloatingCard,
			cardHwnd,
			hasCardWithHwnd: (hwnd) => Boolean(this.desktopFloating?.hasCardWithHwnd(hwnd)),
			getFocusedCardSessionId: (hwnd) => this.desktopFloating?.getFocusedSessionId(hwnd) ?? null,
		});
	}

	private handleActionClicked(ev: Extract<HelperEvent, { type: "action_clicked" }>): void {
		if (ev.action === "screenshot_translate") {
			this.helper.send({ type: "start_screenshot_translate" });
			return;
		}
		const cardTarget = this.resolveTargetFloatingCard(ev);
		if (cardTarget.isCard) {
			void this.handleFloatingCardActionClicked(ev, cardTarget.cardHwnd, cardTarget.sessionId);
			return;
		}
		let text = ev.text;
		let editability: Editability = ev.editability;
		let obsidianTarget: ObsidianSelectionTargetSnapshot | undefined;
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
			obsidianTarget = snap.isEditable ? snap.target : undefined;
			editability = snap.isEditable && obsidianTarget ? "editable" : "readonly";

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
			obsidianTarget,
			lastTarget: target,
		};

		this.runTranslation(this.activeSession, target);
	}

	private async handleFloatingCardActionClicked(
		ev: Extract<HelperEvent, { type: "action_clicked" }>,
		cardHwnd: number,
		sessionId: string | null,
	): Promise<void> {
		const cardMode = isCardActionMode(ev.action) ? ev.action : null;
		const sel =
			cardHwnd > 0
				? await this.desktopFloating.readCardSelectionByHwnd(cardHwnd)
				: sessionId
					? await this.desktopFloating.readCardSelectionBySessionId(sessionId)
					: { ok: false, text: "" };
		const cachedText =
			(cardHwnd > 0 ? this.lastCardSelectionByHwnd.get(cardHwnd) : undefined) ||
			(sessionId ? this.lastCardSelectionBySessionId.get(sessionId) : undefined) ||
			"";
		const text = (
			(sel.ok && sel.text ? sel.text : "") ||
			cachedText ||
			ev.text ||
			""
		).trim();
		if (!text) {
			if (cardMode) {
				this.helper.send({
					type: "translation_error",
					token: ev.token,
					mode: cardMode,
					error: "未检测到悬浮窗内的有效选区，请重新划选。",
					errorAction: "none",
				});
			} else if (ev.action === "copy") {
				this.helper.send({ type: "dismiss" });
			}
			return;
		}
		if (ev.action === "speak") {
			this.speakText(text);
			return;
		}
		if (ev.action === "copy") {
			this.helper.send({ type: "copy_text", token: ev.token, text });
			return;
		}
		if (!cardMode) return;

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
			processName: ev.processName || "obsidian",
			editability: "readonly",
			isObsidian: false,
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

	openPluginSettings(tab: SettingsTabId = "floating"): void {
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
		if (!this.settings.enabled) {
			const msg = "划词助手当前已暂停，请先开启后再使用。";
			if (session.host === "inapp") {
				this.inAppOverlay.failCardStream(msg, "none");
			} else {
				this.helper.send({
					type: "translation_error",
					token: session.token,
					error: msg,
					errorAction: "none",
				});
			}
			return;
		}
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
		this.activeSession.obsidianTarget = undefined;
		this.activeSession.targetWindow = undefined;
		this.activeSession = null;
	}
}
