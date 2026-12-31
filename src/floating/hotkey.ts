import type { HotkeySpec } from "./types.ts";

export type ObsidianModifier = "Mod" | "Ctrl" | "Alt" | "Shift" | "Meta";

interface KeyDescriptor {
	vk: number;
	canonical: string;
	obsidianKey: string;
	isFunctionKey?: boolean;
}

const INVALID_SPEC: HotkeySpec = {
	valid: false,
	normalized: "",
	ctrl: false,
	alt: false,
	shift: false,
	win: false,
	vk: 0,
	keyName: "",
};

const KEY_DESCRIPTORS: KeyDescriptor[] = [
	{ vk: 0x20, canonical: "Space", obsidianKey: " " },
	{ vk: 0x0d, canonical: "Enter", obsidianKey: "Enter" },
	{ vk: 0x09, canonical: "Tab", obsidianKey: "Tab" },
	{ vk: 0x1b, canonical: "Escape", obsidianKey: "Escape" },
	{ vk: 0x08, canonical: "Backspace", obsidianKey: "Backspace" },
	{ vk: 0x2e, canonical: "Delete", obsidianKey: "Delete" },
	{ vk: 0x2d, canonical: "Insert", obsidianKey: "Insert" },
	{ vk: 0x24, canonical: "Home", obsidianKey: "Home" },
	{ vk: 0x23, canonical: "End", obsidianKey: "End" },
	{ vk: 0x21, canonical: "PageUp", obsidianKey: "PageUp" },
	{ vk: 0x22, canonical: "PageDown", obsidianKey: "PageDown" },
	{ vk: 0x26, canonical: "ArrowUp", obsidianKey: "ArrowUp" },
	{ vk: 0x28, canonical: "ArrowDown", obsidianKey: "ArrowDown" },
	{ vk: 0x25, canonical: "ArrowLeft", obsidianKey: "ArrowLeft" },
	{ vk: 0x27, canonical: "ArrowRight", obsidianKey: "ArrowRight" },
	{ vk: 0x2c, canonical: "PrintScreen", obsidianKey: "PrintScreen", isFunctionKey: true },
	{ vk: 0x13, canonical: "Pause", obsidianKey: "Pause", isFunctionKey: true },
	{ vk: 0x14, canonical: "CapsLock", obsidianKey: "CapsLock" },
	{ vk: 0x91, canonical: "ScrollLock", obsidianKey: "ScrollLock" },
	{ vk: 0xc0, canonical: "Backquote", obsidianKey: "`" },
	{ vk: 0xbd, canonical: "Minus", obsidianKey: "-" },
	{ vk: 0xbb, canonical: "Equal", obsidianKey: "=" },
	{ vk: 0xdb, canonical: "BracketLeft", obsidianKey: "[" },
	{ vk: 0xdd, canonical: "BracketRight", obsidianKey: "]" },
	{ vk: 0xdc, canonical: "Backslash", obsidianKey: "\\" },
	{ vk: 0xba, canonical: "Semicolon", obsidianKey: ";" },
	{ vk: 0xde, canonical: "Quote", obsidianKey: "'" },
	{ vk: 0xbc, canonical: "Comma", obsidianKey: "," },
	{ vk: 0xbe, canonical: "Period", obsidianKey: "." },
	{ vk: 0xbf, canonical: "Slash", obsidianKey: "/" },
	{ vk: 0x6a, canonical: "NumpadMultiply", obsidianKey: "*" },
	{ vk: 0x6b, canonical: "NumpadAdd", obsidianKey: "+" },
	{ vk: 0x6d, canonical: "NumpadSubtract", obsidianKey: "-" },
	{ vk: 0x6e, canonical: "NumpadDecimal", obsidianKey: "." },
	{ vk: 0x6f, canonical: "NumpadDivide", obsidianKey: "/" },
];

for (let code = 65; code <= 90; code++) {
	const ch = String.fromCharCode(code);
	KEY_DESCRIPTORS.push({
		vk: code,
		canonical: ch,
		obsidianKey: ch.toLowerCase(),
	});
}

