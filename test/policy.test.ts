import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConfigError } from "../src/connection.ts";
import {
	canOfferReplace,
	clampScale,
	classifyTranslationError,
	DEFAULT_BLACKLIST,
	DEFAULT_SETTINGS,
	DEFAULT_TERMINALS,
	DEFAULT_TOOLBAR_HOVER_MAP,
	DEFAULT_TOOLBAR_ORDER,
	DiagnosticBuffer,
	isProcessInList,
	MAX_FONT_SCALE,
	MAX_NDJSON_LINE_CHARS,
	MAX_TOOLBAR_SCALE,
	MAX_VISIBLE_TOOLBAR_BUTTONS,
	MIN_FONT_SCALE,
	MIN_TOOLBAR_SCALE,
	NdjsonLineParser,
	normalizeHexColor,
	normalizeProcessList,
	normalizeProcessName,
	normalizeScreenshotTranslateEngine,
	normalizeToolbarHoverMap,
	normalizeToolbarOrder,
	resolveToolbarLayout,
	TOOLBAR_LAYOUT_VERSION,
} from "../src/policy.ts";
import { ApiError, TranslationCancelled, type ApiErrorKind, type CardErrorAction } from "../src/types.ts";

describe("process name normalization and matching", () => {
	it("normalizeProcessName trims, lowercases, and strips trailing .exe", () => {
		assert.equal(normalizeProcessName("  WeChat.EXE  "), "wechat");
		assert.equal(normalizeProcessName("WindowsTerminal.exe"), "windowsterminal");
		assert.equal(normalizeProcessName("pwsh"), "pwsh");
		assert.equal(normalizeProcessName("   "), "");
	});

	it("normalizeProcessList deduplicates case-insensitively and removes empty entries", () => {
		assert.deepEqual(
			normalizeProcessList([" WeChat.exe ", "wechat", "", "   ", "Telegram.EXE", "TELEGRAM", "Obsidian"]),
			["wechat", "telegram", "obsidian"],
		);
	});

	it("isProcessInList matches normalized process names", () => {
		assert.equal(isProcessInList("1Password.exe", DEFAULT_BLACKLIST), true);
		assert.equal(isProcessInList("  BITWARDEN  ", DEFAULT_BLACKLIST), true);
		assert.equal(isProcessInList("notepad.exe", DEFAULT_BLACKLIST), false);
		assert.equal(isProcessInList("", DEFAULT_BLACKLIST), false);
		assert.equal(isProcessInList("WT.EXE", DEFAULT_TERMINALS), true);
	});
});

describe("canOfferReplace", () => {
	it("allows replace for editable fields and opaque unknown apps (WeChat/Telegram)", () => {
		assert.equal(canOfferReplace("editable", "obsidian.exe"), true);
		assert.equal(canOfferReplace("unknown", "WeChat.exe"), true);
		assert.equal(canOfferReplace("unknown", "Telegram.exe"), true);
	});

	it("disallows replace for readonly fields", () => {
		assert.equal(canOfferReplace("readonly", "obsidian.exe"), false);
		assert.equal(canOfferReplace("readonly", "WeChat.exe"), false);
	});

	it("ALWAYS disallows replace for terminal processes regardless of editability", () => {
		for (const term of ["windowsterminal", "WindowsTerminal.exe", "wt", "WT.exe", "pwsh", "pwsh.exe", "herdr", "HERDR.EXE", "wsl", "WSL.EXE", "openconsole", "OpenConsole.exe"]) {
			assert.equal(canOfferReplace("editable", term), false, `expected false for editable in ${term}`);
			assert.equal(canOfferReplace("unknown", term), false, `expected false for unknown in ${term}`);
			assert.equal(canOfferReplace("readonly", term), false, `expected false for readonly in ${term}`);
		}
	});

	it("supports custom terminal override list", () => {
		assert.equal(canOfferReplace("editable", "customterm.exe", ["customterm"]), false);
		assert.equal(canOfferReplace("editable", "pwsh.exe", ["customterm"]), true);
	});
});

