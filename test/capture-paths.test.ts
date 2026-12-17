import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_SCREENSHOT_HOTKEY,
	normalizeHotkeyString,
	normalizeOptionalHotkeyString,
	parseHotkeySpec,
	parseOptionalHotkeySpec,
	parseXdgUserDirs,
	resolveDefaultPicturesDir,
	resolveEffectiveScreenshotDir,
} from "../src/capture-paths.ts";

describe("parseXdgUserDirs", () => {
	const homeDir = "/home/alice";

	it("parses localized $HOME and ${HOME} picture paths", () => {
		assert.equal(parseXdgUserDirs('XDG_PICTURES_DIR="$HOME/图片"', homeDir), "/home/alice/图片");
		assert.equal(parseXdgUserDirs('XDG_PICTURES_DIR="${HOME}/Bilder"', homeDir), "/home/alice/Bilder");
	});

	it("parses absolute paths and normalizes slashes", () => {
		assert.equal(parseXdgUserDirs('XDG_PICTURES_DIR="/mnt/media//Screenshots/"', homeDir), "/mnt/media/Screenshots/");
		assert.equal(parseXdgUserDirs('XDG_PICTURES_DIR="/mnt/media/a/../Screenshots"', homeDir), "/mnt/media/Screenshots");
		assert.equal(parseXdgUserDirs("XDG_PICTURES_DIR=/srv/pictures", homeDir), "/srv/pictures");
	});

	it("ignores comments, blank lines, and unrelated XDG entries across CRLF lines", () => {
		const content = [
			"# This file is written by xdg-user-dirs-update",
			"",
			"   # XDG_PICTURES_DIR=\"$HOME/Ignored\"",
			'XDG_DOWNLOAD_DIR="$HOME/Downloads"',
			'  XDG_PICTURES_DIR = "$HOME/Pictures/Captures"  ',
			'XDG_DOCUMENTS_DIR="$HOME/Documents"',
		].join("\r\n");

		assert.equal(parseXdgUserDirs(content, homeDir), "/home/alice/Pictures/Captures");
	});

	it("unescapes quotes, backslashes, and dollar signs inside quoted values", () => {
		assert.equal(
			parseXdgUserDirs('XDG_PICTURES_DIR="$HOME/My \\"Pics\\"\\\\Sub"', homeDir),
			'/home/alice/My "Pics"\\Sub',
		);
		assert.equal(parseXdgUserDirs("XDG_PICTURES_DIR='$HOME/SingleQuoted'", homeDir), "/home/alice/SingleQuoted");
		assert.equal(parseXdgUserDirs('XDG_PICTURES_DIR="/tmp/\\$literal"', homeDir), "/tmp/$literal");
	});

	it("returns null when XDG_PICTURES_DIR is missing or empty", () => {
		assert.equal(parseXdgUserDirs("", homeDir), null);
		assert.equal(parseXdgUserDirs('# XDG_PICTURES_DIR="$HOME/Pictures"\nXDG_DOWNLOAD_DIR="$HOME/Downloads"', homeDir), null);
		assert.equal(parseXdgUserDirs('XDG_PICTURES_DIR=""', homeDir), null);
	});
});

