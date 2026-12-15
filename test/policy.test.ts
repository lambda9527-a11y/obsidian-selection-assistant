import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	canOfferReplace,
	clampScale,
	DEFAULT_BLACKLIST,
	DEFAULT_SETTINGS,
	DEFAULT_TERMINALS,
	DEFAULT_TOOLBAR_ORDER,
	DiagnosticBuffer,
	isProcessInList,
	MAX_FONT_SCALE,
	MAX_TOOLBAR_SCALE,
	MAX_VISIBLE_TOOLBAR_BUTTONS,
	MIN_FONT_SCALE,
	MIN_TOOLBAR_SCALE,
	NdjsonLineParser,
	normalizeHexColor,
	normalizeProcessList,
	normalizeProcessName,
	normalizeToolbarOrder,
} from "../src/policy.ts";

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
		assert.deepEqual(
			buf.list().map((r) => r.trigger),
			["alt_right_click", "hotkey"],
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
});

describe("DEFAULT_SETTINGS", () => {
	it("includes Phase 2 screenshot, trigger, and toolbar typography defaults", () => {
		assert.equal(DEFAULT_SETTINGS.screenshotSaveDir, "");
		assert.equal(DEFAULT_SETTINGS.screenshotWindowFocusEnabled, true);
		assert.equal(DEFAULT_SETTINGS.screenshotHotkey, "Ctrl+Shift+A");
		assert.equal(DEFAULT_SETTINGS.screenshotHotkeyDirectCapture, false);
		assert.equal(DEFAULT_SETTINGS.altRightClickToolbarEnabled, true);
		assert.equal(DEFAULT_SETTINGS.toolbarFontBold, true);
		assert.equal(DEFAULT_SETTINGS.toolbarTextColor, "");
		assert.equal(MAX_VISIBLE_TOOLBAR_BUTTONS, 4);
		assert.deepEqual(DEFAULT_SETTINGS.toolbarOrder, [
			"translate",
			"summary",
			"optimize_prompt",
			"speak",
			"copy",
			"screenshot",
		]);
	});
});

describe("normalizeToolbarOrder", () => {
	it("preserves valid custom permutations and fills missing/invalid entries deterministically", () => {
		assert.deepEqual(
			normalizeToolbarOrder(["copy", "optimize_prompt", "screenshot", "translate", "summary", "speak"]),
			["copy", "optimize_prompt", "screenshot", "translate", "summary", "speak"],
		);
		// Legacy 4-button saved order preserves order and appends newly introduced summary & optimize_prompt
		assert.deepEqual(normalizeToolbarOrder(["copy", "screenshot", "translate", "speak"]), [
			"copy",
			"screenshot",
			"translate",
			"speak",
			"summary",
			"optimize_prompt",
		]);
		assert.deepEqual(normalizeToolbarOrder([" COPY ", "copy", "unknown", "screenshot"]), [
			"copy",
			"screenshot",
			"translate",
			"summary",
			"optimize_prompt",
			"speak",
		]);
		assert.deepEqual(normalizeToolbarOrder([]), [...DEFAULT_TOOLBAR_ORDER]);
		assert.deepEqual(normalizeToolbarOrder(null), [...DEFAULT_TOOLBAR_ORDER]);
		assert.deepEqual(normalizeToolbarOrder("copy"), [...DEFAULT_TOOLBAR_ORDER]);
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
