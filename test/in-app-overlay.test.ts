import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import {
	BUILTIN_TOOLBAR_META,
	IN_APP_EXCLUDED_BUTTONS,
	MAX_SELECT_ALL_VISIBLE_BUTTONS,
	SELECT_ALL_PRIMARY_BUTTONS,
	clampDraggedPosition,
	clampHoverPillPosition,
	clampOverlayPosition,
	computeImageScaleDimensions,
	getBuiltInToolbarButtons,
	getCardModeTitle,
	getCardResultNoun,
	getSelectAllBuiltInToolbarButtons,
	isInAppToolbarButton,
	isPureModifierKey,
	isSelectAllKeyEvent,
	mapTtsRateToSpeechRate,
	mapTtsVolumeToSpeechVolume,
	parseInlineMarkdown,
	parseMarkdownCardBlocks,
	pickWebSpeechLang,
	resolveBuiltInHoverSubAction,
	resolveInAppSkinCssVars,
	splitCollapsibleButtons,
	stripMarkdownForSpeech,
	type BuiltInToolbarButtonId,
} from "../src/in-app-overlay-utils.ts";
import { readAndEncodeClipboardImage } from "../src/clipboard-image.ts";
import { DEFAULT_SETTINGS } from "../src/policy.ts";
import { EAST_SOLAR_TERM_SKINS, WEST_HOLIDAY_SKINS } from "../src/skins.ts";
import type { ToolbarButtonId } from "../src/types.ts";

describe("in-app overlay toolbar button normalization and collapsing", () => {
	it("filters out screenshot and screenshot_translate while preserving normalized order and deduplicating", () => {
		const order = [
			"copy",
			"screenshot",
			"screenshot_translate",
			"translate",
			"copy",
			"speak",
		] as ToolbarButtonId[];
		const result = getBuiltInToolbarButtons(order);

		assert.deepEqual(result, ["copy", "translate", "speak", "explain", "summary", "optimize_prompt"]);
		assert.equal(result.includes("screenshot"), false);
		assert.equal(result.includes("screenshot_translate" as ToolbarButtonId), false);
		assert.equal(new Set(result).size, result.length);

		assert.equal(IN_APP_EXCLUDED_BUTTONS.has("screenshot"), true);
		assert.equal(IN_APP_EXCLUDED_BUTTONS.has("screenshot_translate"), true);
		assert.equal(isInAppToolbarButton("screenshot"), false);
		assert.equal(isInAppToolbarButton("screenshot_translate"), false);
		assert.equal(isInAppToolbarButton("translate"), true);
		assert.equal(isInAppToolbarButton("unknown_btn"), false);
	});

	it("backfills all 6 built-in buttons and provides metadata for each", () => {
		const buttons = getBuiltInToolbarButtons([]);
		assert.deepEqual(buttons, ["translate", "copy", "explain", "speak", "summary", "optimize_prompt"]);
		assert.equal(buttons.length, 6);
		assert.deepEqual(BUILTIN_TOOLBAR_META.explain, {
			icon: "？",
			label: "解释",
			ariaLabel: "解释选中文本",
		});

		for (const id of buttons) {
			const meta = BUILTIN_TOOLBAR_META[id as BuiltInToolbarButtonId];
			assert.ok(meta, `missing toolbar metadata for ${id}`);
			assert.ok(meta.icon.length > 0);
			assert.ok(meta.label.length > 0);
			assert.ok(meta.ariaLabel.length > 0);
		}
	});

	it("splits 6 built-in buttons into primary (default max 4) and overflow", () => {
		const buttons = getBuiltInToolbarButtons(DEFAULT_SETTINGS.toolbarOrder);
		const split = splitCollapsibleButtons(buttons);
		assert.deepEqual(split.primary, ["translate", "copy", "explain", "speak"]);
		assert.deepEqual(split.overflow, ["summary", "optimize_prompt"]);

		const noOverflow = splitCollapsibleButtons(["translate", "copy"], 4);
		assert.deepEqual(noOverflow.primary, ["translate", "copy"]);
		assert.deepEqual(noOverflow.overflow, []);

		const customLimit = splitCollapsibleButtons(buttons, 2);
		assert.deepEqual(customLimit.primary, ["translate", "copy"]);
		assert.deepEqual(customLimit.overflow, ["explain", "speak", "summary", "optimize_prompt"]);

		const zeroLimit = splitCollapsibleButtons(buttons, 0);
		assert.deepEqual(zeroLimit.primary, []);
		assert.deepEqual(zeroLimit.overflow, buttons);
	});
});

describe("in-app overlay viewport positioning and clamping", () => {
	const viewport = { width: 1200, height: 800 };

	it("places overlay centered above anchor when preferAbove is true and space allows", () => {
		const pos = clampOverlayPosition(
			{ left: 500, top: 300, right: 600, bottom: 324 },
			{ width: 240, height: 36 },
			viewport,
			true,
		);
		assert.equal(pos.x, 430);
		assert.equal(pos.y, 254);
	});

	it("flips below anchor when preferAbove is true but top edge lacks space", () => {
		const pos = clampOverlayPosition(
			{ left: 500, top: 18, right: 600, bottom: 38 },
			{ width: 240, height: 36 },
			viewport,
			true,
		);
		assert.equal(pos.x, 430);
		assert.equal(pos.y, 48);
	});

	it("places below anchor when preferAbove is false and flips above near bottom edge", () => {
		const below = clampOverlayPosition(
			{ left: 400, top: 200, right: 500, bottom: 224 },
			{ width: 380, height: 220 },
			viewport,
			false,
		);
		assert.equal(below.y, 234);

		const flippedAbove = clampOverlayPosition(
			{ left: 400, top: 680, right: 500, bottom: 704 },
			{ width: 380, height: 220 },
			viewport,
			false,
		);
		assert.equal(flippedAbove.y, 450);
	});

	it("clamps horizontally at left and right viewport edges and handles oversized overlays", () => {
		const nearLeft = clampOverlayPosition(
			{ left: 0, top: 200, right: 20, bottom: 220 },
			{ width: 300, height: 40 },
			viewport,
			true,
		);
		assert.equal(nearLeft.x, 10);

		const nearRight = clampOverlayPosition(
			{ left: 1160, top: 200, right: 1195, bottom: 220 },
			{ width: 300, height: 40 },
			viewport,
			true,
		);
		assert.equal(nearRight.x, 890);

		const oversized = clampOverlayPosition(
			{ left: 100, top: 100, right: 150, bottom: 120 },
			{ width: 600, height: 500 },
			{ width: 320, height: 240 },
			false,
		);
		assert.equal(oversized.x, 10);
		assert.equal(oversized.y, 10);
	});

	it("clamps dragged coordinates cleanly inside viewport margins", () => {
		assert.deepEqual(
			clampDraggedPosition(-80, -40, { width: 260, height: 36 }, viewport),
			{ x: 6, y: 6 },
		);
		assert.deepEqual(
			clampDraggedPosition(2000, 1200, { width: 260, height: 36 }, viewport),
			{ x: 934, y: 758 },
		);
	});
});