describe("resolveDefaultPicturesDir", () => {
	it("win32 prefers helperPicturesDir and falls back to USERPROFILE\\Pictures", () => {
		assert.equal(
			resolveDefaultPicturesDir({
				platform: "win32",
				env: { USERPROFILE: "C:\\Users\\Alice" },
				helperPicturesDir: "  D:\\Media\\Pictures  ",
			}),
			"D:\\Media\\Pictures",
		);

		assert.equal(
			resolveDefaultPicturesDir({
				platform: "win32",
				env: { USERPROFILE: "C:\\Users\\Alice" },
				helperPicturesDir: "   ",
			}),
			"C:\\Users\\Alice\\Pictures",
		);
	});

	it("darwin resolves ~/Pictures and honors helperPicturesDir when provided", () => {
		assert.equal(
			resolveDefaultPicturesDir({
				platform: "darwin",
				homeDir: "/Users/alice",
				env: {},
			}),
			"/Users/alice/Pictures",
		);

		assert.equal(
			resolveDefaultPicturesDir({
				platform: "darwin",
				homeDir: "/Users/alice",
				helperPicturesDir: "/Volumes/External/Pictures",
			}),
			"/Volumes/External/Pictures",
		);
	});

	it("linux follows priority: XDG_PICTURES_DIR env -> user-dirs.dirs -> execXdgUserDir -> ~/Pictures", () => {
		let execCalls = 0;
		const execMock = () => {
			execCalls += 1;
			return "/home/alice/FromCommand";
		};

		// 1. XDG_PICTURES_DIR env wins over everything
		assert.equal(
			resolveDefaultPicturesDir({
				platform: "linux",
				homeDir: "/home/alice",
				env: { XDG_PICTURES_DIR: "~/EnvPictures" },
				xdgDirsContent: 'XDG_PICTURES_DIR="$HOME/FromDirsFile"',
				execXdgUserDir: execMock,
			}),
			"/home/alice/EnvPictures",
		);
		assert.equal(execCalls, 0);

		// 2. user-dirs.dirs wins over execXdgUserDir
		assert.equal(
			resolveDefaultPicturesDir({
				platform: "linux",
				homeDir: "/home/alice",
				env: {},
				xdgDirsContent: 'XDG_PICTURES_DIR="$HOME/图片"',
				execXdgUserDir: execMock,
			}),
			"/home/alice/图片",
		);
		assert.equal(execCalls, 0);

		// 3. execXdgUserDir wins over ~/Pictures fallback
		assert.equal(
			resolveDefaultPicturesDir({
				platform: "linux",
				homeDir: "/home/alice",
				env: {},
				xdgDirsContent: null,
				execXdgUserDir: execMock,
			}),
			"/home/alice/FromCommand",
		);
		assert.equal(execCalls, 1);

		// 4. fallback to ~/Pictures when all sources return nothing
		assert.equal(
			resolveDefaultPicturesDir({
				platform: "linux",
				homeDir: "/home/alice",
				env: {},
				xdgDirsContent: "# no entry",
				execXdgUserDir: () => null,
			}),
			"/home/alice/Pictures",
		);
	});
});

describe("resolveEffectiveScreenshotDir", () => {
	it("uses defaultPicturesDir when customDir is empty or whitespace", () => {
		assert.equal(resolveEffectiveScreenshotDir("", "/home/alice/Pictures", "linux", "/home/alice"), "/home/alice/Pictures");
		assert.equal(resolveEffectiveScreenshotDir("   ", "D:\\Pictures", "win32", "C:\\Users\\Alice"), "D:\\Pictures");
	});

	it("trims customDir and expands ~/..., ~, $HOME/..., and ${HOME}/...", () => {
		assert.equal(
			resolveEffectiveScreenshotDir("  ~/Obsidian//Shots  ", "/home/alice/Pictures", "linux", "/home/alice"),
			"/home/alice/Obsidian/Shots",
		);
		assert.equal(
			resolveEffectiveScreenshotDir("  ~/Obsidian/Shots/  ", "/home/alice/Pictures", "linux", "/home/alice"),
			"/home/alice/Obsidian/Shots/",
		);
		assert.equal(resolveEffectiveScreenshotDir("~", "/home/alice/Pictures", "linux", "/home/alice"), "/home/alice");
		assert.equal(
			resolveEffectiveScreenshotDir("$HOME/Shots", "/home/alice/Pictures", "linux", "/home/alice"),
			"/home/alice/Shots",
		);
		assert.equal(
			resolveEffectiveScreenshotDir("${HOME}/Shots", "/home/alice/Pictures", "linux", "/home/alice"),
			"/home/alice/Shots",
		);
		assert.equal(
			resolveEffectiveScreenshotDir("  ~\\Captures\\Daily  ", "C:\\Users\\Alice\\Pictures", "win32", "C:\\Users\\Alice"),
			"C:\\Users\\Alice\\Captures\\Daily",
		);
	});
});