describe("DiagnosticBuffer", () => {
	it("evicts oldest items as a ring buffer and returns newest first", () => {
		const buf = new DiagnosticBuffer(3);
		assert.equal(buf.latest(), undefined);

		for (let i = 1; i <= 5; i++) {
			buf.push({
				timestamp: i * 1000,
				event: `ev_${i}`,
				reason: `reason_${i}`,
				processName: "WeChat.EXE",
				trigger: "drag",
				strategy: "uia",
				editability: "unknown",
			});
		}

		const items = buf.list();
		assert.equal(items.length, 3);
		assert.deepEqual(
			items.map((r) => r.event),
			["ev_5", "ev_4", "ev_3"],
		);
		assert.equal(buf.latest()?.event, "ev_5");
		assert.equal(buf.latest()?.processName, "wechat");

		buf.clear();
		assert.equal(buf.list().length, 0);
		assert.equal(buf.latest(), undefined);
	});

	it("retains only structured metadata fields and never arbitrary text fields", () => {
		const buf = new DiagnosticBuffer(5);
		const dirtyInput = {
			event: "x".repeat(60),
			reason: "r".repeat(150),
			processName: "Obsidian.exe",
			trigger: "invalid" as unknown as "none",
			strategy: "s".repeat(50),
			editability: "bogus" as unknown as "unknown",
			text: "SECRET SELECTED TEXT",
			selectedText: "MORE SECRET TEXT",
			translation: "SECRET TRANSLATION",
		};
		const rec = buf.push(dirtyInput);

		assert.deepEqual(Object.keys(rec).sort(), ["editability", "event", "processName", "reason", "strategy", "timestamp", "trigger"]);
		assert.equal("text" in rec, false);
		assert.equal("selectedText" in rec, false);
		assert.equal("translation" in rec, false);
		assert.equal(rec.event.length, 40);
		assert.equal(rec.reason.length, 120);
		assert.equal(rec.strategy.length, 32);
		assert.equal(rec.trigger, "none");
		assert.equal(rec.editability, "unknown");
		assert.equal(JSON.stringify(buf.list()).includes("SECRET"), false);
	});

	it("accepts Phase 2 triggers 'hotkey' and 'alt_right_click'", () => {
		const buf = new DiagnosticBuffer(5);
		const hotkeyRec = buf.push({
			event: "capture_triggered",
			reason: "global_hotkey",
			processName: "Obsidian.exe",
			trigger: "hotkey",
			strategy: "screenshot",
			editability: "unknown",
		});
		const altRightClickRec = buf.push({
			event: "toolbar_offered",
			reason: "alt_right_click_menu",
			processName: "chrome.exe",
			trigger: "alt_right_click",
			strategy: "uia",
			editability: "readonly",
		});

		assert.equal(hotkeyRec.trigger, "hotkey");
		assert.equal(altRightClickRec.trigger, "alt_right_click");
		const selectAllRec = buf.push({
			event: "toolbar_offered",
			reason: "select_all_editable",
			processName: "notepad.exe",
			trigger: "select_all",
			strategy: "uia",
			editability: "editable",
		});
		assert.equal(selectAllRec.trigger, "select_all");
		assert.deepEqual(
			buf.list().map((r) => r.trigger),
			["select_all", "alt_right_click", "hotkey"],
		);
	});
});