describe("Web Speech API parameter mapping helpers", () => {
	it("maps TTS rate (-5..+5) to speech rate (0.5..1.5) with clamping", () => {
		assert.equal(mapTtsRateToSpeechRate(-5), 0.5);
		assert.equal(mapTtsRateToSpeechRate(-2), 0.8);
		assert.equal(mapTtsRateToSpeechRate(0), 1);
		assert.equal(mapTtsRateToSpeechRate(3), 1.3);
		assert.equal(mapTtsRateToSpeechRate(5), 1.5);
		assert.equal(mapTtsRateToSpeechRate(-99), 0.5);
		assert.equal(mapTtsRateToSpeechRate(99), 1.5);
		assert.equal(mapTtsRateToSpeechRate(Number.NaN), 1);
	});

	it("maps TTS volume (0..100) to speech volume (0..1) with clamping", () => {
		assert.equal(mapTtsVolumeToSpeechVolume(0), 0);
		assert.equal(mapTtsVolumeToSpeechVolume(50), 0.5);
		assert.equal(mapTtsVolumeToSpeechVolume(100), 1);
		assert.equal(mapTtsVolumeToSpeechVolume(-15), 0);
		assert.equal(mapTtsVolumeToSpeechVolume(200), 1);
		assert.equal(mapTtsVolumeToSpeechVolume(Number.POSITIVE_INFINITY), 1);
	});

	it("maps internal language codes and BCP-47 hints to Web Speech tags", () => {
		assert.equal(pickWebSpeechLang("zh-Hans"), "zh-CN");
		assert.equal(pickWebSpeechLang("zh-Hant"), "zh-TW");
		assert.equal(pickWebSpeechLang("zh_hk"), "zh-HK");
		assert.equal(pickWebSpeechLang("ja"), "ja-JP");
		assert.equal(pickWebSpeechLang("ko"), "ko-KR");
		assert.equal(pickWebSpeechLang("en"), "en-US");
		assert.equal(pickWebSpeechLang("fr"), "fr-FR");
		assert.equal(pickWebSpeechLang("de"), "de-DE");
		assert.equal(pickWebSpeechLang("es"), "es-ES");
		assert.equal(pickWebSpeechLang("pt"), "pt-BR");
		assert.equal(pickWebSpeechLang("it"), "it-IT");
		assert.equal(pickWebSpeechLang("ru"), "ru-RU");
		assert.equal(pickWebSpeechLang("ar"), "ar-SA");
		assert.equal(pickWebSpeechLang("en_gb"), "en-GB");
		assert.equal(pickWebSpeechLang(null), "");
		assert.equal(pickWebSpeechLang("   "), "");
	});
});

