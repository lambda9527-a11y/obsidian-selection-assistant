import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { hotkeysShareChord, parseHotkeySpec as parseFloatingHotkeySpec } from "./floating/hotkey.ts";

export const DEFAULT_SCREENSHOT_HOTKEY = "Ctrl+Shift+A";

export interface ResolvePicturesOptions {
	platform?: NodeJS.Platform;
	homeDir?: string;
	env?: NodeJS.ProcessEnv;
	helperPicturesDir?: string;
	xdgDirsContent?: string | null;
	execXdgUserDir?: () => string | null;
}

export interface HotkeySpec {
	valid: boolean;
	normalized: string;
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
	win: boolean;
	key: string;
	vk: number;
	error?: string;
}

function expandHomePrefix(raw: string, homeDir: string, usePosix: boolean): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	if (trimmed === "$HOME" || trimmed === "${HOME}" || trimmed === "~") {
		return homeDir;
	}
	const p = usePosix ? path.posix : path;
	if (trimmed.startsWith("$HOME/")) {
		return p.join(homeDir, trimmed.slice("$HOME/".length));
	}
	if (trimmed.startsWith("${HOME}/")) {
		return p.join(homeDir, trimmed.slice("${HOME}/".length));
	}
	if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
		return p.join(homeDir, trimmed.slice(2));
	}
	return trimmed;
}

/**
 * Parses Linux `~/.config/user-dirs.dirs` and returns the expanded XDG_PICTURES_DIR path when present.
 */