describe("NdjsonLineParser", () => {
	it("parses CRLF lines and ignores empty/noise/non-event lines", () => {
		const parser = new NdjsonLineParser();
		const chunk = [
			"",
			"   ",
			"non-json noise line",
			"{broken json",
			"12345",
			JSON.stringify({ noType: true }),
			JSON.stringify({ type: 123 }),
			JSON.stringify({ type: "ready", pid: 42, version: "1.0", mouseHookActive: true, kbdHookActive: true, voices: [] }),
			JSON.stringify({ type: "tts_state", state: "idle", message: "" }),
			"",
		].join("\r\n");

		const events = parser.push(chunk);
		assert.equal(events.length, 2);
		assert.equal(events[0].type, "ready");
		assert.equal(events[1].type, "tts_state");
	});

	it("buffers partial chunks across line and CRLF boundaries", () => {
		const parser = new NdjsonLineParser();
		const ev1 = JSON.stringify({ type: "cancel_translation", token: "t1" });
		const ev2 = JSON.stringify({ type: "replace_result", token: "t2", ok: true, reason: "ok" });

		assert.deepEqual(parser.push(ev1.slice(0, 12)), []);
		const part2 = parser.push(`${ev1.slice(12)}\r`);
		assert.equal(part2.length, 0);

		const part3 = parser.push(`\n${ev2.slice(0, 10)}`);
		assert.equal(part3.length, 1);
		assert.equal(part3[0].type, "cancel_translation");

		const part4 = parser.push(`${ev2.slice(10)}\n`);
		assert.equal(part4.length, 1);
		assert.equal(part4[0].type, "replace_result");
	});

	it("reset clears any incomplete buffered line", () => {
		const parser = new NdjsonLineParser();
		assert.deepEqual(parser.push('{"type":"garbage_half'), []);
		parser.reset();

		const events = parser.push(`${JSON.stringify({ type: "tts_state", state: "speaking", message: "hi" })}\n`);
		assert.equal(events.length, 1);
		assert.equal(events[0].type, "tts_state");
	});

	it("parses ui_prefs_changed events emitted by result card zoom controls", () => {
		const parser = new NdjsonLineParser();
		const events = parser.push(`${JSON.stringify({ type: "ui_prefs_changed", translationFontScale: 130 })}\r\n`);
		assert.equal(events.length, 1);
		assert.equal(events[0].type, "ui_prefs_changed");
		if (events[0].type === "ui_prefs_changed") {
			assert.equal(events[0].translationFontScale, 130);
		}
	});

	it("parses screenshot_result, folder_picked, and tts_state with target", () => {
		const parser = new NdjsonLineParser();
		const chunk = [
			JSON.stringify({
				type: "screenshot_result",
				ok: true,
				cancelled: false,
				mode: "content_only",
				savedPath: "D:\\Pictures\\shot.png",
				copiedToClipboard: true,
				width: 1280,
				height: 720,
				reason: "ok",
			}),
			JSON.stringify({
				type: "folder_picked",
				requestId: "req-42",
				ok: true,
				path: "D:\\Captures",
			}),
			JSON.stringify({
				type: "tts_state",
				state: "speaking",
				message: "reading",
				target: "translation",
			}),
		].join("\n") + "\n";

		const events = parser.push(chunk);
		assert.equal(events.length, 3);

		assert.equal(events[0].type, "screenshot_result");
		if (events[0].type === "screenshot_result") {
			assert.equal(events[0].ok, true);
			assert.equal(events[0].cancelled, false);
			assert.equal(events[0].mode, "content_only");
			assert.equal(events[0].savedPath, "D:\\Pictures\\shot.png");
			assert.equal(events[0].copiedToClipboard, true);
			assert.equal(events[0].width, 1280);
			assert.equal(events[0].height, 720);
			assert.equal(events[0].reason, "ok");
		}

		assert.equal(events[1].type, "folder_picked");
		if (events[1].type === "folder_picked") {
			assert.equal(events[1].requestId, "req-42");
			assert.equal(events[1].ok, true);
			assert.equal(events[1].path, "D:\\Captures");
		}

		assert.equal(events[2].type, "tts_state");
		if (events[2].type === "tts_state") {
			assert.equal(events[2].state, "speaking");
			assert.equal(events[2].message, "reading");
			assert.equal(events[2].target, "translation");
		}
	});

	it("parses retry_requested and open_settings events", () => {
		const parser = new NdjsonLineParser();
		const chunk = [
			JSON.stringify({ type: "retry_requested", token: "tok-retry-1" }),
			JSON.stringify({ type: "open_settings", tab: "translation" }),
			JSON.stringify({ type: "open_settings", tab: "screenshot" }),
			JSON.stringify({ type: "open_settings" }),
		].join("\n") + "\n";

		const events = parser.push(chunk);
		assert.equal(events.length, 4);

		assert.equal(events[0].type, "retry_requested");
		if (events[0].type === "retry_requested") {
			assert.equal(events[0].token, "tok-retry-1");
		}

		assert.equal(events[1].type, "open_settings");
		if (events[1].type === "open_settings") {
			assert.equal(events[1].tab, "translation");
		}

		assert.equal(events[2].type, "open_settings");
		if (events[2].type === "open_settings") {
			assert.equal(events[2].tab, "screenshot");
		}

		assert.equal(events[3].type, "open_settings");
		if (events[3].type === "open_settings") {
			assert.equal(events[3].tab, undefined);
		}
	});

	it("parses ready OCR metadata and screenshot_translate_request events", () => {
		const parser = new NdjsonLineParser();
		const chunk = [
			JSON.stringify({
				type: "ready",
				pid: 100,
				version: "1.1",
				mouseHookActive: true,
				kbdHookActive: true,
				voices: [],
				ocrAvailable: true,
				ocrLanguages: ["en-US", "zh-Hans-CN"],
			}),
			JSON.stringify({
				type: "screenshot_translate_request",
				token: "tok-shot-1",
				engine: "local_ocr",
				ocrText: "Hello OCR",
				ocrLanguage: "en-US",
				width: 400,
				height: 120,
				blockedByBlacklist: false,
			}),
			JSON.stringify({
				type: "screenshot_translate_request",
				token: "tok-shot-2",
				engine: "vision_llm",
				imageBase64: "AAAA",
				imageMimeType: "image/jpeg",
				width: 800,
				height: 600,
			}),
		].join("\n") + "\n";

		const events = parser.push(chunk);
		assert.equal(events.length, 3);
		assert.equal(events[0].type, "ready");
		if (events[0].type === "ready") {
			assert.equal(events[0].ocrAvailable, true);
			assert.deepEqual(events[0].ocrLanguages, ["en-US", "zh-Hans-CN"]);
		}
		assert.equal(events[1].type, "screenshot_translate_request");
		if (events[1].type === "screenshot_translate_request") {
			assert.equal(events[1].engine, "local_ocr");
			assert.equal(events[1].ocrText, "Hello OCR");
		}
		assert.equal(events[2].type, "screenshot_translate_request");
		if (events[2].type === "screenshot_translate_request") {
			assert.equal(events[2].engine, "vision_llm");
			assert.equal(events[2].imageMimeType, "image/jpeg");
		}
	});

	it("drops lines exceeding MAX_NDJSON_LINE_CHARS (8MB), invokes onOverflow, and recovers cleanly on the next line", () => {
		assert.equal(MAX_NDJSON_LINE_CHARS, 8 * 1024 * 1024);

		const droppedCounts: number[] = [];
		const parser = new NdjsonLineParser((dropped) => droppedCounts.push(dropped));

		// Multi-chunk overflow without newline: 5MB + 4MB + trailing tail + \n + valid event
		const partA = "a".repeat(5 * 1024 * 1024);
		const partB = "b".repeat(4 * 1024 * 1024);
		const partC = "tail";
		const validEv = JSON.stringify({ type: "tts_state", state: "idle", message: "recovered" });

		assert.deepEqual(parser.push(partA), []);
		assert.deepEqual(parser.push(partB), []);
		assert.equal(droppedCounts.length, 0);

		const recovered = parser.push(`${partC}\n${validEv}\n`);
		assert.deepEqual(droppedCounts, [partA.length + partB.length + partC.length]);
		assert.equal(recovered.length, 1);
		assert.equal(recovered[0].type, "tts_state");

		// Single-chunk overflow with embedded newline also invokes callback and recovers
		const singleOverflow = "x".repeat(MAX_NDJSON_LINE_CHARS + 32);
		const nextEv = JSON.stringify({ type: "cancel_translation", token: "after-single-overflow" });
		const singleRes = parser.push(`${singleOverflow}\n${nextEv}\n`);
		assert.deepEqual(droppedCounts, [partA.length + partB.length + partC.length, singleOverflow.length]);
		assert.equal(singleRes.length, 1);
		assert.equal(singleRes[0].type, "cancel_translation");

		// reset() aborts in-flight overflow dropping without spurious callbacks
		const droppedBeforeReset = droppedCounts.length;
		assert.deepEqual(parser.push("z".repeat(MAX_NDJSON_LINE_CHARS + 10)), []);
		parser.reset();
		const afterReset = parser.push(`${validEv}\n`);
		assert.equal(droppedCounts.length, droppedBeforeReset);
		assert.equal(afterReset.length, 1);
		assert.equal(afterReset[0].type, "tts_state");
	});
});