describe("in-app overlay mode titles and skin CSS variable resolution", () => {
	it("returns localized titles and result nouns for all card action modes", () => {
		assert.equal(getCardModeTitle("translate"), "划词翻译");
		assert.equal(getCardModeTitle("explain"), "划词解释");
		assert.equal(getCardModeTitle("summary"), "划词总结");
		assert.equal(getCardModeTitle("optimize_prompt"), "提示词优化");

		assert.equal(getCardResultNoun("translate"), "译文");
		assert.equal(getCardResultNoun("explain"), "解释");
		assert.equal(getCardResultNoun("summary"), "总结");
		assert.equal(getCardResultNoun("optimize_prompt"), "结果");
	});

	it("resolves Obsidian theme variables for default skin and respects scale/weight/color", () => {
		const vars = resolveInAppSkinCssVars(
			{
				...DEFAULT_SETTINGS,
				skinCategory: "default",
				toolbarScale: 120,
				translationFontScale: 135,
				toolbarFontBold: false,
				toolbarTextColor: "#336699",
			},
			true,
		);
		assert.equal(vars["--sa-pill-scale"], "1.20");
		assert.equal(vars["--sa-card-font-scale"], "1.35");
		assert.equal(vars["--sa-pill-font-weight"], "400");
		assert.equal(vars["--sa-text"], "#336699");
		assert.match(vars["--sa-border"], /^var\(--/);
		assert.match(vars["--sa-accent"], /^var\(--/);
	});

	it("resolves East Solar Term and West Holiday skin color tokens cleanly", () => {
		const eastPreset = EAST_SOLAR_TERM_SKINS.find((s) => s.id === "qingming");
		assert.ok(eastPreset);
		const eastVars = resolveInAppSkinCssVars(
			{
				...DEFAULT_SETTINGS,
				skinCategory: "east",
				eastSkinId: "qingming",
				toolbarTextColor: "",
			},
			false,
		);
		assert.equal(eastVars["--sa-bg"], eastPreset.colors.surfaceTop);
		assert.equal(eastVars["--sa-bg-bottom"], eastPreset.colors.surfaceBottom);
		assert.equal(eastVars["--sa-border"], eastPreset.colors.border);
		assert.equal(eastVars["--sa-accent"], eastPreset.colors.accentBg);
		assert.equal(eastVars["--sa-text"], eastPreset.colors.textPrimary);
		assert.equal(eastVars["--sa-text-muted"], eastPreset.colors.textMuted);

		const westPreset = WEST_HOLIDAY_SKINS.find((s) => s.id === "halloween");
		assert.ok(westPreset);
		const westVars = resolveInAppSkinCssVars(
			{
				...DEFAULT_SETTINGS,
				skinCategory: "west",
				westSkinId: "halloween",
				toolbarTextColor: "not-a-color",
			},
			true,
		);
		assert.equal(westVars["--sa-bg"], westPreset.colors.surfaceTop);
		assert.equal(westVars["--sa-accent"], westPreset.colors.accentBg);
		assert.equal(westVars["--sa-text"], westPreset.colors.textPrimary);
	});
});

describe("built-in hover sub-action resolution and positioning", () => {
	it("resolves default hover pairings and respects toolbarHoverEnabled", () => {
		assert.equal(resolveBuiltInHoverSubAction("translate", DEFAULT_SETTINGS), "speak");
		assert.equal(resolveBuiltInHoverSubAction("explain", DEFAULT_SETTINGS), "summary");
		assert.equal(resolveBuiltInHoverSubAction("copy", DEFAULT_SETTINGS), "optimize_prompt");
		assert.equal(resolveBuiltInHoverSubAction("speak", DEFAULT_SETTINGS), null);

		const disabled = { ...DEFAULT_SETTINGS, toolbarHoverEnabled: false };
		assert.equal(resolveBuiltInHoverSubAction("translate", disabled), null);
		assert.equal(resolveBuiltInHoverSubAction("explain", disabled), null);
	});

	it("filters out screenshot, screenshot_translate, self-pairings, and invalid entries cleanly", () => {
		const settings = {
			toolbarHoverEnabled: true,
			toolbarHoverMap: {
				translate: "screenshot" as ToolbarButtonId,
				speak: "screenshot_translate" as ToolbarButtonId,
				copy: "copy" as ToolbarButtonId,
				explain: "summary" as ToolbarButtonId,
			},
		};
		assert.equal(resolveBuiltInHoverSubAction("translate", settings), null);
		assert.equal(resolveBuiltInHoverSubAction("speak", settings), null);
		assert.equal(resolveBuiltInHoverSubAction("copy", settings), null);
		assert.equal(resolveBuiltInHoverSubAction("explain", settings), "summary");
		assert.equal(resolveBuiltInHoverSubAction("summary", settings), null);
	});

	it("positions hover pill centered 4px above host and flips 4px below near top edge", () => {
		const viewport = { width: 1200, height: 800 };

		const above = clampHoverPillPosition(
			{ left: 400, top: 100, right: 480, bottom: 130 },
			{ width: 64, height: 28 },
			viewport,
		);
		assert.deepEqual(above, { x: 408, y: 68 });

		const flippedBelow = clampHoverPillPosition(
			{ left: 400, top: 24, right: 480, bottom: 54 },
			{ width: 64, height: 28 },
			viewport,
		);
		assert.deepEqual(flippedBelow, { x: 408, y: 58 });
	});

	it("clamps hover pill coordinates within 6px viewport margins on all edges", () => {
		const viewport = { width: 1000, height: 600 };

		const leftClamped = clampHoverPillPosition(
			{ left: 0, top: 100, right: 20, bottom: 130 },
			{ width: 80, height: 28 },
			viewport,
		);
		assert.deepEqual(leftClamped, { x: 6, y: 68 });

		const rightClamped = clampHoverPillPosition(
			{ left: 970, top: 100, right: 998, bottom: 130 },
			{ width: 80, height: 28 },
			viewport,
		);
		assert.deepEqual(rightClamped, { x: 914, y: 68 });

		const bottomClamped = clampHoverPillPosition(
			{ left: 400, top: 12, right: 460, bottom: 590 },
			{ width: 70, height: 30 },
			viewport,
		);
		assert.deepEqual(bottomClamped, { x: 395, y: 564 });

		const oversized = clampHoverPillPosition(
			{ left: 50, top: 50, right: 100, bottom: 80 },
			{ width: 500, height: 400 },
			{ width: 200, height: 150 },
		);
		assert.deepEqual(oversized, { x: 6, y: 6 });
	});
});

describe("Markdown card block parser and speech stripper", () => {
	it("parses bold and inline code segments while preserving unmatched markers literally", () => {
		assert.deepEqual(parseInlineMarkdown(""), []);
		assert.deepEqual(parseInlineMarkdown("plain text"), [{ kind: "text", text: "plain text" }]);
		assert.deepEqual(parseInlineMarkdown("**词性**：`n.` / `v.`"), [
			{ kind: "bold", text: "词性" },
			{ kind: "text", text: "：" },
			{ kind: "code", text: "n." },
			{ kind: "text", text: " / " },
			{ kind: "code", text: "v." },
		]);
		assert.deepEqual(parseInlineMarkdown("unmatched **bold and `code"), [
			{ kind: "text", text: "unmatched **bold and `code" },
		]);
		assert.deepEqual(parseInlineMarkdown("`**literal**` and **bold `code`**"), [
			{ kind: "code", text: "**literal**" },
			{ kind: "text", text: " and " },
			{ kind: "bold", text: "bold " },
			{ kind: "code", text: "code" },
		]);
	});

	it("parses headings, top-level bullets, nested sub-bullets, blank lines, and paragraphs", () => {
		assert.deepEqual(parseMarkdownCardBlocks(""), []);

		const sample = [
			"## 核心概念",
			"“debounce”最常见的意思是**防抖**，常用于高频事件节流。",
			"- **词性**：动词 (v.) / 名词 (n.)",
			" * **常见搭配**：",
			"    - `debounce(fn, 300)`（延迟 300ms 触发）",
			"\t- input **debouncing**（输入防抖）",
			"",
			"总结完毕。",
		].join("\r\n");

		const blocks = parseMarkdownCardBlocks(sample);
		assert.deepEqual(blocks, [
			{ kind: "heading", segments: [{ kind: "text", text: "核心概念" }] },
			{
				kind: "paragraph",
				segments: [
					{ kind: "text", text: "“debounce”最常见的意思是" },
					{ kind: "bold", text: "防抖" },
					{ kind: "text", text: "，常用于高频事件节流。" },
				],
			},
			{
				kind: "bullet",
				segments: [
					{ kind: "bold", text: "词性" },
					{ kind: "text", text: "：动词 (v.) / 名词 (n.)" },
				],
			},
			{
				kind: "bullet",
				segments: [
					{ kind: "bold", text: "常见搭配" },
					{ kind: "text", text: "：" },
				],
			},
			{
				kind: "sub-bullet",
				segments: [
					{ kind: "code", text: "debounce(fn, 300)" },
					{ kind: "text", text: "（延迟 300ms 触发）" },
				],
			},
			{
				kind: "sub-bullet",
				segments: [
					{ kind: "text", text: "input " },
					{ kind: "bold", text: "debouncing" },
					{ kind: "text", text: "（输入防抖）" },
				],
			},
			{ kind: "blank", segments: [] },
			{ kind: "paragraph", segments: [{ kind: "text", text: "总结完毕。" }] },
		]);
	});

	it("strips Markdown markers and collapses excessive blank lines for clean TTS playback", () => {
		assert.equal(stripMarkdownForSpeech(""), "");

		const raw = [
			"",
			"### 术语解释",
			"",
			"",
			"- **定义**：`Promise` 表示异步操作的最终结果。",
			"    - *常见用法*：配合 `async` / `await` 使用",
			"  * **注意**：避免未捕获的 rejection",
			"",
			"",
			"",
			"结束说明。",
			"",
		].join("\r\n");

		assert.equal(
			stripMarkdownForSpeech(raw),
			[
				"术语解释",
				"",
				"定义：Promise 表示异步操作的最终结果。",
				"*常见用法*：配合 async / await 使用",
				"注意：避免未捕获的 rejection",
				"",
				"结束说明。",
			].join("\n"),
		);
	});
});

describe("image downscale dimension helper", () => {
	it("downscales landscape and portrait dimensions above maxEdge while preserving aspect ratio", () => {
		assert.deepEqual(computeImageScaleDimensions(3136, 1568, 1568), {
			width: 1568,
			height: 784,
			scaled: true,
		});
		assert.deepEqual(computeImageScaleDimensions(3000, 2000, 1568), {
			width: 1568,
			height: 1045,
			scaled: true,
		});
		assert.deepEqual(computeImageScaleDimensions(1000, 2000, 1568), {
			width: 784,
			height: 1568,
			scaled: true,
		});
		assert.deepEqual(computeImageScaleDimensions(2560, 1440, 1280), {
			width: 1280,
			height: 720,
			scaled: true,
		});
	});

	it("never upscales images whose longest edge is at or below maxEdge", () => {
		assert.deepEqual(computeImageScaleDimensions(1568, 1000, 1568), {
			width: 1568,
			height: 1000,
			scaled: false,
		});
		assert.deepEqual(computeImageScaleDimensions(800, 600, 1568), {
			width: 800,
			height: 600,
			scaled: false,
		});
		assert.deepEqual(computeImageScaleDimensions(1, 1, 1568), {
			width: 1,
			height: 1,
			scaled: false,
		});
	});

	it("handles extreme aspect ratios and degenerate zero/negative/non-finite inputs safely", () => {
		assert.deepEqual(computeImageScaleDimensions(10000, 1, 1568), {
			width: 1568,
			height: 1,
			scaled: true,
		});
		assert.deepEqual(computeImageScaleDimensions(0, 0, 1568), {
			width: 1,
			height: 1,
			scaled: false,
		});
		assert.deepEqual(computeImageScaleDimensions(-400, -200, 1568), {
			width: 1,
			height: 1,
			scaled: false,
		});
		assert.deepEqual(computeImageScaleDimensions(Number.NaN, Number.POSITIVE_INFINITY, 1568), {
			width: 1,
			height: 1,
			scaled: false,
		});
		assert.deepEqual(computeImageScaleDimensions(500, 300, 0), {
			width: 1,
			height: 1,
			scaled: true,
		});
	});
});

describe("clipboard image reader and encoding ladder", () => {
	function makeBase64OfByteLength(byteLength: number): string {
		return Buffer.alloc(byteLength, 65).toString("base64");
	}

	function createMockWindow(opts: {
		webClipboardRead?: () => Promise<Array<{ types: string[]; getType: (mime: string) => Promise<Blob> }>>;
		electronPngBytes?: Uint8Array | null;
		imageWidth?: number;
		imageHeight?: number;
		imageFail?: boolean;
		onToDataURL?: (mime: string, quality: number | undefined, canvasW: number, canvasH: number) => string;
	}): { win: Window; revokedUrls: string[]; canvasSizes: Array<{ w: number; h: number }> } {
		const revokedUrls: string[] = [];
		const canvasSizes: Array<{ w: number; h: number }> = [];
		let urlCounter = 0;

		class MockImage {
			naturalWidth = opts.imageWidth ?? 800;
			naturalHeight = opts.imageHeight ?? 600;
			width = this.naturalWidth;
			height = this.naturalHeight;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			private _src = "";

			get src(): string {
				return this._src;
			}

			set src(value: string) {
				this._src = value;
				if (!value) return;
				queueMicrotask(() => {
					if (opts.imageFail) {
						this.onerror?.();
					} else {
						this.onload?.();
					}
				});
			}
		}

		const mockCtx = {
			imageSmoothingEnabled: false,
			imageSmoothingQuality: "low" as ImageSmoothingQuality,
			fillStyle: "",
			clearRect() {},
			fillRect() {},
			drawImage() {},
		};

		const mockWin = {
			navigator: {
				clipboard: opts.webClipboardRead ? { read: opts.webClipboardRead } : undefined,
			},
			require: (id: string) => {
				if (id !== "electron") throw new Error("unexpected module");
				return {
					clipboard: {
						readImage: () => ({
							isEmpty: () => !opts.electronPngBytes || opts.electronPngBytes.byteLength === 0,
							toPNG: () => opts.electronPngBytes ?? new Uint8Array(0),
						}),
					},
				};
			},
			URL: {
				createObjectURL: () => `blob:mock-${++urlCounter}`,
				revokeObjectURL: (u: string) => {
					revokedUrls.push(u);
				},
			},
			Image: MockImage,
			document: {
				createElement: (tag: string) => {
					assert.equal(tag, "canvas");
					let width = 0;
					let height = 0;
					return {
						get width() {
							return width;
						},
						set width(v: number) {
							width = v;
							if (v > 0 && height > 0) canvasSizes.push({ w: width, h: height });
						},
						get height() {
							return height;
						},
						set height(v: number) {
							height = v;
							if (width > 0 && v > 0) canvasSizes.push({ w: width, h: height });
						},
						getContext: (kind: string) => (kind === "2d" ? mockCtx : null),
						toDataURL: (mime: string, quality?: number) => {
							if (opts.onToDataURL) {
								return opts.onToDataURL(mime, quality, width, height);
							}
							return `data:image/png;base64,${makeBase64OfByteLength(1024)}`;
						},
					};
				},
			},
		};

		return { win: mockWin as unknown as Window, revokedUrls, canvasSizes };
	}

	it("returns a clear error when neither Web Clipboard nor Electron has image pixels", async () => {
		const { win } = createMockWindow({
			webClipboardRead: async () => [{ types: ["text/plain"], getType: async () => new Blob(["hello"]) }],
			electronPngBytes: null,
		});
		const res = await readAndEncodeClipboardImage(win);
		assert.equal(res.ok, false);
		if (!res.ok) {
			assert.match(res.reason, /剪贴板中未检测到图片像素数据/);
		}
	});

	it("returns lossless PNG when encoded size is <= 250KB and always revokes object URL", async () => {
		const smallBase64 = makeBase64OfByteLength(120 * 1024);
		const { win, revokedUrls } = createMockWindow({
			webClipboardRead: async () => [
				{
					types: ["image/png"],
					getType: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
				},
			],
			imageWidth: 3136,
			imageHeight: 1568,
			onToDataURL: (mime) => {
				assert.equal(mime, "image/png");
				return `data:image/png;base64,${smallBase64}`;
			},
		});

		const res = await readAndEncodeClipboardImage(win);
		assert.deepEqual(res, {
			ok: true,
			mimeType: "image/png",
			base64: smallBase64,
			width: 1568,
			height: 784,
		});
		assert.deepEqual(revokedUrls, ["blob:mock-1"]);
	});

	it("falls back from Web Clipboard error to Electron and walks JPEG q=0.85 -> q=0.75 -> 1280px q=0.72", async () => {
		const calls: Array<{ mime: string; quality: number | undefined; w: number; h: number }> = [];
		const finalBase64 = makeBase64OfByteLength(180 * 1024);

		const { win, revokedUrls } = createMockWindow({
			webClipboardRead: async () => {
				throw new Error("NotAllowedError");
			},
			electronPngBytes: new Uint8Array([137, 80, 78, 71]),
			imageWidth: 2560,
			imageHeight: 1440,
			onToDataURL: (mime, quality, w, h) => {
				calls.push({ mime, quality, w, h });
				if (mime === "image/png") {
					return `data:image/png;base64,${makeBase64OfByteLength(300 * 1024)}`;
				}
				if (quality === 0.85) {
					return `data:image/jpeg;base64,${makeBase64OfByteLength(620 * 1024)}`;
				}
				if (quality === 0.75) {
					return `data:image/jpeg;base64,${makeBase64OfByteLength(680 * 1024)}`;
				}
				return `data:image/jpeg;base64,${finalBase64}`;
			},
		});

		const res = await readAndEncodeClipboardImage(win);
		assert.deepEqual(res, {
			ok: true,
			mimeType: "image/jpeg",
			base64: finalBase64,
			width: 1280,
			height: 720,
		});
		assert.deepEqual(calls, [
			{ mime: "image/png", quality: undefined, w: 1568, h: 882 },
			{ mime: "image/jpeg", quality: 0.85, w: 1568, h: 882 },
			{ mime: "image/jpeg", quality: 0.75, w: 1568, h: 882 },
			{ mime: "image/jpeg", quality: 0.72, w: 1280, h: 720 },
		]);
		assert.deepEqual(revokedUrls, ["blob:mock-1"]);
	});

	it("revokes object URL even when image decoding fails", async () => {
		const { win, revokedUrls } = createMockWindow({
			electronPngBytes: new Uint8Array([1, 2, 3, 4]),
			imageFail: true,
		});
		const res = await readAndEncodeClipboardImage(win);
		assert.equal(res.ok, false);
		assert.deepEqual(revokedUrls, ["blob:mock-1"]);
	});
});

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "obsidian") {
			return { shortCircuit: true, url: "obsidian:overlay-test-stub" };
		}
		return nextResolve(specifier, context);
	},
	load(url, context, nextLoad) {
		if (url === "obsidian:overlay-test-stub") {
			return {
				shortCircuit: true,
				format: "module",
				source: "export class App {}\nexport class MarkdownView {}\n",
			};
		}
		return nextLoad(url, context);
	},
});