describe("parseHotkeySpec and normalizeHotkeyString", () => {
	it("parses valid hotkey combinations and normalizes casing and modifier order", () => {
		const ctrlShiftA = parseHotkeySpec("Ctrl+Shift+A");
		assert.deepEqual(ctrlShiftA, {
			valid: true,
			normalized: "Ctrl+Shift+A",
			ctrl: true,
			alt: false,
			shift: true,
			win: false,
			key: "A",
			vk: 0x41,
		});

		const altShiftS = parseHotkeySpec("  shift + alt + s  ");
		assert.equal(altShiftS.valid, true);
		assert.equal(altShiftS.normalized, "Alt+Shift+S");
		assert.equal(altShiftS.alt, true);
		assert.equal(altShiftS.shift, true);
		assert.equal(altShiftS.key, "S");
		assert.equal(altShiftS.vk, 0x53);

		const f9 = parseHotkeySpec("f9");
		assert.equal(f9.valid, true);
		assert.equal(f9.normalized, "F9");
		assert.equal(f9.vk, 0x78);

		const prtSc = parseHotkeySpec("printscreen");
		assert.equal(prtSc.valid, true);
		assert.equal(prtSc.normalized, "PrintScreen");
		assert.equal(prtSc.vk, 0x2c);

		const ctrlAlt1 = parseHotkeySpec("Control+Option+1");
		assert.equal(ctrlAlt1.valid, true);
		assert.equal(ctrlAlt1.normalized, "Ctrl+Alt+1");
		assert.equal(ctrlAlt1.vk, 0x31);

		const cmdSpace = parseHotkeySpec("Cmd+Space");
		assert.equal(cmdSpace.valid, true);
		assert.equal(cmdSpace.normalized, "Win+Space");
		assert.equal(cmdSpace.win, true);
		assert.equal(cmdSpace.vk, 0x20);
	});

	it("rejects empty, bare letters, bare Shift+letter, duplicate main keys, and unknown keys", () => {
		for (const invalid of ["", "   ", "+++", "A", "1", "Space", "Shift+A", "Shift+1", "Ctrl+A+B", "Ctrl+UnknownKey", "Ctrl+F13", "Ctrl+Shift"]) {
			const spec = parseHotkeySpec(invalid);
			assert.equal(spec.valid, false, `expected invalid for "${invalid}"`);
			assert.equal(typeof spec.error, "string");
			assert.ok((spec.error ?? "").length > 0);
		}
	});

	it("normalizeHotkeyString returns normalized hotkey or fallback on invalid input", () => {
		assert.equal(normalizeHotkeyString("alt+shift+s"), "Alt+Shift+S");
		assert.equal(normalizeHotkeyString("prtsc"), "PrintScreen");
		assert.equal(normalizeHotkeyString("A"), DEFAULT_SCREENSHOT_HOTKEY);
		assert.equal(normalizeHotkeyString("Shift+A", "F9"), "F9");
		assert.equal(normalizeHotkeyString(null), DEFAULT_SCREENSHOT_HOTKEY);
		assert.equal(normalizeHotkeyString(123, "Ctrl+Alt+S"), "Ctrl+Alt+S");
	});
});

describe("parseOptionalHotkeySpec and normalizeOptionalHotkeyString", () => {
	it("treats empty or whitespace as valid disabled spec with vk=0 (never falling back to Ctrl+Shift+A)", () => {
		for (const raw of ["", "   ", "\t\n"]) {
			assert.deepEqual(parseOptionalHotkeySpec(raw), {
				valid: true,
				normalized: "",
				ctrl: false,
				alt: false,
				shift: false,
				win: false,
				key: "",
				vk: 0,
			});
		}
	});

	it("delegates non-empty strings to parseHotkeySpec for validation and normalization", () => {
		const valid = parseOptionalHotkeySpec(" alt + ctrl + q ");
		assert.deepEqual(valid, {
			valid: true,
			normalized: "Ctrl+Alt+Q",
			ctrl: true,
			alt: true,
			shift: false,
			win: false,
			key: "Q",
			vk: 0x51,
		});

		const invalid = parseOptionalHotkeySpec("Shift+A");
		assert.equal(invalid.valid, false);
		assert.equal(invalid.vk, 0);
		assert.ok((invalid.error ?? "").length > 0);
	});

	it("normalizeOptionalHotkeyString clears empty, invalid, or colliding hotkeys and normalizes valid ones", () => {
		assert.equal(normalizeOptionalHotkeyString(""), "");
		assert.equal(normalizeOptionalHotkeyString("   "), "");
		assert.equal(normalizeOptionalHotkeyString(null, "Ctrl+Shift+A"), "");
		assert.equal(normalizeOptionalHotkeyString(42, "Ctrl+Shift+A"), "");
		assert.equal(normalizeOptionalHotkeyString("A", "Ctrl+Shift+A"), "");
		assert.equal(normalizeOptionalHotkeyString("Shift+Q", "Ctrl+Shift+A"), "");

		// Valid non-colliding hotkeys
		assert.equal(normalizeOptionalHotkeyString("ctrl+alt+q", "Ctrl+Shift+A"), "Ctrl+Alt+Q");
		assert.equal(normalizeOptionalHotkeyString("f10", "Ctrl+Shift+A"), "F10");

		// Collisions rejected case-insensitively and across modifier orderings
		assert.equal(normalizeOptionalHotkeyString("Ctrl+Shift+A", "Ctrl+Shift+A"), "");
		assert.equal(normalizeOptionalHotkeyString("ctrl+shift+a", "Ctrl+Shift+A"), "");
		assert.equal(normalizeOptionalHotkeyString("shift + ctrl + a", "ctrl+shift+a"), "");
	});
});