describe("classifyTranslationError", () => {
	it("prioritizes timedOut=true as retry/timeout regardless of error type", () => {
		assert.deepEqual(classifyTranslationError(new TranslationCancelled(), true), {
			errorAction: "retry",
			kind: "timeout",
		});
		assert.deepEqual(classifyTranslationError(new ConfigError("missing key"), true), {
			errorAction: "retry",
			kind: "timeout",
		});
		assert.deepEqual(classifyTranslationError(new ApiError("bad", "auth", 401), true), {
			errorAction: "retry",
			kind: "timeout",
		});
		assert.deepEqual(classifyTranslationError("unexpected", true), {
			errorAction: "retry",
			kind: "timeout",
		});
	});

	it("maps ConfigError (instance or Error with name='ConfigError') to open_settings/config", () => {
		const cfgErr = new ConfigError("请配置 API Key");
		assert.equal(cfgErr.name, "ConfigError");
		assert.deepEqual(classifyTranslationError(cfgErr, false), {
			errorAction: "open_settings",
			kind: "config",
		});

		const namedErr = new Error("foreign config error");
		namedErr.name = "ConfigError";
		assert.deepEqual(classifyTranslationError(namedErr, false), {
			errorAction: "open_settings",
			kind: "config",
		});
	});

	it("classifies every ApiErrorKind to its expected CardErrorAction", () => {
		const expected: Record<ApiErrorKind, CardErrorAction> = {
			auth: "open_settings",
			not_found: "open_settings",
			rate_limit: "retry",
			server: "retry",
			network: "retry",
			timeout: "retry",
			stream: "retry",
			empty: "retry",
			unknown: "retry",
			content_filter: "none",
			bad_request: "none",
			vision_unsupported: "open_settings",
		};

		for (const [kind, errorAction] of Object.entries(expected) as Array<[ApiErrorKind, CardErrorAction]>) {
			const err = new ApiError(`err:${kind}`, kind);
			assert.equal(err.name, "ApiError");
			assert.deepEqual(
				classifyTranslationError(err, false),
				{ errorAction, kind },
				`unexpected classification for ApiErrorKind "${kind}"`,
			);
		}
	});

	it("classifies vision_unsupported as switch_engine with local_ocr fallback when OCR is available, else open_settings", () => {
		const err = new ApiError("model does not support vision", "vision_unsupported", 400);
		assert.deepEqual(classifyTranslationError(err, false, { allowOcrFallback: true }), {
			errorAction: "switch_engine",
			kind: "vision_unsupported",
			fallbackEngine: "local_ocr",
		});
		assert.deepEqual(classifyTranslationError(err, false, { allowOcrFallback: false }), {
			errorAction: "open_settings",
			kind: "vision_unsupported",
		});
		assert.deepEqual(classifyTranslationError(err, false), {
			errorAction: "open_settings",
			kind: "vision_unsupported",
		});
	});

	it("falls back to retry/unknown for untyped errors and non-Error values", () => {
		for (const sample of [new Error("generic failure"), new TypeError("oops"), "raw string", null, undefined, 42]) {
			assert.deepEqual(classifyTranslationError(sample, false), {
				errorAction: "retry",
				kind: "unknown",
			});
		}
	});
});

