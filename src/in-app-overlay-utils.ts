import {
	clampScale,
	MAX_FONT_SCALE,
	MAX_TOOLBAR_SCALE,
	MAX_VISIBLE_TOOLBAR_BUTTONS,
	MIN_FONT_SCALE,
	MIN_TOOLBAR_SCALE,
	normalizeHexColor,
	normalizeToolbarHoverMap,
	normalizeToolbarOrder,
} from "./policy.ts";
import { resolveActiveSkinPreset } from "./skins.ts";
import type { CardActionMode, SelectionAssistantSettings, ToolbarButtonId } from "./types.ts";

export interface AnchorBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface SizeBox {
	width: number;
	height: number;
}

export interface Point2D {
	x: number;
	y: number;
}

export type InAppSpeechTarget = "selection" | "source" | "translation";

export type BuiltInToolbarButtonId = Exclude<ToolbarButtonId, "screenshot" | "screenshot_translate">;

export type InAppCardErrorAction = "retry" | "open_settings" | "none";

export type InAppSettingsTabTarget = "translation" | "screenshot";

export interface ImageScaleDimensions {
	width: number;
	height: number;
	scaled: boolean;
}

export interface ToolbarButtonMeta {
	icon: string;
	label: string;
	ariaLabel: string;
}

export type InlineSegment = {
	kind: "text" | "bold" | "code";
	text: string;
};

export type MarkdownBlock = {
	kind: "paragraph" | "heading" | "bullet" | "sub-bullet" | "blank";
	segments: InlineSegment[];
};

export const BUILTIN_TOOLBAR_META: Record<BuiltInToolbarButtonId, ToolbarButtonMeta> = {
	translate: { icon: "译", label: "翻译", ariaLabel: "翻译选中文本" },
	copy: { icon: "⎘", label: "复制", ariaLabel: "复制选中文本" },
	explain: { icon: "？", label: "解释", ariaLabel: "解释选中文本" },
	speak: { icon: "♪", label: "朗读", ariaLabel: "朗读选中文本" },
	summary: { icon: "≡", label: "总结", ariaLabel: "总结选中文本" },
	optimize_prompt: { icon: "✦", label: "优化", ariaLabel: "优化提示词" },
};

const EDGE_MARGIN = 10;
const ANCHOR_GAP = 10;
const HOVER_EDGE_MARGIN = 6;
const HOVER_ANCHOR_GAP = 4;

const SPEECH_LANG_MAP: Record<string, string> = {
	"zh-hans": "zh-CN",
	"zh-cn": "zh-CN",
	"zh-sg": "zh-CN",
	zh: "zh-CN",
	"zh-hant": "zh-TW",
	"zh-tw": "zh-TW",
	"zh-hk": "zh-HK",
	"zh-mo": "zh-HK",
	en: "en-US",
	ja: "ja-JP",
	ko: "ko-KR",
	fr: "fr-FR",
	de: "de-DE",
	es: "es-ES",
	pt: "pt-BR",
	it: "it-IT",
	ru: "ru-RU",
	ar: "ar-SA",
};

export const IN_APP_EXCLUDED_BUTTONS: ReadonlySet<string> = new Set([
	"screenshot",
	"screenshot_translate",
]);

export const SELECT_ALL_PRIMARY_BUTTONS: readonly BuiltInToolbarButtonId[] = ["translate", "optimize_prompt"];
export const MAX_SELECT_ALL_VISIBLE_BUTTONS = 2;

const PURE_MODIFIER_KEYS: ReadonlySet<string> = new Set([
	"Control",
	"Shift",
	"Alt",
	"Meta",
	"CapsLock",
	"NumLock",
	"ScrollLock",
	"Fn",
]);

/**
 * Returns whether a keyboard event key represents a standalone modifier/lock key.
 */
export function isPureModifierKey(key: string): boolean {
	return PURE_MODIFIER_KEYS.has(key);
}

/**
 * Detects a clean Ctrl+A (Windows/Linux) or Cmd+A (macOS) select-all shortcut without extra modifiers,
 * key repeat, or active IME composition.
 */