export function parseXdgUserDirs(content: string, homeDir: string): string | null {
	const lines = content.split(/\r?\n/);
	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const match = /^XDG_PICTURES_DIR\s*=\s*(.+)$/.exec(line);
		if (!match) continue;
		let value = match[1].trim();
		if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
			value = value.slice(1, -1).replace(/\\(["\\$])/g, "$1");
		}
		const expanded = expandHomePrefix(value, homeDir, true);
		if (expanded) return path.posix.normalize(expanded);
	}
	return null;
}

function defaultExecXdgUserDir(): string | null {
	try {
		const out = execFileSync("xdg-user-dir", ["PICTURES"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 1500,
		}).trim();
		return out || null;
	} catch {
		return null;
	}
}

/**
 * Dynamically resolves the OS-native user Pictures directory without hardcoding localized folder names.
 * - Windows: prefers Known Folder Pictures reported by native helper (handles OneDrive / D:\ redirection).
 * - macOS: ~/Pictures.
 * - Linux Desktop: XDG_PICTURES_DIR env -> user-dirs.dirs -> xdg-user-dir PICTURES -> ~/Pictures.
 */
export function resolveDefaultPicturesDir(opts: ResolvePicturesOptions = {}): string {
	const platform = opts.platform ?? process.platform;
	const env = opts.env ?? process.env;
	const homeDir = opts.homeDir ?? (platform === "win32" ? env.USERPROFILE || os.homedir() : env.HOME || os.homedir());

	if (platform === "win32" || platform === "darwin") {
		const helperDir = (opts.helperPicturesDir ?? "").trim();
		if (helperDir) return helperDir;
		const pathMod = platform === "win32" ? path.win32 : path.posix;
		return pathMod.join(homeDir, "Pictures");
	}

	const envPictures = (env.XDG_PICTURES_DIR ?? "").trim();
	if (envPictures) {
		return path.posix.normalize(expandHomePrefix(envPictures, homeDir, true));
	}

	let xdgContent = opts.xdgDirsContent;
	if (xdgContent === undefined) {
		const configHome = (env.XDG_CONFIG_HOME ?? "").trim() || path.posix.join(homeDir, ".config");
		const dirsFile = path.posix.join(configHome, "user-dirs.dirs");
		if (existsSync(dirsFile)) {
			try {
				xdgContent = readFileSync(dirsFile, "utf8");
			} catch {
				xdgContent = null;
			}
		}
	}
	if (xdgContent) {
		const parsed = parseXdgUserDirs(xdgContent, homeDir);
		if (parsed) return parsed;
	}

	const queried = (opts.execXdgUserDir ?? defaultExecXdgUserDir)();
	if (queried) {
		return path.posix.normalize(expandHomePrefix(queried, homeDir, true));
	}

	return path.posix.join(homeDir, "Pictures");
}

export function resolveEffectiveScreenshotDir(
	customDir: string,
	defaultPicturesDir: string,
	platform: NodeJS.Platform = process.platform,
	homeDir: string = os.homedir(),
): string {
	const trimmed = (customDir ?? "").trim();
	if (!trimmed) return defaultPicturesDir;
	const expanded = expandHomePrefix(trimmed, homeDir, platform !== "win32");
	return platform === "win32" ? path.win32.normalize(expanded) : path.posix.normalize(expanded);
}

const SPECIAL_KEY_VK: Record<string, { label: string; vk: number }> = {
	SPACE: { label: "Space", vk: 0x20 },
	PRINTSCREEN: { label: "PrintScreen", vk: 0x2c },
	PRTSC: { label: "PrintScreen", vk: 0x2c },
	INSERT: { label: "Insert", vk: 0x2d },
	HOME: { label: "Home", vk: 0x24 },
	END: { label: "End", vk: 0x23 },
	PAGEUP: { label: "PageUp", vk: 0x21 },
	PAGEDOWN: { label: "PageDown", vk: 0x22 },
	TAB: { label: "Tab", vk: 0x09 },
	BACKQUOTE: { label: "`", vk: 0xc0 },
	"`": { label: "`", vk: 0xc0 },
};

function resolveMainKey(token: string): { label: string; vk: number } | null {
	const upper = token.trim().toUpperCase();
	if (!upper) return null;
	if (/^[A-Z0-9]$/.test(upper)) {
		return { label: upper, vk: upper.charCodeAt(0) };
	}
	const fnMatch = /^F([1-9]|1[0-2])$/.exec(upper);
	if (fnMatch) {
		const n = Number(fnMatch[1]);
		return { label: `F${n}`, vk: 0x6f + n };
	}
	return SPECIAL_KEY_VK[upper] ?? null;
}

/**
 * Parses and validates a global hotkey string such as "Ctrl+Shift+A" or "Alt+Shift+S".
 * Requires at least one modifier unless the key is a function key (F1-F12) or PrintScreen.
 */
export function parseHotkeySpec(raw: string): HotkeySpec {
	const invalid = (error: string): HotkeySpec => ({
		valid: false,
		normalized: "",
		ctrl: false,
		alt: false,
		shift: false,
		win: false,
		key: "",
		vk: 0,
		error,
	});
	const trimmed = (raw ?? "").trim();
	if (!trimmed) {
		return invalid("快捷键不能为空");
	}

	const parts = trimmed
		.split("+")
		.map((p) => p.trim())
		.filter(Boolean);
	if (parts.length === 0) {
		return invalid("快捷键格式无效");
	}

	let ctrl = false;
	let alt = false;
	let shift = false;
	let win = false;
	let mainKey: { label: string; vk: number } | null = null;

	for (const part of parts) {
		const up = part.toUpperCase();
		if (up === "CTRL" || up === "CONTROL") {
			ctrl = true;
		} else if (up === "ALT" || up === "OPTION") {
			alt = true;
		} else if (up === "SHIFT") {
			shift = true;
		} else if (up === "WIN" || up === "META" || up === "CMD" || up === "COMMAND" || up === "SUPER") {
			win = true;
		} else {
			if (mainKey) {
				return invalid("只能包含一个主键");
			}
			mainKey = resolveMainKey(part);
			if (!mainKey) {
				return invalid(`不支持的按键：${part}`);
			}
		}
	}

	if (!mainKey) {
		return invalid("请包含一个主键（例如 A、S 或 F1-F12）");
	}

	const isStandaloneAllowed = mainKey.vk === 0x2c || (mainKey.vk >= 0x70 && mainKey.vk <= 0x7b);
	if (!ctrl && !alt && !shift && !win && !isStandaloneAllowed) {
		return invalid("字母或数字键必须配合 Ctrl / Alt / Shift 修饰键使用");
	}

	// Reject bare Shift+letter/digit which breaks normal typing.
	if (shift && !ctrl && !alt && !win && !isStandaloneAllowed) {
		return invalid("请不要仅使用 Shift + 字母/数字（会影响正常打字）");
	}

	const normParts: string[] = [];
	if (ctrl) normParts.push("Ctrl");
	if (alt) normParts.push("Alt");
	if (shift) normParts.push("Shift");
	if (win) normParts.push("Win");
	normParts.push(mainKey.label);

	return {
		valid: true,
		normalized: normParts.join("+"),
		ctrl,
		alt,
		shift,
		win,
		key: mainKey.label,
		vk: mainKey.vk,
	};
}

export function normalizeHotkeyString(raw: unknown, fallback = DEFAULT_SCREENSHOT_HOTKEY): string {
	if (typeof raw !== "string") return fallback;
	const spec = parseHotkeySpec(raw);
	return spec.valid ? spec.normalized : fallback;
}

/**
 * Parses an optional global hotkey string. Empty/whitespace returns a valid disabled spec (`vk: 0`)
 * and NEVER falls back to `Ctrl+Shift+A`.
 */
export function parseOptionalHotkeySpec(raw: string): HotkeySpec {
	if (!(raw ?? "").trim()) {
		return {
			valid: true,
			normalized: "",
			ctrl: false,
			alt: false,
			shift: false,
			win: false,
			key: "",
			vk: 0,
		};
	}
	return parseHotkeySpec(raw);
}

/**
 * Normalizes an optional global hotkey string. Returns "" when empty, invalid, or colliding
 * (case-insensitively) with `forbiddenNormalized`.
 */
export function normalizeOptionalHotkeyString(raw: unknown, forbiddenNormalized?: string): string {
	if (typeof raw !== "string") return "";
	const parsed = parseOptionalHotkeySpec(raw);
	if (!parsed.valid || !parsed.normalized) return "";
	if (forbiddenNormalized) {
		const forbiddenParsed = parseOptionalHotkeySpec(forbiddenNormalized);
		const forbidden = (forbiddenParsed.valid && forbiddenParsed.normalized
			? forbiddenParsed.normalized
			: forbiddenNormalized.trim()
		).toLowerCase();
		if (forbidden && parsed.normalized.toLowerCase() === forbidden) {
			return "";
		}
	}
	return parsed.normalized;
}

export interface ThreeWayHotkeyResolution {
	screenshotHotkey: string;
	screenshotTranslateHotkey: string;
	globalHotkey: string;
	globalHotkeyEnabled: boolean;
	floatingCollides: boolean;
	collisionReason: string;
}

/**
 * Resolves 3-way Win32 VK+modifier chord collisions across `screenshotHotkey`,
 * `screenshotTranslateHotkey`, and `globalHotkey`.
 *
 * Precedence: `screenshotHotkey` > `screenshotTranslateHotkey` > `globalHotkey`.
 * Preserves existing screenshot hotkeys on upgrade and disables `globalHotkeyEnabled`
 * whenever `globalHotkey` shares a chord with either screenshot hotkey.
 */
export function resolveThreeWayHotkeyCollisions(input: {
	screenshotHotkey: unknown;
	screenshotTranslateHotkey: unknown;
	globalHotkey: unknown;
	globalHotkeyEnabled: boolean;
}): ThreeWayHotkeyResolution {
	const screenshotHotkey = normalizeHotkeyString(input.screenshotHotkey, DEFAULT_SCREENSHOT_HOTKEY);
	const shotSpec = parseHotkeySpec(screenshotHotkey);

	let screenshotTranslateHotkey = normalizeOptionalHotkeyString(
		input.screenshotTranslateHotkey,
		screenshotHotkey,
	);
	let transSpec = parseOptionalHotkeySpec(screenshotTranslateHotkey);
	let collisionReason = "";

	if (screenshotTranslateHotkey && transSpec.valid && transSpec.vk > 0 && hotkeysShareChord(shotSpec, transSpec)) {
		screenshotTranslateHotkey = "";
		transSpec = parseOptionalHotkeySpec("");
		collisionReason = `screenshot-translate-collides-with-screenshot:${screenshotHotkey}`;
	}

	const rawGlobal = typeof input.globalHotkey === "string" ? input.globalHotkey.trim() : "";
	const globalHotkey = rawGlobal || "Alt+A";
	const floatSpec = parseFloatingHotkeySpec(globalHotkey);

	const collidesWithShot = floatSpec.valid && hotkeysShareChord(floatSpec, shotSpec);
	const collidesWithTrans =
		Boolean(screenshotTranslateHotkey) &&
		floatSpec.valid &&
		transSpec.valid &&
		transSpec.vk > 0 &&
		hotkeysShareChord(floatSpec, transSpec);
	const floatingCollides = collidesWithShot || collidesWithTrans;

	let globalHotkeyEnabled = Boolean(input.globalHotkeyEnabled);
	if (floatingCollides && globalHotkeyEnabled) {
		globalHotkeyEnabled = false;
		collisionReason = collidesWithShot
			? `floating-collides-with-screenshot:${floatSpec.normalized}`
			: `floating-collides-with-screenshot-translate:${floatSpec.normalized}`;
	}

	return {
		screenshotHotkey,
		screenshotTranslateHotkey,
		globalHotkey,
		globalHotkeyEnabled,
		floatingCollides,
		collisionReason,
	};
}