describe("DEFAULT_SETTINGS", () => {
	it("includes Phase 2 screenshot, trigger, and toolbar typography defaults", () => {
		assert.equal(DEFAULT_SETTINGS.screenshotSaveDir, "");
		assert.equal(DEFAULT_SETTINGS.screenshotWindowFocusEnabled, true);
		assert.equal(DEFAULT_SETTINGS.screenshotHotkey, "Ctrl+Shift+A");
		assert.equal(DEFAULT_SETTINGS.screenshotHotkeyDirectCapture, false);
		assert.equal(DEFAULT_SETTINGS.altRightClickToolbarEnabled, true);
		assert.equal(DEFAULT_SETTINGS.selectAllToolbarEnabled, true);
		assert.equal(DEFAULT_SETTINGS.toolbarFontBold, true);
		assert.equal(DEFAULT_SETTINGS.toolbarTextColor, "");
		assert.equal(MAX_VISIBLE_TOOLBAR_BUTTONS, 4);
		assert.equal(TOOLBAR_LAYOUT_VERSION, 3);
		assert.equal(DEFAULT_TOOLBAR_ORDER.length, 8);
		assert.equal(DEFAULT_TOOLBAR_ORDER[3], "explain");
		assert.equal(DEFAULT_TOOLBAR_ORDER[7], "screenshot_translate");
		assert.deepEqual(DEFAULT_SETTINGS.toolbarOrder, [
			"translate",
			"copy",
			"screenshot",
			"explain",
			"speak",
			"summary",
			"optimize_prompt",
			"screenshot_translate",
		]);
		assert.equal(DEFAULT_SETTINGS.toolbarHoverEnabled, true);
		assert.deepEqual(DEFAULT_SETTINGS.toolbarHoverMap, {
			translate: "speak",
			explain: "summary",
			copy: "optimize_prompt",
			screenshot: "screenshot_translate",
		});
		assert.equal(DEFAULT_SETTINGS.toolbarLayoutVersion, TOOLBAR_LAYOUT_VERSION);
		assert.equal(DEFAULT_SETTINGS.wordDictionaryCardEnabled, true);
	});

	it("includes screenshot translation Phase 1a defaults and normalizes engine values", () => {
		assert.equal(DEFAULT_SETTINGS.screenshotTranslateEngine, "local_ocr");
		assert.equal(DEFAULT_SETTINGS.screenshotVisionUseMain, true);
		assert.equal(DEFAULT_SETTINGS.screenshotVisionApiFormat, "openai");
		assert.equal(DEFAULT_SETTINGS.screenshotVisionEndpoint, "");
		assert.equal(DEFAULT_SETTINGS.screenshotVisionApiKeySecret, "");
		assert.equal(DEFAULT_SETTINGS.screenshotVisionModel, "");
		assert.equal(DEFAULT_SETTINGS.screenshotTranslateHotkey, "");
		assert.equal(DEFAULT_SETTINGS.screenshotOcrLanguage, "auto");
		assert.equal(DEFAULT_SETTINGS.screenshotTranslateSaveImage, false);

		assert.equal(normalizeScreenshotTranslateEngine("vision_llm"), "vision_llm");
		assert.equal(normalizeScreenshotTranslateEngine("local_ocr"), "local_ocr");
		assert.equal(normalizeScreenshotTranslateEngine(""), "local_ocr");
		assert.equal(normalizeScreenshotTranslateEngine("other"), "local_ocr");
		assert.equal(normalizeScreenshotTranslateEngine(null), "local_ocr");
	});
});