export function isSelectAllKeyEvent(
	ev: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "repeat" | "isComposing">,
	isMac: boolean,
): boolean {
	if (ev.isComposing || ev.repeat || ev.altKey || ev.shiftKey) return false;
	const hasPrimaryMod = isMac ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey;
	if (!hasPrimaryMod) return false;
	return ev.code === "KeyA" || (typeof ev.key === "string" && ev.key.toLowerCase() === "a");
}

/**
 * Type guard checking whether a toolbar button ID is supported in Built-in Mode
 * (excludes Windows-companion-only capture actions such as "screenshot" and "screenshot_translate").
 */
export function isInAppToolbarButton(id: string): id is BuiltInToolbarButtonId {
	return !IN_APP_EXCLUDED_BUTTONS.has(id) && Object.prototype.hasOwnProperty.call(BUILTIN_TOOLBAR_META, id);
}

/**
 * Returns the normalized, deduplicated toolbar button order for the cross-platform
 * in-app overlay, filtering out Windows-companion-only actions ("screenshot", "screenshot_translate").
 */
export function getBuiltInToolbarButtons(order: readonly ToolbarButtonId[]): ToolbarButtonId[] {
	return normalizeToolbarOrder(order).filter((id) => isInAppToolbarButton(id));
}

/**
 * Returns the built-in toolbar button order for `select_all` (Ctrl+A / Cmd+A) triggers,
 * always placing `translate` and `optimize_prompt` first and preserving remaining order in overflow.
 */
export function getSelectAllBuiltInToolbarButtons(order: readonly ToolbarButtonId[]): ToolbarButtonId[] {
	const base = getBuiltInToolbarButtons(order);
	const pinnedSet = new Set<ToolbarButtonId>(SELECT_ALL_PRIMARY_BUTTONS);
	return [...SELECT_ALL_PRIMARY_BUTTONS, ...base.filter((id) => !pinnedSet.has(id))];
}

/**
 * Downscales image dimensions so the longest edge is `<= maxEdge` while preserving aspect ratio.
 * Never upscales smaller images and clamps degenerate inputs safely to at least `1x1`.
 */
export function computeImageScaleDimensions(width: number, height: number, maxEdge: number): ImageScaleDimensions {
	const safeW = Number.isFinite(width) && width > 0 ? Math.max(1, Math.round(width)) : 1;
	const safeH = Number.isFinite(height) && height > 0 ? Math.max(1, Math.round(height)) : 1;
	const safeMax = Number.isFinite(maxEdge) && maxEdge >= 1 ? Math.floor(maxEdge) : 1;

	const longest = Math.max(safeW, safeH);
	if (longest <= safeMax) {
		return { width: safeW, height: safeH, scaled: false };
	}

	const scale = safeMax / longest;
	const scaledW = Math.max(1, Math.min(safeMax, Math.round(safeW * scale)));
	const scaledH = Math.max(1, Math.min(safeMax, Math.round(safeH * scale)));
	return { width: scaledW, height: scaledH, scaled: true };
}

/**
 * Splits toolbar buttons into directly visible primary buttons and collapsed overflow buttons.
 */
export function splitCollapsibleButtons(
	buttons: readonly ToolbarButtonId[],
	maxVisible = MAX_VISIBLE_TOOLBAR_BUTTONS,
): { primary: ToolbarButtonId[]; overflow: ToolbarButtonId[] } {
	const limit = Number.isFinite(maxVisible) ? Math.max(0, Math.floor(maxVisible)) : MAX_VISIBLE_TOOLBAR_BUTTONS;
	if (buttons.length <= limit) {
		return { primary: [...buttons], overflow: [] };
	}
	return {
		primary: buttons.slice(0, limit),
		overflow: buttons.slice(limit),
	};
}

function finiteOr(value: number, fallback = 0): number {
	return Number.isFinite(value) ? value : fallback;
}

/**
 * Clamps a floating overlay's top-left viewport coordinates near an anchor rectangle,
 * flipping above/below when the preferred side lacks room and never overflowing the viewport.
 */