const { InAppOverlayManager } = await import("../src/in-app-overlay.ts");

describe("select_all toolbar helpers and shortcut matching", () => {
	it("always pins translate and optimize_prompt first regardless of custom toolbarOrder", () => {
		assert.deepEqual(SELECT_ALL_PRIMARY_BUTTONS, ["translate", "optimize_prompt"]);
		assert.equal(MAX_SELECT_ALL_VISIBLE_BUTTONS, 2);

		const customOrder: ToolbarButtonId[] = [
			"copy",
			"screenshot",
			"summary",
			"speak",
			"explain",
			"screenshot_translate",
			"optimize_prompt",
			"translate",
		];
		const ordered = getSelectAllBuiltInToolbarButtons(customOrder);
		assert.deepEqual(ordered, ["translate", "optimize_prompt", "copy", "summary", "speak", "explain"]);

		const split = splitCollapsibleButtons(ordered, MAX_SELECT_ALL_VISIBLE_BUTTONS);
		assert.deepEqual(split.primary, ["translate", "optimize_prompt"]);
		assert.deepEqual(split.overflow, ["copy", "summary", "speak", "explain"]);
		assert.equal(split.overflow.length, 4);
	});

	it("matches clean Ctrl+A on Win/Linux and Cmd+A on macOS while rejecting invalid variants", () => {
		const base = { key: "a", code: "KeyA", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false };
		assert.equal(isSelectAllKeyEvent({ ...base, ctrlKey: true }, false), true);
		assert.equal(isSelectAllKeyEvent({ ...base, ctrlKey: true, key: "A" }, false), true);
		assert.equal(isSelectAllKeyEvent({ ...base, ctrlKey: true, code: "" }, false), true);
		assert.equal(isSelectAllKeyEvent({ ...base, metaKey: true }, true), true);

		// Rejections
		assert.equal(isSelectAllKeyEvent({ ...base, ctrlKey: true }, true), false);
		assert.equal(isSelectAllKeyEvent({ ...base, metaKey: true }, false), false);
		assert.equal(isSelectAllKeyEvent({ ...base, ctrlKey: true, metaKey: true }, false), false);
		assert.equal(isSelectAllKeyEvent({ ...base, shiftKey: true }, false), false);
		assert.equal(isSelectAllKeyEvent({ ...base, ctrlKey: true, shiftKey: true }, false), false);
		assert.equal(isSelectAllKeyEvent({ ...base, ctrlKey: true, altKey: true }, false), false);
		assert.equal(isSelectAllKeyEvent({ ...base, ctrlKey: true, repeat: true }, false), false);
		assert.equal(isSelectAllKeyEvent({ ...base, ctrlKey: true, isComposing: true }, false), false);
		assert.equal(isSelectAllKeyEvent({ ...base, ctrlKey: true, key: "b", code: "KeyB" }, false), false);
	});

	it("identifies standalone modifier and lock keys", () => {
		for (const key of ["Control", "Shift", "Alt", "Meta", "CapsLock", "NumLock", "ScrollLock", "Fn"]) {
			assert.equal(isPureModifierKey(key), true, `expected modifier: ${key}`);
		}
		for (const key of ["a", "A", "Backspace", "Enter", "Escape", "Delete", " "]) {
			assert.equal(isPureModifierKey(key), false, `expected non-modifier: ${key}`);
		}
	});
});