describe("normalizeToolbarOrder", () => {
	it("preserves valid custom permutations and fills missing/invalid entries deterministically", () => {
		assert.deepEqual(
			normalizeToolbarOrder([
				"copy",
				"optimize_prompt",
				"screenshot",
				"translate",
				"explain",
				"summary",
				"speak",
				"screenshot_translate",
			]),
			["copy", "optimize_prompt", "screenshot", "translate", "explain", "summary", "speak", "screenshot_translate"],
		);
		// v2 7-button saved order preserves order and appends newly introduced screenshot_translate
		assert.deepEqual(
			normalizeToolbarOrder(["copy", "optimize_prompt", "screenshot", "translate", "explain", "summary", "speak"]),
			["copy", "optimize_prompt", "screenshot", "translate", "explain", "summary", "speak", "screenshot_translate"],
		);
		// Legacy 4-button saved order preserves order and appends newly introduced explain, summary, optimize_prompt & screenshot_translate
		assert.deepEqual(normalizeToolbarOrder(["copy", "screenshot", "translate", "speak"]), [
			"copy",
			"screenshot",
			"translate",
			"speak",
			"explain",
			"summary",
			"optimize_prompt",
			"screenshot_translate",
		]);
		assert.deepEqual(normalizeToolbarOrder([" COPY ", "copy", "unknown", "screenshot"]), [
			"copy",
			"screenshot",
			"translate",
			"explain",
			"speak",
			"summary",
			"optimize_prompt",
			"screenshot_translate",
		]);
		assert.deepEqual(normalizeToolbarOrder([]), [...DEFAULT_TOOLBAR_ORDER]);
		assert.deepEqual(normalizeToolbarOrder(null), [...DEFAULT_TOOLBAR_ORDER]);
		assert.deepEqual(normalizeToolbarOrder("copy"), [...DEFAULT_TOOLBAR_ORDER]);
	});
});