export function clampOverlayPosition(
	anchor: AnchorBox,
	overlaySize: SizeBox,
	viewport: SizeBox,
	preferAbove: boolean,
): Point2D {
	const vw = Math.max(0, finiteOr(viewport.width));
	const vh = Math.max(0, finiteOr(viewport.height));
	const ow = Math.max(0, finiteOr(overlaySize.width));
	const oh = Math.max(0, finiteOr(overlaySize.height));

	const aLeft = finiteOr(anchor.left);
	const aRight = finiteOr(anchor.right, aLeft);
	const aTop = finiteOr(anchor.top);
	const aBottom = finiteOr(anchor.bottom, aTop);

	const maxX = Math.max(EDGE_MARGIN, vw - ow - EDGE_MARGIN);
	const rawX = (aLeft + aRight) / 2 - ow / 2;
	const x = Math.round(Math.max(EDGE_MARGIN, Math.min(maxX, rawX)));

	const aboveY = aTop - oh - ANCHOR_GAP;
	const belowY = aBottom + ANCHOR_GAP;
	const fitsAbove = aboveY >= EDGE_MARGIN;
	const fitsBelow = belowY + oh <= vh - EDGE_MARGIN;

	let rawY: number;
	if (preferAbove) {
		if (fitsAbove) {
			rawY = aboveY;
		} else if (fitsBelow) {
			rawY = belowY;
		} else {
			const spaceAbove = aTop - EDGE_MARGIN;
			const spaceBelow = vh - EDGE_MARGIN - aBottom;
			rawY = spaceAbove >= spaceBelow ? aboveY : belowY;
		}
	} else {
		if (fitsBelow) {
			rawY = belowY;
		} else if (fitsAbove) {
			rawY = aboveY;
		} else {
			const spaceBelow = vh - EDGE_MARGIN - aBottom;
			const spaceAbove = aTop - EDGE_MARGIN;
			rawY = spaceBelow >= spaceAbove ? belowY : aboveY;
		}
	}

	const maxY = Math.max(EDGE_MARGIN, vh - oh - EDGE_MARGIN);
	const y = Math.round(Math.max(EDGE_MARGIN, Math.min(maxY, rawY)));
	return { x, y };
}

/**
 * Clamps a free-dragged overlay position within viewport bounds with a small margin.
 */
export function clampDraggedPosition(x: number, y: number, overlaySize: SizeBox, viewport: SizeBox): Point2D {
	const margin = 6;
	const vw = Math.max(0, finiteOr(viewport.width));
	const vh = Math.max(0, finiteOr(viewport.height));
	const ow = Math.max(0, finiteOr(overlaySize.width));
	const oh = Math.max(0, finiteOr(overlaySize.height));
	const maxX = Math.max(margin, vw - ow - margin);
	const maxY = Math.max(margin, vh - oh - margin);
	return {
		x: Math.round(Math.max(margin, Math.min(maxX, finiteOr(x, margin)))),
		y: Math.round(Math.max(margin, Math.min(maxY, finiteOr(y, margin)))),
	};
}

/**
 * Resolves the built-in hover sub-action for a primary toolbar button, filtering out
 * disabled hover mode, self-pairings, and Windows-companion-only actions ("screenshot", "screenshot_translate").
 */
export function resolveBuiltInHoverSubAction(
	hostId: BuiltInToolbarButtonId,
	settings: Pick<SelectionAssistantSettings, "toolbarHoverEnabled" | "toolbarHoverMap">,
): BuiltInToolbarButtonId | null {
	if (!settings.toolbarHoverEnabled) return null;
	const normalized = normalizeToolbarHoverMap(settings.toolbarHoverMap);
	const subId = normalized[hostId];
	if (!subId || subId === hostId || !isInAppToolbarButton(subId)) return null;
	return subId;
}

/**
 * Positions the 90%-size hover sub-action pill centered horizontally on `hostRect`,
 * preferring 4px above and flipping 4px below if top margin (<6px) is insufficient.
 */