for (let d = 0; d <= 9; d++) {
	const ch = String(d);
	KEY_DESCRIPTORS.push({
		vk: 0x30 + d,
		canonical: ch,
		obsidianKey: ch,
	});
	KEY_DESCRIPTORS.push({
		vk: 0x60 + d,
		canonical: `Numpad${ch}`,
		obsidianKey: ch,
	});
}

for (let f = 1; f <= 24; f++) {
	const fn = `F${f}`;
	KEY_DESCRIPTORS.push({
		vk: 0x6f + f,
		canonical: fn,
		obsidianKey: fn,
		isFunctionKey: true,
	});
}

const KEY_BY_ALIAS = new Map<string, KeyDescriptor>();
const KEY_BY_CANONICAL = new Map<string, KeyDescriptor>();

for (const desc of KEY_DESCRIPTORS) {
	KEY_BY_CANONICAL.set(desc.canonical, desc);
	KEY_BY_ALIAS.set(desc.canonical.toLowerCase(), desc);
}

const ALIAS_MAP: Record<string, string> = {
	" ": "Space",
	spacebar: "Space",
	return: "Enter",
	esc: "Escape",
	del: "Delete",
	ins: "Insert",
	pgup: "PageUp",
	pgdn: "PageDown",
	up: "ArrowUp",
	down: "ArrowDown",
	left: "ArrowLeft",
	right: "ArrowRight",
	prtsc: "PrintScreen",
	print: "PrintScreen",
	"`": "Backquote",
	tilde: "Backquote",
	"-": "Minus",
	"=": "Equal",
	plus: "Equal",
	"[": "BracketLeft",
	"]": "BracketRight",
	"\\": "Backslash",
	";": "Semicolon",
	"'": "Quote",
	",": "Comma",
	".": "Period",
	"/": "Slash",
	add: "NumpadAdd",
	subtract: "NumpadSubtract",
	multiply: "NumpadMultiply",
	divide: "NumpadDivide",
	decimal: "NumpadDecimal",
};

for (const [alias, target] of Object.entries(ALIAS_MAP)) {
	const desc = KEY_BY_CANONICAL.get(target);
	if (desc) {
		KEY_BY_ALIAS.set(alias, desc);
	}
}

function lookupKeyToken(token: string): KeyDescriptor | null {
	const lower = token.trim().toLowerCase();
	if (!lower) return null;
	if (/^key[a-z]$/.test(lower)) {
		return KEY_BY_ALIAS.get(lower.slice(3)) ?? null;
	}
	if (/^digit[0-9]$/.test(lower)) {
		return KEY_BY_ALIAS.get(lower.slice(5)) ?? null;
	}
	return KEY_BY_ALIAS.get(lower) ?? null;
}

export function parseHotkeySpec(raw: string): HotkeySpec {
	if (typeof raw !== "string") {
		return { ...INVALID_SPEC };
	}

	const trimmed = raw.trim();
	if (!trimmed) {
		return { ...INVALID_SPEC };
	}

	const parts = trimmed.split("+");
	let ctrl = false;
	let alt = false;
	let shift = false;
	let win = false;
	let mainKey: KeyDescriptor | null = null;

	for (const part of parts) {
		const token = part.trim();
		if (!token) {
			return { ...INVALID_SPEC };
		}

		const lower = token.toLowerCase();
		if (lower === "ctrl" || lower === "control" || lower === "mod" || lower === "cmdorctrl") {
			if (ctrl) return { ...INVALID_SPEC };
			ctrl = true;
			continue;
		}
		if (lower === "alt" || lower === "option") {
			if (alt) return { ...INVALID_SPEC };
			alt = true;
			continue;
		}
		if (lower === "shift") {
			if (shift) return { ...INVALID_SPEC };
			shift = true;
			continue;
		}
		if (lower === "win" || lower === "meta" || lower === "super" || lower === "cmd" || lower === "command") {
			if (win) return { ...INVALID_SPEC };
			win = true;
			continue;
		}

		if (mainKey !== null) {
			return { ...INVALID_SPEC };
		}

		const resolved = lookupKeyToken(token);
		if (!resolved) {
			return { ...INVALID_SPEC };
		}
		mainKey = resolved;
	}

	if (!mainKey || mainKey.vk === 0x1b) {
		return { ...INVALID_SPEC };
	}

	const hasModifier = ctrl || alt || shift || win;
	if (!hasModifier && !mainKey.isFunctionKey) {
		return { ...INVALID_SPEC };
	}
	if (!mainKey.isFunctionKey && shift && !ctrl && !alt && !win) {
		return { ...INVALID_SPEC };
	}

	const normalizedParts: string[] = [];
	if (ctrl) normalizedParts.push("Ctrl");
	if (alt) normalizedParts.push("Alt");
	if (shift) normalizedParts.push("Shift");
	if (win) normalizedParts.push("Win");
	normalizedParts.push(mainKey.canonical);

	return {
		valid: true,
		normalized: normalizedParts.join("+"),
		ctrl,
		alt,
		shift,
		win,
		vk: mainKey.vk,
		keyName: mainKey.canonical,
	};
}