describe("normalizeToolbarHoverMap & resolveToolbarLayout", () => {
	it("normalizes valid hover pairs, rejects self-pairing and invalid IDs, and preserves empty maps", () => {
		assert.deepEqual(DEFAULT_TOOLBAR_HOVER_MAP, {
			translate: "speak",
			explain: "summary",
			copy: "optimize_prompt",
			screenshot: "screenshot_translate",
		});

		assert.deepEqual(
			normalizeToolbarHoverMap({
				" Translate ": " SPEAK ",
				explain: "summary",
				screenshot: " SCREENSHOT_TRANSLATE ",
				screenshot_translate: "screenshot_translate", // self-pairing rejected
				copy: "copy", // self-pairing rejected
				unknown_key: "speak", // unknown key rejected
				speak: "", // empty value rejected
				summary: null, // non-string rejected
				optimize_prompt: 123, // non-string rejected
			}),
			{
				translate: "speak",
				explain: "summary",
				screenshot: "screenshot_translate",
			},
		);

		assert.deepEqual(normalizeToolbarHoverMap({}), {});
		assert.deepEqual(normalizeToolbarHoverMap(null), {});
		assert.deepEqual(normalizeToolbarHoverMap(["translate", "speak"]), {});
		assert.deepEqual(normalizeToolbarHoverMap("translate"), {});
	});

	it("migrates legacy v0/v1 configs to v3 defaults, migrates v2 preserving user customizations, and strictly preserves v3+", () => {
		// Fresh install (null) -> v3 defaults, not marked migrated
		const fresh = resolveToolbarLayout(null);
		assert.equal(fresh.migrated, false);
		assert.equal(fresh.toolbarLayoutVersion, TOOLBAR_LAYOUT_VERSION);
		assert.deepEqual(fresh.toolbarOrder, [...DEFAULT_TOOLBAR_ORDER]);
		assert.equal(fresh.toolbarHoverEnabled, true);
		assert.deepEqual(fresh.toolbarHoverMap, { ...DEFAULT_TOOLBAR_HOVER_MAP });

		// Legacy saved settings without toolbarLayoutVersion -> one-time migration to v3 defaults
		const legacyNoVersion = resolveToolbarLayout({
			toolbarOrder: ["speak", "copy", "translate", "screenshot"],
		});
		assert.equal(legacyNoVersion.migrated, true);
		assert.equal(legacyNoVersion.toolbarLayoutVersion, TOOLBAR_LAYOUT_VERSION);
		assert.deepEqual(legacyNoVersion.toolbarOrder, [...DEFAULT_TOOLBAR_ORDER]);
		assert.equal(legacyNoVersion.toolbarHoverEnabled, true);
		assert.deepEqual(legacyNoVersion.toolbarHoverMap, { ...DEFAULT_TOOLBAR_HOVER_MAP });

		// Legacy v1 config -> migrated to v3 defaults (includes screenshot -> screenshot_translate)
		const legacyV1 = resolveToolbarLayout({
			toolbarLayoutVersion: 1,
			toolbarOrder: ["summary", "translate"],
			toolbarHoverEnabled: false,
			toolbarHoverMap: {},
		});
		assert.equal(legacyV1.migrated, true);
		assert.equal(legacyV1.toolbarLayoutVersion, TOOLBAR_LAYOUT_VERSION);
		assert.deepEqual(legacyV1.toolbarOrder, [...DEFAULT_TOOLBAR_ORDER]);
		assert.equal(legacyV1.toolbarHoverEnabled, true);
		assert.deepEqual(legacyV1.toolbarHoverMap, { ...DEFAULT_TOOLBAR_HOVER_MAP });

		// v2 -> v3 migration preserves custom order & hover pairings while adding screenshot -> screenshot_translate
		const v2Custom = resolveToolbarLayout({
			toolbarLayoutVersion: 2,
			toolbarOrder: ["copy", "translate", "explain", "screenshot", "summary", "speak", "optimize_prompt"],
			toolbarHoverEnabled: true,
			toolbarHoverMap: { translate: "speak", copy: "optimize_prompt" },
		});
		assert.equal(v2Custom.migrated, true);
		assert.equal(v2Custom.toolbarLayoutVersion, 3);
		assert.deepEqual(v2Custom.toolbarOrder, [
			"copy",
			"translate",
			"explain",
			"screenshot",
			"summary",
			"speak",
			"optimize_prompt",
			"screenshot_translate",
		]);
		assert.equal(v2Custom.toolbarHoverEnabled, true);
		assert.deepEqual(v2Custom.toolbarHoverMap, {
			translate: "speak",
			copy: "optimize_prompt",
			screenshot: "screenshot_translate",
		});

		// v2 -> v3 migration preserves toolbarHoverEnabled=false and does not overwrite explicit screenshot pairing
		const v2ExplicitScreenshot = resolveToolbarLayout({
			toolbarLayoutVersion: 2,
			toolbarOrder: ["translate", "copy", "screenshot", "explain", "speak", "summary", "optimize_prompt"],
			toolbarHoverEnabled: false,
			toolbarHoverMap: { screenshot: "explain", translate: "speak" },
		});
		assert.equal(v2ExplicitScreenshot.migrated, true);
		assert.equal(v2ExplicitScreenshot.toolbarLayoutVersion, 3);
		assert.equal(v2ExplicitScreenshot.toolbarHoverEnabled, false);
		assert.deepEqual(v2ExplicitScreenshot.toolbarHoverMap, {
			screenshot: "explain",
			translate: "speak",
		});

		// v2 -> v3 migration does not add duplicate screenshot -> screenshot_translate if screenshot_translate is already assigned
		const v2AlreadyAssigned = resolveToolbarLayout({
			toolbarLayoutVersion: 2,
			toolbarOrder: ["translate", "copy", "screenshot", "explain", "speak", "summary", "optimize_prompt"],
			toolbarHoverEnabled: true,
			toolbarHoverMap: { translate: "screenshot_translate" },
		});
		assert.equal(v2AlreadyAssigned.migrated, true);
		assert.equal(v2AlreadyAssigned.toolbarLayoutVersion, 3);
		assert.deepEqual(v2AlreadyAssigned.toolbarHoverMap, {
			translate: "screenshot_translate",
		});

		// v2 -> v3 migration respects explicit empty screenshot key in saved map
		const v2ExplicitEmptyScreenshot = resolveToolbarLayout({
			toolbarLayoutVersion: 2,
			toolbarOrder: ["translate", "copy"],
			toolbarHoverEnabled: true,
			toolbarHoverMap: { screenshot: "" as unknown as "screenshot_translate" },
		});
		assert.equal(v2ExplicitEmptyScreenshot.migrated, true);
		assert.equal(v2ExplicitEmptyScreenshot.toolbarLayoutVersion, 3);
		assert.deepEqual(v2ExplicitEmptyScreenshot.toolbarHoverMap, {});

		// v2 with toolbarHoverMap omitted (undefined) -> defaults to DEFAULT_TOOLBAR_HOVER_MAP
		const v2DefaultHover = resolveToolbarLayout({
			toolbarLayoutVersion: 2,
			toolbarOrder: ["translate", "copy"],
		});
		assert.equal(v2DefaultHover.migrated, true);
		assert.equal(v2DefaultHover.toolbarLayoutVersion, 3);
		assert.deepEqual(v2DefaultHover.toolbarHoverMap, { ...DEFAULT_TOOLBAR_HOVER_MAP });

		// Already v3 with user customizations including cleared {} hover map and hover disabled
		const v3Custom = resolveToolbarLayout({
			toolbarLayoutVersion: 3,
			toolbarOrder: [
				"copy",
				"translate",
				"explain",
				"screenshot",
				"summary",
				"speak",
				"optimize_prompt",
				"screenshot_translate",
			],
			toolbarHoverEnabled: false,
			toolbarHoverMap: {},
		});
		assert.equal(v3Custom.migrated, false);
		assert.equal(v3Custom.toolbarLayoutVersion, 3);
		assert.deepEqual(v3Custom.toolbarOrder, [
			"copy",
			"translate",
			"explain",
			"screenshot",
			"summary",
			"speak",
			"optimize_prompt",
			"screenshot_translate",
		]);
		assert.equal(v3Custom.toolbarHoverEnabled, false);
		assert.deepEqual(v3Custom.toolbarHoverMap, {});

		// Already v3 with toolbarHoverMap omitted (undefined) -> defaults to DEFAULT_TOOLBAR_HOVER_MAP
		const v3DefaultHover = resolveToolbarLayout({
			toolbarLayoutVersion: 3,
			toolbarOrder: ["translate", "copy"],
		});
		assert.equal(v3DefaultHover.migrated, false);
		assert.equal(v3DefaultHover.toolbarLayoutVersion, 3);
		assert.deepEqual(v3DefaultHover.toolbarHoverMap, { ...DEFAULT_TOOLBAR_HOVER_MAP });
	});
});