export function clampHoverPillPosition(hostRect: AnchorBox, hoverSize: SizeBox, viewport: SizeBox): Point2D {
	const vw = Math.max(0, finiteOr(viewport.width));
	const vh = Math.max(0, finiteOr(viewport.height));
	const hw = Math.max(0, finiteOr(hoverSize.width));
	const hh = Math.max(0, finiteOr(hoverSize.height));

	const hLeft = finiteOr(hostRect.left);
	const hRight = finiteOr(hostRect.right, hLeft);
	const hTop = finiteOr(hostRect.top);
	const hBottom = finiteOr(hostRect.bottom, hTop);

	const maxX = Math.max(HOVER_EDGE_MARGIN, vw - hw - HOVER_EDGE_MARGIN);
	const rawX = (hLeft + hRight) / 2 - hw / 2;
	const x = Math.round(Math.max(HOVER_EDGE_MARGIN, Math.min(maxX, rawX)));

	const aboveY = hTop - hh - HOVER_ANCHOR_GAP;
	const belowY = hBottom + HOVER_ANCHOR_GAP;
	const rawY = aboveY >= HOVER_EDGE_MARGIN ? aboveY : belowY;

	const maxY = Math.max(HOVER_EDGE_MARGIN, vh - hh - HOVER_EDGE_MARGIN);
	const y = Math.round(Math.max(HOVER_EDGE_MARGIN, Math.min(maxY, rawY)));
	return { x, y };
}

function pushInlineSegment(out: InlineSegment[], kind: InlineSegment["kind"], text: string): void {
	if (!text) return;
	const prev = out[out.length - 1];
	if (prev && prev.kind === "text" && kind === "text") {
		prev.text += text;
		return;
	}
	out.push({ kind, text });
}

function appendBoldSegmentsWithInlineCode(out: InlineSegment[], inner: string): void {
	let plainStart = 0;
	let i = 0;
	while (i < inner.length) {
		if (inner[i] === "`") {
			const close = inner.indexOf("`", i + 1);
			if (close > i + 1) {
				if (i > plainStart) {
					pushInlineSegment(out, "bold", inner.slice(plainStart, i));
				}
				pushInlineSegment(out, "code", inner.slice(i + 1, close));
				i = close + 1;
				plainStart = i;
				continue;
			}
		}
		i += 1;
	}
	if (plainStart < inner.length) {
		pushInlineSegment(out, "bold", inner.slice(plainStart));
	}
}

/**
 * Parses inline `**bold**` and `` `code` `` spans cleanly without HTML interpolation,
 * preserving any unmatched delimiters literally as `"text"` segments.
 */
export function parseInlineMarkdown(line: string): InlineSegment[] {
	if (!line) return [];
	const out: InlineSegment[] = [];
	let plainStart = 0;
	let i = 0;
	const len = line.length;

	while (i < len) {
		if (line[i] === "*" && i + 1 < len && line[i + 1] === "*") {
			const close = line.indexOf("**", i + 2);
			if (close > i + 2) {
				if (i > plainStart) {
					pushInlineSegment(out, "text", line.slice(plainStart, i));
				}
				appendBoldSegmentsWithInlineCode(out, line.slice(i + 2, close));
				i = close + 2;
				plainStart = i;
				continue;
			}
		} else if (line[i] === "`") {
			const close = line.indexOf("`", i + 1);
			if (close > i + 1) {
				if (i > plainStart) {
					pushInlineSegment(out, "text", line.slice(plainStart, i));
				}
				pushInlineSegment(out, "code", line.slice(i + 1, close));
				i = close + 1;
				plainStart = i;
				continue;
			}
		}
		i += 1;
	}

	if (plainStart < len) {
		pushInlineSegment(out, "text", line.slice(plainStart));
	}
	return out;
}

/**
 * Splits a Markdown response into structured blocks (headings, bullets, nested sub-bullets,
 * paragraphs, and blank lines) with parsed inline segments for safe DOM rendering.
 */