describe("InAppOverlayManager select_all DOM behavior", () => {
	type Listener = (ev: unknown) => void;

	class FakeElement {
		readonly nodeType = 1;
		readonly tagName: string;
		type = "";
		value = "";
		selectionStart = 0;
		selectionEnd = 0;
		readOnly = false;
		disabled = false;
		isContentEditable = false;
		isConnected = true;
		parentElement: FakeElement | null = null;
		children: FakeElement[] = [];
		textContent = "";
		readonly classes = new Set<string>();
		readonly attrs = new Map<string, string>();
		readonly cssProps = new Map<string, string>();
		private readonly listeners = new Map<string, Listener[]>();
		rect = { left: 100, top: 200, right: 400, bottom: 320, width: 300, height: 120 };

		constructor(tagName: string) {
			this.tagName = tagName.toUpperCase();
		}

		private applyCreateOpts(opts?: { cls?: string; text?: string; attr?: Record<string, string> }): void {
			if (!opts) return;
			if (opts.cls) {
				for (const c of opts.cls.split(/\s+/)) {
					if (c) this.classes.add(c);
				}
			}
			if (opts.text !== undefined) this.textContent = opts.text;
			if (opts.attr) {
				for (const [k, v] of Object.entries(opts.attr)) {
					this.attrs.set(k, v);
				}
			}
		}

		createEl(tag: string, opts?: { cls?: string; text?: string; attr?: Record<string, string> }): FakeElement {
			const el = new FakeElement(tag);
			el.parentElement = this;
			el.applyCreateOpts(opts);
			this.children.push(el);
			return el;
		}

		createDiv(opts?: { cls?: string; text?: string; attr?: Record<string, string> }): FakeElement {
			return this.createEl("div", opts);
		}

		createSpan(opts?: { cls?: string; text?: string; attr?: Record<string, string> }): FakeElement {
			return this.createEl("span", opts);
		}

		empty(): void {
			for (const ch of this.children) {
				ch.isConnected = false;
				ch.parentElement = null;
			}
			this.children = [];
			this.textContent = "";
		}

		remove(): void {
			this.isConnected = false;
			if (this.parentElement) {
				this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
				this.parentElement = null;
			}
		}

		addClass(...names: string[]): void {
			for (const n of names) this.classes.add(n);
		}

		removeClass(...names: string[]): void {
			for (const n of names) this.classes.delete(n);
		}

		toggleClass(name: string, force?: boolean): void {
			const shouldAdd = force === undefined ? !this.classes.has(name) : force;
			if (shouldAdd) this.classes.add(name);
			else this.classes.delete(name);
		}

		hasClass(name: string): boolean {
			return this.classes.has(name);
		}

		setAttr(k: string, v: string): void {
			this.attrs.set(k, v);
		}

		removeAttribute(k: string): void {
			this.attrs.delete(k);
		}

		setText(t: string): void {
			this.textContent = t;
		}

		setCssProps(props: Record<string, string>): void {
			for (const [k, v] of Object.entries(props)) {
				this.cssProps.set(k, v);
			}
		}

		contains(node: unknown): boolean {
			if (node === this) return true;
			return this.children.some((c) => c.contains(node));
		}

		closest(_selector: string): FakeElement | null {
			return null;
		}

		getBoundingClientRect() {
			return { ...this.rect };
		}

		addEventListener(type: string, fn: Listener): void {
			const list = this.listeners.get(type) ?? [];
			list.push(fn);
			this.listeners.set(type, list);
		}

		removeEventListener(type: string, fn: Listener): void {
			const list = this.listeners.get(type);
			if (!list) return;
			this.listeners.set(type, list.filter((item) => item !== fn));
		}

		dispatch(type: string, ev: Record<string, unknown> = {}): void {
			for (const fn of [...(this.listeners.get(type) ?? [])]) {
				fn({ target: this, ...ev });
			}
		}

		findByClass(cls: string): FakeElement[] {
			const out: FakeElement[] = [];
			if (this.classes.has(cls)) out.push(this);
			for (const c of this.children) out.push(...c.findByClass(cls));
			return out;
		}

		findByAttr(key: string, val: string): FakeElement[] {
			const out: FakeElement[] = [];
			if (this.attrs.get(key) === val) out.push(this);
			for (const c of this.children) out.push(...c.findByAttr(key, val));
			return out;
		}
	}

	function createHarness(initialSettings = DEFAULT_SETTINGS) {
		const body = new FakeElement("body");
		const docListeners = new Map<string, Listener[]>();
		const winListeners = new Map<string, Listener[]>();
		let nextTimerId = 1;
		const timers = new Map<number, { fn: () => void; ms: number }>();
		let selection: unknown = null;

		const doc = {
			body,
			activeElement: body as FakeElement | null,
			addEventListener: (type: string, fn: Listener) => {
				const list = docListeners.get(type) ?? [];
				list.push(fn);
				docListeners.set(type, list);
			},
			removeEventListener: (type: string, fn: Listener) => {
				const list = docListeners.get(type) ?? [];
				docListeners.set(type, list.filter((item) => item !== fn));
			},
		};

		const win = {
			document: doc,
			innerWidth: 1200,
			innerHeight: 800,
			addEventListener: (type: string, fn: Listener) => {
				const list = winListeners.get(type) ?? [];
				list.push(fn);
				winListeners.set(type, list);
			},
			removeEventListener: (type: string, fn: Listener) => {
				const list = winListeners.get(type) ?? [];
				winListeners.set(type, list.filter((item) => item !== fn));
			},
			setTimeout: (fn: () => void, ms: number) => {
				const id = nextTimerId++;
				timers.set(id, { fn, ms });
				return id;
			},
			clearTimeout: (id: number) => {
				timers.delete(id);
			},
			getSelection: () => selection,
		};

		const fireDoc = (type: string, ev: Record<string, unknown>) => {
			for (const fn of [...(docListeners.get(type) ?? [])]) {
				fn({ preventDefault: () => {}, ...ev });
			}
		};

		const flushTimers = () => {
			const pending = [...timers.entries()];
			timers.clear();
			for (const [, t] of pending) t.fn();
		};

		const settings = { ...initialSettings, toolbarOrder: [...initialSettings.toolbarOrder] };
		const manager = new InAppOverlayManager({
			app: { workspace: { getActiveViewOfType: () => null } } as never,
			getSettings: () => settings,
			isDarkTheme: () => true,
			isYieldedToCompanion: () => false,
			onStartAiAction: () => {},
			onRetry: () => {},
			onRetranslate: () => {},
			onOpenSettings: () => {},
			onCancelAiAction: () => {},
			onReplaceText: () => ({ ok: true, reason: "ok" }),
			onDiagnostic: () => {},
		});

		const g = globalThis as { activeWindow?: unknown; Node?: unknown };
		const prevWin = g.activeWindow;
		const prevNode = g.Node;
		g.activeWindow = win;
		if (!g.Node) g.Node = { ELEMENT_NODE: 1 };

		const detach = manager.attachWindow(win as unknown as Window);
		const dispose = () => {
			detach();
			manager.destroy();
			if (prevWin === undefined) delete g.activeWindow;
			else g.activeWindow = prevWin;
			if (prevNode === undefined) delete g.Node;
			else g.Node = prevNode;
		};

		return {
			body,
			doc,
			win,
			settings,
			timers,
			setSelection: (s: unknown) => {
				selection = s;
			},
			fireDoc,
			flushTimers,
			dispose,
		};
	}

	function createKeyEvent(overrides: Record<string, unknown>) {
		let prevented = false;
		return {
			key: "",
			code: "",
			ctrlKey: false,
			metaKey: false,
			altKey: false,
			shiftKey: false,
			repeat: false,
			isComposing: false,
			preventDefault: () => {
				prevented = true;
			},
			wasPrevented: () => prevented,
			...overrides,
		};
	}

	it("opens compact 2-button pill on Ctrl+A in editable non-empty textarea, suppresses hover, expands on », and dismisses on typing", () => {
		const h = createHarness();
		try {
			const textarea = new FakeElement("textarea");
			textarea.value = "Prompt draft text";
			textarea.selectionStart = 0;
			textarea.selectionEnd = textarea.value.length;
			h.doc.activeElement = textarea;

			const keyEv = createKeyEvent({ key: "a", code: "KeyA", ctrlKey: true, target: textarea });
			h.fireDoc("keydown", keyEv);
			assert.equal(keyEv.wasPrevented(), false);
			h.flushTimers();

			const pill = h.body.findByClass("sa-inapp-pill")[0];
			assert.ok(pill);
			assert.equal(pill.hasClass("is-visible"), true);

			const primaryGroup = pill.findByClass("sa-inapp-btn-group")[0];
			const overflowGroup = pill.findByClass("sa-inapp-overflow")[0];
			const moreBtn = pill.findByClass("sa-inapp-more-btn")[0];
			assert.deepEqual(
				primaryGroup.children.map((b) => b.attrs.get("data-action")),
				["translate", "optimize_prompt"],
			);
			assert.deepEqual(
				overflowGroup.children.map((b) => b.attrs.get("data-action")),
				["copy", "explain", "speak", "summary"],
			);
			assert.equal(overflowGroup.hasClass("is-collapsed"), true);
			assert.equal(moreBtn.hasClass("is-hidden"), false);

			// Hover sub-action indicators and hover pill are suppressed while collapsed in select_all mode.
			for (const btn of primaryGroup.children) {
				assert.equal(btn.hasClass("has-hover-sub"), false);
				btn.dispatch("mouseenter");
			}
			h.flushTimers();
			const hoverPill = h.body.findByClass("sa-inapp-hover-pill")[0];
			assert.equal(hoverPill.hasClass("is-visible"), false);

			// Pure modifier key does NOT dismiss the select_all pill.
			h.fireDoc("keydown", createKeyEvent({ key: "Control", code: "ControlLeft", ctrlKey: true, target: textarea }));
			assert.equal(pill.hasClass("is-visible"), true);

			// Clicking » expands all remaining 4 buttons.
			moreBtn.dispatch("click");
			assert.equal(overflowGroup.hasClass("is-collapsed"), false);
			assert.equal(overflowGroup.children.length, 4);

			// Subsequent typing (Backspace or letter) dismisses the select_all pill.
			h.fireDoc("keydown", createKeyEvent({ key: "Backspace", code: "Backspace", target: textarea }));
			assert.equal(pill.hasClass("is-visible"), false);

			// Re-open and dismiss with a letter key as well.
			h.fireDoc("keydown", createKeyEvent({ key: "a", code: "KeyA", ctrlKey: true, target: textarea }));
			h.flushTimers();
			assert.equal(pill.hasClass("is-visible"), true);
			h.fireDoc("keydown", createKeyEvent({ key: "x", code: "KeyX", target: textarea }));
			assert.equal(pill.hasClass("is-visible"), false);
		} finally {
			h.dispose();
		}
	});

	it("does NOT open pill on Ctrl+A in empty textarea or non-editable div", () => {
		const h = createHarness();
		try {
			const emptyTextarea = new FakeElement("textarea");
			emptyTextarea.value = "";
			h.doc.activeElement = emptyTextarea;
			h.fireDoc("keydown", createKeyEvent({ key: "a", code: "KeyA", ctrlKey: true, target: emptyTextarea }));
			h.flushTimers();
			assert.equal(h.body.findByClass("sa-inapp-pill").length, 0);

			const div = new FakeElement("div");
			div.isContentEditable = false;
			h.doc.activeElement = div;
			h.setSelection({
				rangeCount: 1,
				isCollapsed: false,
				anchorNode: div,
				toString: () => "readonly prose",
				getRangeAt: () => ({
					getBoundingClientRect: () => ({ left: 20, top: 20, width: 100, height: 20 }),
					getClientRects: () => ({ length: 0, item: () => null }),
				}),
			});
			h.fireDoc("keydown", createKeyEvent({ key: "a", code: "KeyA", ctrlKey: true, target: div }));
			h.flushTimers();
			assert.equal(h.body.findByClass("sa-inapp-pill").length, 0);
		} finally {
			h.dispose();
		}
	});

	it("keeps standard 4-button layout on mouse drag and double-click in the same textarea", () => {
		const h = createHarness();
		try {
			const textarea = new FakeElement("textarea");
			textarea.value = "Standard selection words";
			textarea.selectionStart = 0;
			textarea.selectionEnd = 8;
			h.doc.activeElement = textarea;

			// Mouse drag
			h.fireDoc("mousedown", { button: 0, clientX: 110, clientY: 220, target: textarea });
			h.fireDoc("mouseup", { button: 0, clientX: 180, clientY: 220, detail: 1, shiftKey: false, target: textarea });
			h.flushTimers();

			const pill = h.body.findByClass("sa-inapp-pill")[0];
			assert.ok(pill);
			assert.equal(pill.hasClass("is-visible"), true);
			assert.deepEqual(
				pill.findByClass("sa-inapp-btn-group")[0].children.map((b) => b.attrs.get("data-action")),
				["translate", "copy", "explain", "speak"],
			);
			assert.equal(pill.findByClass("sa-inapp-overflow")[0].children.length, 2);
			assert.equal(pill.findByAttr("data-action", "translate")[0].hasClass("has-hover-sub"), true);

			// Double-click
			h.fireDoc("dblclick", { button: 0, clientX: 140, clientY: 220, target: textarea });
			h.flushTimers();
			assert.deepEqual(
				pill.findByClass("sa-inapp-btn-group")[0].children.map((b) => b.attrs.get("data-action")),
				["translate", "copy", "explain", "speak"],
			);
			assert.equal(pill.findByClass("sa-inapp-overflow")[0].children.length, 2);
		} finally {
			h.dispose();
		}
	});
});