describe("normalizeHexColor", () => {
	it("normalizes 3-digit and 6-digit hex colors with or without # and rejects invalid input", () => {
		assert.equal(normalizeHexColor("#fff"), "#FFFFFF");
		assert.equal(normalizeHexColor(" 0f8 "), "#00FF88");
		assert.equal(normalizeHexColor("#38bdf8"), "#38BDF8");
		assert.equal(normalizeHexColor("111827"), "#111827");
		assert.equal(normalizeHexColor(""), "");
		assert.equal(normalizeHexColor("   "), "");
		assert.equal(normalizeHexColor("#12345"), "");
		assert.equal(normalizeHexColor("#12345678"), "");
		assert.equal(normalizeHexColor("red"), "");
		assert.equal(normalizeHexColor(null), "");
		assert.equal(normalizeHexColor(123456), "");
	});
});

describe("clampScale", () => {
	it("clamps toolbar and font scales to valid bounds and snaps to 5% steps", () => {
		assert.equal(clampScale(50, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, 100), 80);
		assert.equal(clampScale(220, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, 100), 160);
		assert.equal(clampScale(123, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, 100), 125);
		assert.equal(clampScale(60, MIN_FONT_SCALE, MAX_FONT_SCALE, 100), 80);
		assert.equal(clampScale(250, MIN_FONT_SCALE, MAX_FONT_SCALE, 100), 180);
		assert.equal(clampScale(130, MIN_FONT_SCALE, MAX_FONT_SCALE, 100), 130);
		assert.equal(clampScale(Number.NaN, MIN_FONT_SCALE, MAX_FONT_SCALE, 100), 100);
		assert.equal(clampScale("invalid", MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, 100), 100);
	});
});