export function parseMarkdownCardBlocks(markdown: string): MarkdownBlock[] {
	if (!markdown) return [];
	const lines = markdown.split(/\r?\n/);
	const blocks: MarkdownBlock[] = [];

	for (const line of lines) {
		if (line.trim().length === 0) {
			blocks.push({ kind: "blank", segments: [] });
			continue;
		}

		const subBulletMatch = /^(?:\t| {2,}| \t)[-*][ \t]+(.*)$/.exec(line);
		if (subBulletMatch) {
			blocks.push({ kind: "sub-bullet", segments: parseInlineMarkdown(subBulletMatch[1]) });
			continue;
		}

		const bulletMatch = /^ ?[-*][ \t]+(.*)$/.exec(line);
		if (bulletMatch) {
			blocks.push({ kind: "bullet", segments: parseInlineMarkdown(bulletMatch[1]) });
			continue;
		}

		const headingMatch = /^[ \t]*#{1,6}[ \t]+(.*)$/.exec(line);
		if (headingMatch) {
			blocks.push({ kind: "heading", segments: parseInlineMarkdown(headingMatch[1].trimStart()) });
			continue;
		}

		blocks.push({ kind: "paragraph", segments: parseInlineMarkdown(line) });
	}

	return blocks;
}

/**
 * Strips lightweight Markdown syntax (`# `, `- `, `* `, `**`, `` ` ``) and collapses
 * excessive blank lines so Web Speech API never reads raw Markdown punctuation aloud.
 */