export function hotkeysShareChord(
	a:
		| { valid: boolean; ctrl: boolean; alt: boolean; shift: boolean; win: boolean; vk: number }
		| null
		| undefined,
	b:
		| { valid: boolean; ctrl: boolean; alt: boolean; shift: boolean; win: boolean; vk: number }
		| null
		| undefined,
): boolean {
	if (!a?.valid || !b?.valid || a.vk <= 0 || b.vk <= 0) return false;
	return (
		a.vk === b.vk &&
		Boolean(a.ctrl) === Boolean(b.ctrl) &&
		Boolean(a.alt) === Boolean(b.alt) &&
		Boolean(a.shift) === Boolean(b.shift) &&
		Boolean(a.win) === Boolean(b.win)
	);
}

export function toObsidianHotkey(
	spec: HotkeySpec,
): { modifiers: ObsidianModifier[]; key: string } | null {
	if (!spec || !spec.valid || !spec.keyName) {
		return null;
	}

	const desc = KEY_BY_CANONICAL.get(spec.keyName) ?? lookupKeyToken(spec.keyName);
	if (!desc) {
		return null;
	}

	const modifiers: ObsidianModifier[] = [];
	if (spec.ctrl) modifiers.push("Ctrl");
	if (spec.alt) modifiers.push("Alt");
	if (spec.shift) modifiers.push("Shift");
	if (spec.win) modifiers.push("Meta");

	return {
		modifiers,
		key: desc.obsidianKey,
	};
}

const PURE_MODIFIER_KEYS = new Set([
	"control",
	"shift",
	"alt",
	"altgraph",
	"meta",
	"os",
	"win",
	"super",
]);

export function formatKeyboardEventToHotkey(ev: KeyboardEvent): string | null {
	if (!ev || ev.isComposing) {
		return null;
	}

	const keyLower = typeof ev.key === "string" ? ev.key.toLowerCase() : "";
	if (!keyLower || PURE_MODIFIER_KEYS.has(keyLower) || keyLower === "dead" || keyLower === "unidentified") {
		return null;
	}

	let desc: KeyDescriptor | null = null;
	if (typeof ev.code === "string" && ev.code) {
		desc = lookupKeyToken(ev.code);
	}
	if (!desc && typeof ev.key === "string" && ev.key) {
		desc = lookupKeyToken(ev.key === "+" ? "Equal" : ev.key);
	}
	if (!desc) {
		return null;
	}

	const parts: string[] = [];
	if (ev.ctrlKey) parts.push("Ctrl");
	if (ev.altKey) parts.push("Alt");
	if (ev.shiftKey) parts.push("Shift");
	if (ev.metaKey) parts.push("Win");
	parts.push(desc.canonical);

	const parsed = parseHotkeySpec(parts.join("+"));
	return parsed.valid ? parsed.normalized : null;
}