export function stripMarkdownForSpeech(markdown: string): string {
	if (!markdown) return "";
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const out: string[] = [];
	let prevBlank = false;

	for (const rawLine of lines) {
		const trimmedStart = rawLine.replace(/^[ \t]+/, "");
		if (trimmedStart.trim().length === 0) {
			if (out.length > 0 && !prevBlank) {
				out.push("");
				prevBlank = true;
			}
			continue;
		}

		let content = trimmedStart;
		const headingMatch = /^#{1,6}[ \t]+(.*)$/.exec(content);
		if (headingMatch) {
			content = headingMatch[1];
		} else {
			const bulletMatch = /^[-*•◦][ \t]+(.*)$/.exec(content);
			if (bulletMatch) {
				content = bulletMatch[1];
			}
		}

		const cleaned = content.replace(/\*\*/g, "").replace(/`/g, "").trim();
		if (cleaned.length > 0) {
			out.push(cleaned);
			prevBlank = false;
		}
	}

	while (out.length > 0 && out[out.length - 1] === "") {
		out.pop();
	}
	return out.join("\n").trim();
}

/**
 * Maps settings TTS rate (-5..+5) to Web Speech API utterance.rate (0.5..1.5), clamped.
 */
export function mapTtsRateToSpeechRate(rate: number): number {
	if (!Number.isFinite(rate)) return 1;
	const clamped = Math.max(-5, Math.min(5, rate));
	return Math.round((1 + clamped * 0.1) * 100) / 100;
}

/**
 * Maps settings TTS volume (0..100) to Web Speech API utterance.volume (0..1), clamped.
 */
export function mapTtsVolumeToSpeechVolume(vol: number): number {
	if (!Number.isFinite(vol)) return 1;
	const clamped = Math.max(0, Math.min(100, vol));
	return Math.round((clamped / 100) * 1000) / 1000;
}

/**
 * Converts an internal language code or BCP-47 hint into a Web Speech API language tag.
 */
export function pickWebSpeechLang(detectedLang: string | null): string {
	if (!detectedLang) return "";
	const normalized = detectedLang.trim().replace(/_/g, "-");
	if (!normalized) return "";
	const lower = normalized.toLowerCase();
	const mapped = SPEECH_LANG_MAP[lower];
	if (mapped) return mapped;

	const regionMatch = /^([a-z]{2,3})-([a-z]{2})$/i.exec(normalized);
	if (regionMatch) {
		return `${regionMatch[1].toLowerCase()}-${regionMatch[2].toUpperCase()}`;
	}
	const primary = lower.split("-")[0];
	return SPEECH_LANG_MAP[primary] ?? normalized;
}

/**
 * Resolves the localized header title for a streaming AI card mode.
 */
export function getCardModeTitle(mode: CardActionMode): string {
	switch (mode) {
		case "translate":
			return "划词翻译";
		case "explain":
			return "划词解释";
		case "summary":
			return "划词总结";
		case "optimize_prompt":
			return "提示词优化";
	}
}

/**
 * Resolves the localized result noun for the card's bottom-right speech menu.
 */
export function getCardResultNoun(mode: CardActionMode): string {
	switch (mode) {
		case "translate":
			return "译文";
		case "explain":
			return "解释";
		case "summary":
			return "总结";
		case "optimize_prompt":
			return "结果";
	}
}

/**
 * Builds the CSS custom property map passed to Obsidian's `setCssProps(...)`
 * for the floating toolbar pill and streaming AI result card.
 */
export function resolveInAppSkinCssVars(
	settings: Pick<
		SelectionAssistantSettings,
		| "skinCategory"
		| "eastSkinId"
		| "westSkinId"
		| "toolbarScale"
		| "translationFontScale"
		| "toolbarFontBold"
		| "toolbarTextColor"
	>,
	isDarkTheme: boolean,
): Record<string, string> {
	const pillScale = clampScale(settings.toolbarScale, MIN_TOOLBAR_SCALE, MAX_TOOLBAR_SCALE, 100) / 100;
	const cardFontScale = clampScale(settings.translationFontScale, MIN_FONT_SCALE, MAX_FONT_SCALE, 100) / 100;
	const customText = normalizeHexColor(settings.toolbarTextColor);
	const preset = resolveActiveSkinPreset(settings.skinCategory, settings.eastSkinId, settings.westSkinId);

	const baseScaleVars: Record<string, string> = {
		"--sa-pill-scale": pillScale.toFixed(2),
		"--sa-card-font-scale": cardFontScale.toFixed(2),
		"--sa-pill-font-weight": settings.toolbarFontBold ? "600" : "400",
	};

	if (preset) {
		const c = preset.colors;
		return {
			...baseScaleVars,
			"--sa-bg": c.surfaceTop,
			"--sa-bg-bottom": c.surfaceBottom,
			"--sa-surface": c.surface,
			"--sa-surface-alt": c.surfaceAlt,
			"--sa-border": c.border,
			"--sa-divider": c.divider,
			"--sa-highlight-top": c.highlightTop,
			"--sa-hover-bg": c.hoverBg,
			"--sa-accent": c.accentBg,
			"--sa-accent-hover": c.accentHoverBg,
			"--sa-accent-text": c.accentText,
			"--sa-danger-bg": c.dangerBg,
			"--sa-danger-text": c.dangerText,
			"--sa-text": customText || c.textPrimary,
			"--sa-text-muted": c.textMuted,
		};
	}

	return {
		...baseScaleVars,
		"--sa-bg": isDarkTheme ? "var(--background-secondary, #23262d)" : "var(--background-primary, #ffffff)",
		"--sa-bg-bottom": isDarkTheme ? "var(--background-primary, #1b1e24)" : "var(--background-secondary, #f4f6f8)",
		"--sa-surface": "var(--background-primary)",
		"--sa-surface-alt": "var(--background-secondary)",
		"--sa-border": "var(--background-modifier-border)",
		"--sa-divider": "var(--background-modifier-border)",
		"--sa-highlight-top": isDarkTheme ? "rgba(255, 255, 255, 0.08)" : "rgba(255, 255, 255, 0.85)",
		"--sa-hover-bg": "var(--background-modifier-hover)",
		"--sa-accent": "var(--interactive-accent)",
		"--sa-accent-hover": "var(--interactive-accent-hover, var(--interactive-accent))",
		"--sa-accent-text": "var(--text-on-accent)",
		"--sa-danger-bg": "var(--text-error, #dc2626)",
		"--sa-danger-text": "#ffffff",
		"--sa-text": customText || "var(--text-normal)",
		"--sa-text-muted": "var(--text-muted)",
	};
}
