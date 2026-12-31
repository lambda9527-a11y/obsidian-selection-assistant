import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	buildApiHeaders,
	isLoopbackHost,
	normalizeEndpoint,
	resolveConnection,
	resolveEndpointConnection,
} from "../src/floating/connection.ts";
import {
	CARD_BASE_HEIGHT,
	CARD_BASE_WIDTH,
	CARD_MAX_BASE_HEIGHT,
	CARD_MAX_BASE_WIDTH,
	CARD_MIN_HEIGHT,
	CARD_MIN_WIDTH,
	CARD_POS_MAX_COORD,
	CARD_POS_MIN_COORD,
	CASCADE_STEP_PX,
	CURSOR_OFFSET_X,
	CURSOR_OFFSET_Y,
	SCREEN_EDGE_MARGIN,
	clampCardBaseDimensions,
	clampCardDimensionsToWorkArea,
	computeCursorAnchoredPosition,
	computeRememberedCardPosition,
	computeScaledCardDimensions,
	isProgrammaticMoveEcho,
	isProgrammaticResizeEcho,
	isValidSavedCardCoordinate,
} from "../src/floating/cursor-position.ts";
import {
	classifySourceKind,
	computeContentHash,
	computeDedupKey,
	detectLanguage,
	formatSkippedSourceMarkdown,
	shouldSkipAutoTranslation,
} from "../src/floating/detect.ts";
import { NdjsonLineParser } from "../src/policy.ts";
import { hotkeysShareChord, parseHotkeySpec, toObsidianHotkey } from "../src/floating/hotkey.ts";
import {
	parseHotkeySpec as parseCaptureHotkeySpec,
	resolveThreeWayHotkeyCollisions,
} from "../src/capture-paths.ts";
import {
	isSafeRenderedUrl,
	neutralizeUnsafeRawHtmlInMarkdown,
	normalizeExternalBrowserUrl,
	sanitizeRenderedDomInPlace,
	type SanitizableElementLike,
} from "../src/floating/html-sanitize.ts";
import { resolveTargetLanguage } from "../src/floating/languages.ts";
import { streamCompletion, stripThinking } from "../src/floating/llm.ts";
import { groupModelsByProvider, listAvailableModels, parseAvailableModelsPayload } from "../src/floating/models.ts";
import { FLOATING_PRELOAD_CJS_SOURCE, ensureFloatingPreloadFile } from "../src/floating/preload-bootstrap.ts";
import { buildFloatingActionMessages, buildTranslationMessages } from "../src/floating/prompt.ts";
import { evaluateClipboardSecretGuard } from "../src/floating/secret-guard.ts";
import { sseData } from "../src/floating/sse.ts";
import { FloatingSessionStore } from "../src/floating/session-store.ts";
import {
	TEXT_ZOOM_DEFAULT_PCT,
	TEXT_ZOOM_MAX_PCT,
	TEXT_ZOOM_MIN_PCT,
	TEXT_ZOOM_STEP_PCT,
	TRANSLATED_TEXT_BASE_FONT_PX,
	clampTranslatedTextScalePct,
	computeTranslatedTextFontPx,
	stepTranslatedTextScalePct,
} from "../src/floating/text-zoom.ts";
import { registerHooks } from "node:module";
import {
	ApiError,
	ConfigError,
	DEFAULT_SETTINGS,
	VIEW_TYPE_FLOATING_COMPANION,
	type FloatingCompanionSettings,
} from "../src/floating/types.ts";
import { DEFAULT_SETTINGS as UNIFIED_DEFAULT_SETTINGS } from "../src/policy.ts";

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "obsidian") {
			return { shortCircuit: true, url: "obsidian:floating-integration-stub" };
		}
		return nextResolve(specifier, context);
	},
	load(url, context, nextLoad) {
		if (url === "obsidian:floating-integration-stub") {
			return {
				shortCircuit: true,
				format: "module",
				source: `
					export class App {}
					export class Component { load() {} unload() {} }
					export class FileSystemAdapter {}
					export class ItemView {}
					export class MarkdownRenderer { static async render() {} }
					export class MarkdownView {}
					export class Menu {}
					export class Notice {}
					export class Plugin {}
					export class PluginSettingTab {}
					export class Scope { register() {} }
					export class Setting {}
					export class DropdownComponent {}
					export class SecretComponent {}
					export class SliderComponent {}
					export class TextComponent {}
					export class ToggleComponent {}
					export class WorkspaceLeaf {}
					export function normalizePath(p) { return p; }
					export function requestUrl() { throw new Error("stub"); }
					export function setIcon() {}
				`,
			};
		}
		return nextLoad(url, context);
	},
});

const { buildConfigurePayload } = await import("../src/helper-bridge.ts");
const { DesktopFloatingManager, resolveFloatingWindowAlwaysOnTop } = await import(
	"../src/floating/desktop-floating-manager.ts"
);
const { readObsidianSelection, replaceObsidianSelection } = await import("../src/obsidian-bridge.ts");
const {
	default: SelectionAssistantPlugin,
	computeShouldHelperRun,
	hydrateSettings,
	isLegacyFloatingCompanionEnabled,
	migrateLegacyFloatingSettings,
	pruneUserModifiedPendingMigrationKeys,
	resolveObsidianEventFloatingCardTarget,
	snapshotPendingMigrationBaseline,
} = await import("../src/main.ts");

function makeSettings(overrides: Partial<FloatingCompanionSettings> = {}): FloatingCompanionSettings {
	return {
		...DEFAULT_SETTINGS,
		...overrides,
	};
}

describe("hotkey parser & normalizer", () => {
	it("normalizes Alt+A to vk 0x41 and Obsidian hotkey", () => {
		const spec = parseHotkeySpec(" alt + a ");
		assert.equal(spec.valid, true);
		assert.equal(spec.normalized, "Alt+A");
		assert.equal(spec.alt, true);
		assert.equal(spec.ctrl, false);
		assert.equal(spec.shift, false);
		assert.equal(spec.win, false);
		assert.equal(spec.vk, 0x41);
		assert.deepEqual(toObsidianHotkey(spec), { modifiers: ["Alt"], key: "a" });
	});

	it("rejects bare keys, Shift-only non-function keys, and Escape chords while matching cross-parser VK chords", () => {
		assert.equal(parseHotkeySpec("A").valid, false);
		assert.equal(parseHotkeySpec("Shift+A").valid, false);
		assert.equal(parseHotkeySpec("Escape").valid, false);
		assert.equal(parseHotkeySpec("Alt+Escape").valid, false);
		assert.equal(parseHotkeySpec("Shift+F10").valid, true);
		assert.equal(toObsidianHotkey(parseHotkeySpec("A")), null);

		const floatBackquote = parseHotkeySpec("Alt+Backquote");
		const shotBackquote = parseCaptureHotkeySpec("Alt+`");
		assert.equal(floatBackquote.valid, true);
		assert.equal(shotBackquote.valid, true);
		assert.equal(hotkeysShareChord(floatBackquote, shotBackquote), true);
		assert.equal(hotkeysShareChord(parseHotkeySpec("Alt+A"), parseCaptureHotkeySpec("Ctrl+Shift+A")), false);

		const officialHeaders = buildApiHeaders({
			format: "anthropic",
			endpoint: "https://api.anthropic.com",
			official: true,
			apiKey: "sk-ant-test",
		});
		assert.equal(officialHeaders["anthropic-dangerous-direct-browser-access"], "true");
		assert.equal(officialHeaders["x-api-key"], "sk-ant-test");
		assert.equal(officialHeaders["Authorization"], undefined);

		const proxyHeaders = buildApiHeaders({
			format: "anthropic",
			endpoint: "http://127.0.0.1:8318",
			official: false,
			apiKey: "proxy-secret",
		});
		assert.equal(proxyHeaders["x-api-key"], "proxy-secret");
		assert.equal(proxyHeaders["Authorization"], "Bearer proxy-secret");
	});
});

describe("language detection & source classifier", () => {
	it("detects Simplified Chinese, English, Japanese, and Korean", () => {
		assert.equal(detectLanguage("这是一个独立的浮动翻译窗口设计方案。"), "zh-Hans");
		assert.equal(detectLanguage("openPopoutLeaf spawns an independent window."), "en");
		assert.equal(detectLanguage("これはテストです"), "ja");
		assert.equal(detectLanguage("안녕하세요 세계"), "ko");
	});

	it("swaps target language automatically when source matches primary target", () => {
		assert.equal(resolveTargetLanguage("en", "zh-Hans", "en"), "zh-Hans");
		assert.equal(resolveTargetLanguage("zh-Hans", "zh-Hans", "en"), "en");
	});

	it("classifies term, url, code, and prose text", () => {
		assert.equal(classifySourceKind("idempotent", true), "term");
		assert.equal(classifySourceKind("idempotent", false), "text");
		assert.equal(classifySourceKind("https://help.obsidian.md/Home", true), "url");
		assert.equal(
			classifySourceKind("function foo(x: number) {\n  return x + 1;\n}", true),
			"code",
		);
		assert.equal(
			classifySourceKind("This sentence contains multiple words and punctuation.", true),
			"text",
		);
	});
});

describe("3-layer clipboard secret guard", () => {
	it("blocks API keys, JWTs, PEM private keys, and high-entropy single tokens", () => {
		const sk = evaluateClipboardSecretGuard("sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456", {
			enabled: true,
			clipboardExcludedByOs: false,
			hasRichFormat: false,
		});
		assert.equal(sk.blocked, true);
		assert.ok(!sk.maskedPreview.includes("IjKlMnOp"));

		const pem = evaluateClipboardSecretGuard("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----", {
			enabled: true,
			clipboardExcludedByOs: false,
			hasRichFormat: false,
		});
		assert.equal(pem.blocked, true);
	});

	it("blocks plain-text OS excluded clipboard (1Password/KeePassXC), even after switching apps", () => {
		const verdict = evaluateClipboardSecretGuard("correct-horse-battery-staple", {
			enabled: true,
			clipboardExcludedByOs: true,
			hasRichFormat: false,
		});
		assert.equal(verdict.blocked, true);
	});

	it("treats OS clipboard exclusion (ExcludeClipboardContentFromMonitorProcessing) as authoritative even on multi-word rich-format text", () => {
		const verdict = evaluateClipboardSecretGuard(
			"correct horse battery staple recovery words",
			{
				enabled: true,
				clipboardExcludedByOs: true,
				hasRichFormat: true,
			},
		);
		assert.equal(verdict.blocked, true);
		assert.match(verdict.reason, /excluded\/sensitive by OS/i);
	});
});

describe("connection security & endpoint normalization", () => {
	it("allows http:// on loopback EasyCLIProxyAPI and rejects remote plaintext http://", () => {
		assert.equal(isLoopbackHost("127.0.0.1"), true);
		assert.equal(isLoopbackHost("localhost"), true);
		assert.equal(isLoopbackHost("example.com"), false);

		const localConn = resolveConnection(
			makeSettings({ endpoint: "http://127.0.0.1:8318/v1/chat/completions" }),
			{ anthropic: null, custom: "local-key" },
		);
		assert.equal(localConn.endpoint, "http://127.0.0.1:8318/v1");
		assert.equal(buildApiHeaders(localConn).Authorization, "Bearer local-key");

		assert.throws(
			() => normalizeEndpoint("openai", "http://api.remote-host.com/v1"),
			ConfigError,
		);
	});

	it("never leaks official anthropicKey to custom or OpenAI-compatible endpoints", () => {
		const localWithoutCustom = resolveConnection(
			makeSettings({
				apiFormat: "openai",
				endpoint: "http://127.0.0.1:8318/v1",
			}),
			{ anthropic: "sk-ant-official-secret", custom: null },
		);
		assert.equal(localWithoutCustom.apiKey, null);
		assert.equal(buildApiHeaders(localWithoutCustom).Authorization, undefined);

		assert.throws(
			() =>
				resolveConnection(
					makeSettings({
						apiFormat: "anthropic",
						endpoint: "https://custom-proxy.example.com",
					}),
					{ anthropic: "sk-ant-official-secret", custom: null },
				),
			ConfigError,
		);
	});
});

describe("NDJSON parser framing & overflow protection", () => {
	it("reassembles split chunks and recovers cleanly after an oversized line", () => {
		let overflowCount = 0;
		const parser = new NdjsonLineParser(() => { overflowCount++; }, 64);
		assert.deepEqual(parser.push('{"type":"rea'), []);
		assert.deepEqual(parser.push('dy","pid":1}\r\n'), [{ type: "ready", pid: 1 }]);

		// Oversized line (> 64 bytes) across two chunks should be dropped without corrupting next line
		const bigA = '{"blob":"' + "x".repeat(50);
		const bigB = "y".repeat(50) + '"}\n{"type":"pong"}\n';
		assert.deepEqual(parser.push(bigA), []);
		assert.deepEqual(parser.push(bigB), [{ type: "pong" }]);
		assert.equal(overflowCount, 1);
	});
});

describe("Priority 1-7 multi-window session routing & Alt+A toggle-close", () => {
	it("always toggle-closes a focused desktop floating card on Alt+A (even while streaming or pinned), and isolates docked sidebar tabs", () => {
		const store = new FloatingSessionStore();
		const settings = makeSettings({ windowAllocationPolicy: "smart-multi", maxConcurrentWindows: 3 });

		// Docked Right Sidebar tab must NEVER be closed or overwritten by Alt+A floating triggers!
		const sidebarSnap = store.buildSnapshot("Docked right-sidebar translation tab.", settings);
		const sidebarTab = store.createSession({
			snapshot: sidebarSnap.snapshot,
			guard: sidebarSnap.guard,
			settings,
			incognito: false,
			surface: "sidebar",
		});
		assert.equal(sidebarTab.surface, "sidebar");

		const snap1 = store.buildSnapshot("First paragraph to translate.", settings);
		const r1 = store.routeIncomingTrigger({
			snapshot: snap1.snapshot,
			guard: snap1.guard,
			settings,
			forceNew: false,
			incognito: false,
			focusedSessionId: null,
		});
		assert.equal(r1.action, "spawn");
		const s1 = store.createSession({
			snapshot: snap1.snapshot,
			guard: snap1.guard,
			settings,
			incognito: false,
			surface: "floating",
		});

		// Repeat Alt+A while s1 is focused -> ALWAYS toggle-close (even if streaming or pinned!)
		store.patchSession(s1.sessionId, { status: "streaming" });
		const repeatWhileStreamingFocused = store.routeIncomingTrigger({
			snapshot: snap1.snapshot,
			guard: snap1.guard,
			settings,
			forceNew: false,
			incognito: false,
			focusedSessionId: s1.sessionId,
		});
		assert.equal(repeatWhileStreamingFocused.action, "toggle-close");
		assert.equal(repeatWhileStreamingFocused.session?.sessionId, s1.sessionId);

		store.patchSession(s1.sessionId, { status: "done" });

		// Repeat Alt+A from ANOTHER app (focusedSessionId = null) with unchanged clipboard on unpinned card -> toggle-close!
		const repeatUnpinnedFromOtherApp = store.routeIncomingTrigger({
			snapshot: snap1.snapshot,
			guard: snap1.guard,
			settings,
			forceNew: false,
			incognito: false,
			focusedSessionId: null,
		});
		assert.equal(repeatUnpinnedFromOtherApp.action, "toggle-close");

		// Pin s1 -> pressing Alt+A while s1 ITSELF is focused STILL toggle-closes s1!
		store.setPinned(s1.sessionId, true);
		const repeatPinnedWhileFocused = store.routeIncomingTrigger({
			snapshot: snap1.snapshot,
			guard: snap1.guard,
			settings,
			forceNew: false,
			incognito: false,
			focusedSessionId: s1.sessionId,
		});
		assert.equal(repeatPinnedWhileFocused.action, "toggle-close");

		// Same clipboard text when s1 is pinned & unfocused (triggered from Chrome) -> focuses pinned reference card s1
		const dedupPinnedFromOtherApp = store.routeIncomingTrigger({
			snapshot: snap1.snapshot,
			guard: snap1.guard,
			settings,
			forceNew: false,
			incognito: false,
			focusedSessionId: null,
		});
		assert.equal(dedupPinnedFromOtherApp.action, "focus");
		assert.equal(dedupPinnedFromOtherApp.session?.sessionId, s1.sessionId);

		// Different clipboard text while s1 is pinned -> spawns parallel floating card #2
		const snap2 = store.buildSnapshot("Second paragraph while window 1 is pinned.", settings);
		const r2 = store.routeIncomingTrigger({
			snapshot: snap2.snapshot,
			guard: snap2.guard,
			settings,
			forceNew: false,
			incognito: false,
			focusedSessionId: null,
		});
		assert.equal(r2.action, "spawn");
		const s2 = store.createSession({
			snapshot: snap2.snapshot,
			guard: snap2.guard,
			settings,
			incognito: false,
			surface: "floating",
		});
		assert.equal(s2.windowNumber, 2);

		// Typing an unsent draft in s2 promotes s2 to ACTIVE_DRAFT -> third clipboard text spawns #3 instead of overwriting s2!
		store.patchSession(s2.sessionId, {
			inputDraft: "User edited unsent draft text",
			hasDraftOverride: true,
		});
		const snap3 = store.buildSnapshot("Third paragraph while s2 has unsent draft.", settings);
		const r3 = store.routeIncomingTrigger({
			snapshot: snap3.snapshot,
			guard: snap3.guard,
			settings,
			forceNew: false,
			incognito: false,
			focusedSessionId: null,
		});
		assert.equal(r3.action, "spawn");
		const s3 = store.createSession({
			snapshot: snap3.snapshot,
			guard: snap3.guard,
			settings,
			incognito: true,
			surface: "floating",
		});

		// Pressing Alt+A while focused on Incognito floating card s3 toggle-closes s3 cleanly!
		const repeatIncognitoFocused = store.routeIncomingTrigger({
			snapshot: snap3.snapshot,
			guard: snap3.guard,
			settings,
			forceNew: false,
			incognito: false,
			focusedSessionId: s3.sessionId,
		});
		assert.equal(repeatIncognitoFocused.action, "toggle-close");

		// All 3 floating cards are protected from background overwrite (s1 PINNED, s2 ACTIVE_DRAFT, s3 INCOGNITO) at maxConcurrentWindows=3 -> cap-blocked!
		const snap4 = store.buildSnapshot("Fourth paragraph hitting protected cap.", settings);
		const r4 = store.routeIncomingTrigger({
			snapshot: snap4.snapshot,
			guard: snap4.guard,
			settings,
			forceNew: false,
			incognito: false,
			focusedSessionId: null,
		});
		assert.equal(r4.action, "cap-blocked");
		assert.ok(r4.session !== null);

		// Docked sidebar tab remained completely untouched throughout all floating triggers!
		assert.equal(store.getSession(sidebarTab.sessionId)?.surface, "sidebar");

		// Docking floating card s1 into sidebar frees a floating slot!
		store.setSurface(s1.sessionId, "sidebar");
		assert.equal(store.getSessionsBySurface("sidebar").length, 2);
		assert.equal(store.getSessionsBySurface("floating").length, 2);
	});
});

describe("floating card rendered HTML allowlist sanitizer & raw HTML neutralizer", () => {
	it("allows passive file:// links in rendered href for click-to-copy while blocking file:// in external browser launch", () => {
		assert.equal(isSafeRenderedUrl("javascript:alert(1)", "href"), false);
		assert.equal(isSafeRenderedUrl("  JaVaScRiPt:\nalert(1)", "href"), false);
		assert.equal(isSafeRenderedUrl("data:text/html,<script>alert(1)</script>", "href"), false);
		assert.equal(
			isSafeRenderedUrl(
				"file:///home/newpcfuli/.gemini/antigravity/worktrees/AssetAppraisal/docs/adr/010.md",
				"href",
			),
			true,
		);
		assert.equal(isSafeRenderedUrl("https://obsidian.md/help", "href"), true);
		assert.equal(isSafeRenderedUrl("data:image/png;base64,iVBORw0KGgo=", "src"), true);
		assert.equal(isSafeRenderedUrl("https://evil.example.com/pixel.png", "src"), false);
		assert.equal(isSafeRenderedUrl("file:///etc/passwd", "src"), false);
	});

	it("validates Ctrl+Click external browser URLs strictly to http:// and https:// with non-empty hostnames", () => {
		assert.equal(
			normalizeExternalBrowserUrl("  https://help.obsidian.md/Plugins?x=1#sec "),
			"https://help.obsidian.md/Plugins?x=1#sec",
		);
		assert.equal(normalizeExternalBrowserUrl("http://127.0.0.1:8318/v1"), "http://127.0.0.1:8318/v1");
		assert.equal(normalizeExternalBrowserUrl("javascript:alert(1)"), null);
		assert.equal(normalizeExternalBrowserUrl("file:///C:/Windows/System32/calc.exe"), null);
		assert.equal(normalizeExternalBrowserUrl("obsidian://open?vault=second-brain"), null);
		assert.equal(normalizeExternalBrowserUrl("ms-msdt:/id PCWDiagnostic"), null);
		assert.equal(normalizeExternalBrowserUrl("#anchor-only"), null);
	});

	it("neutralizes raw HTML tags in Markdown while preserving fenced and inline code spans verbatim", () => {
		const md = [
			'Hello <img src="https://evil.example/x" onerror="alert(1)"> and <script>evil()</script>',
			'Multi-line <img\nsrc="x" onerror="alert(2)">',
			"Table cell line1<br/>line2 and <br> line3.",
			"Inline `<img onerror=1>` stays literal.",
			"```html\n<script>console.log('keep in code block')</script>\n```",
			'Mid-line foo ``` bar\n<svg onload="alert(3)">\n```',
		].join("\n");
		const safe = neutralizeUnsafeRawHtmlInMarkdown(md);
		assert.ok(safe.includes("&lt;img src="));
		assert.ok(safe.includes("&lt;script&gt;evil()&lt;/script&gt;") || safe.includes("&lt;script>evil()&lt;/script>"));
		assert.ok(safe.includes('&lt;img\nsrc="x" onerror="alert(2)">'));
		assert.ok(safe.includes('&lt;svg onload="alert(3)">'));
		assert.ok(safe.includes("line1<br>line2 and <br> line3."));
		assert.ok(safe.includes("`<img onerror=1>`"));
		assert.ok(safe.includes("```html\n<script>console.log('keep in code block')</script>\n```"));

		// Linear O(N) performance guard against ReDoS on pathological inputs
		const t0 = Date.now();
		neutralizeUnsafeRawHtmlInMarkdown(`${"\n".repeat(25000)}a`);
		neutralizeUnsafeRawHtmlInMarkdown("<a".repeat(25000));
		classifySourceKind(`${"[".repeat(25000)}a`, true);
		assert.ok(Date.now() - t0 < 120);
	});

	it("strips leading and trailing decorative --- dividers (preventing Obsidian frontmatter from swallowing Section 1) while preserving inner --- and valid YAML frontmatter", () => {
		const sampleWithEdgeRules = [
			"---",
			"",
			"### 1. Advance Preparatory Work",
			"- Honor mobile signoff freeze: [ADR-010](file:///docs/010.md)",
			"",
			"---",
			"",
			"### 2. Required Adjustments",
			"",
			"---",
		].join("\n");
		const cleaned = neutralizeUnsafeRawHtmlInMarkdown(sampleWithEdgeRules);
		assert.ok(cleaned.startsWith("### 1. Advance Preparatory Work"));
		assert.ok(cleaned.includes("\n---\n\n### 2. Required Adjustments"));
		assert.ok(!cleaned.trimEnd().endsWith("---"));

		const realFrontmatter = [
			"---",
			"title: Architecture Note",
			"tags:",
			"  - ios",
			"  - intents",
			"---",
			"",
			"Body text.",
		].join("\n");
		assert.equal(neutralizeUnsafeRawHtmlInMarkdown(realFrontmatter), realFrontmatter);

		// Frontmatter + trailing decorative --- still strips only the trailing decorative ---
		assert.equal(
			neutralizeUnsafeRawHtmlInMarkdown(`${realFrontmatter}\n\n---`),
			realFrontmatter,
		);

		// Setext H2 underline (no blank line before ---) is preserved intact
		const setextH2 = "Section Heading\n---";
		assert.equal(neutralizeUnsafeRawHtmlInMarkdown(setextH2), setextH2);
	});

	it("enforces tag/attribute allowlist, removes script/template/img subtrees, and strips id/name/onclick/srcset/ping", () => {
		class MockEl implements SanitizableElementLike {
			tagName: string;
			attrs = new Map<string, string>();
			childList: MockEl[] = [];
			text = "";
			parent: MockEl | null = null;

			constructor(tagName: string, attrs: Record<string, string> = {}, children: MockEl[] = [], text = "") {
				this.tagName = tagName;
				for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
				for (const c of children) {
					c.parent = this;
					this.childList.push(c);
				}
				this.text = text;
			}

			get attributes() {
				return Array.from(this.attrs.entries()).map(([name, value]) => ({ name, value }));
			}

			get children() {
				return this.childList;
			}

			remove(): void {
				if (!this.parent) return;
				this.parent.childList = this.parent.childList.filter((c) => c !== this);
			}

			removeAttribute(name: string): void {
				this.attrs.delete(name);
			}

			setAttribute(name: string, value: string): void {
				this.attrs.set(name, value);
			}

			get innerHTML(): string {
				const inner =
					this.text +
					this.childList
						.map((c) => {
							const attrStr = Array.from(c.attrs.entries())
								.map(([k, v]) => ` ${k}="${v}"`)
								.join("");
							return `<${c.tagName.toLowerCase()}${attrStr}>${c.innerHTML}</${c.tagName.toLowerCase()}>`;
						})
						.join("");
				return inner;
			}
		}

		const root = new MockEl("DIV", {}, [
			new MockEl("SCRIPT", {}, [], "alert(1)"),
			new MockEl("TEMPLATE", {}, [new MockEl("IMG", { src: "x", onerror: "alert(2)" })]),
			new MockEl("IMG", { src: "https://track.example/p.png", srcset: "https://track.example/2x.png 2x" }),
			new MockEl(
				"P",
				{ id: "sourceInput", name: "clobber", onclick: "evil()", style: "position:fixed", class: "prose" },
				[
					new MockEl(
						"A",
						{ href: "https://obsidian.md", ping: "https://track.example/ping", onclick: "steal()" },
						[],
						"Docs",
					),
					new MockEl("A", { href: "javascript:alert(3)" }, [], "BadLink"),
				],
			),
		]);

		const html = sanitizeRenderedDomInPlace(root);
		assert.ok(!html.includes("<script"));
		assert.ok(!html.includes("<template"));
		assert.ok(!html.includes("<img"));
		assert.ok(!html.includes("id="));
		assert.ok(!html.includes("name="));
		assert.ok(!html.includes("onclick="));
		assert.ok(!html.includes("style="));
		assert.ok(!html.includes("ping="));
		assert.ok(!html.includes("javascript:"));
		assert.equal(
			html,
			'<p class="prose"><a href="https://obsidian.md" rel="noopener noreferrer">Docs</a><a>BadLink</a></p>',
		);
	});
});

describe("OpenAI & Anthropic SSE streaming client & prompt builder", () => {
	it("streams OpenAI SSE deltas, strips <think> tags, and retries once without reasoning_effort on 400", async () => {
		let calls = 0;
		const mockFetch = async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			calls += 1;
			const bodyObj = JSON.parse(String(init?.body ?? "{}"));
			if (calls === 1 && bodyObj.reasoning_effort) {
				return new Response(
					JSON.stringify({ error: { message: "Unrecognized request argument: reasoning_effort" } }),
					{ status: 400 },
				);
			}
			const sse = [
				'data: {"choices":[{"delta":{"content":"<think>internal</think>你好"}}]}\n\n',
				'data: {"choices":[{"delta":{"content":"，世界！"},"finish_reason":"stop"}]}\n\n',
				"data: [DONE]\n\n",
			].join("");
			return new Response(sse, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		};

		const conn = resolveConnection(makeSettings({ reasoningEffort: "low" }), {
			anthropic: null,
			custom: "k",
		});
		const msgs = buildTranslationMessages(
			"Hello, [[World]] with $x^2$!",
			"text",
			"en",
			"zh-Hans",
			DEFAULT_SETTINGS.translationCustomPrompt,
		);
		const deltas: string[] = [];
		const job = streamCompletion(conn, msgs, (d) => deltas.push(d), mockFetch);
		const res = await job.result;
		assert.equal(calls, 2);
		assert.equal(res.text, "你好，世界！");
		assert.equal(stripThinking("<think>abc</think>  Result"), "Result");
	});

	it("classifies 401 as auth config error", async () => {
		const mockFetch = async (): Promise<Response> =>
			new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 401 });
		const conn = resolveConnection(makeSettings(), { anthropic: null, custom: "bad" });
		const job = streamCompletion(conn, [{ role: "user", content: "hi" }], () => {}, mockFetch);
		await assert.rejects(
			() => job.result,
			(err: unknown) => err instanceof ApiError && err.kind === "auth" && err.isConfigOrAuthError,
		);
	});

	it("differentiates dedupKey across target languages", () => {
		const h = computeContentHash("hello");
		assert.notEqual(computeDedupKey("term", "zh-Hans", h), computeDedupKey("term", "ja", h));
	});

	it("rejects premature SSE EOF without completion marker and surfaces finish_reason=length truncation", async () => {
		const prematureFetch = async (): Promise<Response> =>
			new Response('data: {"choices":[{"delta":{"content":"Partial output"}}]}\n\n', {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		const conn = resolveConnection(makeSettings(), { anthropic: null, custom: "k" });
		const prematureJob = streamCompletion(conn, [{ role: "user", content: "hi" }], () => {}, prematureFetch);
		await assert.rejects(
			() => prematureJob.result,
			(err: unknown) => err instanceof ApiError && err.kind === "stream",
		);

		const truncatedFetch = async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			assert.equal(init?.redirect, "error");
			return new Response(
				[
					'data: {"choices":[{"delta":{"content":"Cut off"},"finish_reason":"length"}]}\n\n',
					"data: [DONE]\n\n",
				].join(""),
				{ status: 200, headers: { "content-type": "text/event-stream" } },
			);
		};
		const truncatedJob = streamCompletion(conn, [{ role: "user", content: "hi" }], () => {}, truncatedFetch);
		const truncatedRes = await truncatedJob.result;
		assert.equal(truncatedRes.text, "Cut off");
		assert.equal(truncatedRes.truncated, true);
	});

	it("rejects stalled SSE stream with ApiError(timeout) before reader.cancel() can resolve EOF", async () => {
		const stalledStream = new ReadableStream<Uint8Array>({
			start() {
				// Never enqueue or close.
			},
		});
		const controller = new AbortController();
		await assert.rejects(
			async () => {
				for await (const _chunk of sseData(stalledStream, controller.signal, 35)) {
					// unreachable
				}
			},
			(err: unknown) => err instanceof ApiError && err.kind === "timeout",
		);
	});

	it("keeps secretGuard.blocked intact when single-request bypassSecretGuard fails config check", () => {
		const store = new FloatingSessionStore();
		const badSettings = makeSettings({ model: "" });
		const { snapshot, guard } = store.buildSnapshot("sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456", badSettings);
		assert.equal(guard.blocked, true);

		const session = store.createSession({
			snapshot,
			guard,
			settings: badSettings,
			incognito: false,
		});
		assert.equal(session.status, "gated");

		// Bypassing once with invalid config errors out, but must NOT permanently disable secretGuard.blocked!
		store.startTranslation(session.sessionId, badSettings, { anthropic: null, custom: "k" }, undefined, true);
		assert.equal(session.status, "error");
		assert.equal(session.secretGuard?.blocked, true);

		// Subsequent non-bypassed retry must re-gate!
		const fixedSettings = makeSettings({ model: "zai-coding/glm-5.3-flash" });
		store.startTranslation(session.sessionId, fixedSettings, { anthropic: null, custom: "k" });
		assert.equal(session.status, "gated");
	});
});

describe("cursor-anchored floating card positioning", () => {
	const workArea = { x: 0, y: 0, width: 3072, height: 1152 };
	const cardSize = { width: 420, height: 500 };

	it("places card directly beside cursor (+12, +14) when inside workArea", () => {
		const pos = computeCursorAnchoredPosition({
			cursor: { x: 900, y: 320 },
			workArea,
			cardSize,
		});
		assert.deepEqual(pos, {
			x: 900 + CURSOR_OFFSET_X,
			y: 320 + CURSOR_OFFSET_Y,
		});
	});

	it("clamps card cleanly inside right/bottom workArea edges and supports negative multi-monitor coordinates", () => {
		const bottomRight = computeCursorAnchoredPosition({
			cursor: { x: 2980, y: 1080 },
			workArea,
			cardSize,
		});
		assert.deepEqual(bottomRight, {
			x: 3072 - 420 - SCREEN_EDGE_MARGIN,
			y: 1152 - 500 - SCREEN_EDGE_MARGIN,
		});

		const leftMonitor = { x: -1920, y: 0, width: 1920, height: 1040 };
		const negPos = computeCursorAnchoredPosition({
			cursor: { x: -1400, y: 200 },
			workArea: leftMonitor,
			cardSize,
		});
		assert.deepEqual(negPos, { x: -1400 + CURSOR_OFFSET_X, y: 200 + CURSOR_OFFSET_Y });
	});

	it("nudges parallel card by +24px only when another open card already occupies the cursor anchor", () => {
		const first = computeCursorAnchoredPosition({
			cursor: { x: 600, y: 250 },
			workArea,
			cardSize,
		});
		const second = computeCursorAnchoredPosition({
			cursor: { x: 600, y: 250 },
			workArea,
			cardSize,
			existingCardBounds: [{ x: first.x, y: first.y, width: 420, height: 500 }],
		});
		assert.deepEqual(second, {
			x: first.x + CASCADE_STEP_PX,
			y: first.y + CASCADE_STEP_PX,
		});
	});
});

describe("URL & code block skip translation option (default enabled)", () => {
	it("is enabled by default in DEFAULT_SETTINGS and skips LLM calls for standalone URLs and code blocks", () => {
		assert.equal(DEFAULT_SETTINGS.skipUrlAndCodeTranslation, true);
		assert.equal(shouldSkipAutoTranslation("url", DEFAULT_SETTINGS), true);
		assert.equal(shouldSkipAutoTranslation("code", DEFAULT_SETTINGS), true);
		assert.equal(shouldSkipAutoTranslation("text", DEFAULT_SETTINGS), false);
		assert.equal(shouldSkipAutoTranslation("term", DEFAULT_SETTINGS), false);

		const store = new FloatingSessionStore();
		const settings = makeSettings(); // skipUrlAndCodeTranslation === true by default
		let fetchCalled = false;
		const failIfCalledFetch = async (): Promise<Response> => {
			fetchCalled = true;
			throw new Error("Fetch must not be called when skipping URL/code translation");
		};

		// 1. Standalone URL -> skipped with zero network calls
		const urlBuilt = store.buildSnapshot("https://help.obsidian.md/Home", settings);
		assert.equal(urlBuilt.snapshot.kind, "url");
		const urlSess = store.createSession({
			snapshot: urlBuilt.snapshot,
			guard: urlBuilt.guard,
			settings,
			incognito: false,
		});
		store.startTranslation(urlSess.sessionId, settings, { anthropic: null, custom: "k" }, failIfCalledFetch);
		assert.equal(fetchCalled, false);
		assert.equal(urlSess.status, "done");
		assert.equal(urlSess.modelUsed, "Skipped (URL)");
		assert.equal(urlSess.translatedText, "https://help.obsidian.md/Home");

		// 2. Code block -> skipped and wrapped as fenced Markdown code block with zero network calls
		const codeSrc = "function greet(name: string) {\n  return `Hello ${name}`;\n}";
		const codeBuilt = store.buildSnapshot(codeSrc, settings);
		assert.equal(codeBuilt.snapshot.kind, "code");
		const codeSess = store.createSession({
			snapshot: codeBuilt.snapshot,
			guard: codeBuilt.guard,
			settings,
			incognito: false,
		});
		store.startTranslation(codeSess.sessionId, settings, { anthropic: null, custom: "k" }, failIfCalledFetch);
		assert.equal(fetchCalled, false);
		assert.equal(codeSess.status, "done");
		assert.equal(codeSess.modelUsed, "Skipped (Code)");
		assert.equal(codeSess.translatedText, formatSkippedSourceMarkdown(codeSrc, "code"));
		assert.ok(codeSess.translatedText.startsWith("```\nfunction greet"));

		// Pre-fenced single block stays intact, while mismatched/embedded fences expand safely
		const preFenced = "```ts\nconst x = 1;\n```";
		assert.equal(formatSkippedSourceMarkdown(preFenced, "code"), preFenced);
		const mismatched = "```js\nconst a = 1;\n~~~\nconst b = 2;\n~~~";
		assert.ok(formatSkippedSourceMarkdown(mismatched, "code").startsWith("````\n"));
	});

	it("sends URLs and code blocks to the LLM when skipUrlAndCodeTranslation is disabled in settings", async () => {
		const store = new FloatingSessionStore();
		const settings = makeSettings({ skipUrlAndCodeTranslation: false });
		let fetchCalls = 0;
		const mockFetch = async (): Promise<Response> => {
			fetchCalls += 1;
			return new Response(
				[
					'data: {"choices":[{"delta":{"content":"URL explanation"},"finish_reason":"stop"}]}\n\n',
					"data: [DONE]\n\n",
				].join(""),
				{ status: 200, headers: { "content-type": "text/event-stream" } },
			);
		};

		const urlBuilt = store.buildSnapshot("https://help.obsidian.md/Home", settings);
		const urlSess = store.createSession({
			snapshot: urlBuilt.snapshot,
			guard: urlBuilt.guard,
			settings,
			incognito: false,
		});
		store.startTranslation(urlSess.sessionId, settings, { anthropic: null, custom: "k" }, mockFetch);
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(fetchCalls, 1);
		assert.equal(urlSess.status, "done");
		assert.equal(urlSess.translatedText, "URL explanation");
	});

	it("classifies complex technical architecture Markdown (headings, GFM tables, file:// links, {uuid}, inline code) as 'text' instead of 'code'", () => {
		const architectureSample = [
			"---",
			"### 1. Advance Preparatory Work (Before Writing iOS Code)",
			"1. **Define the Intent & Entity Catalog (Domain → Apple Primitives)**",
			"   - Map our core domain objects to `AppEntity` (`@AppIntent(schema:)`): `Project`, `Asset` (ADR-018).",
			"   - Honor [ADR-010](file:///home/newpcfuli/.gemini/antigravity/docs/adr/010.md) and `/projects/{uuid}`.",
			"---",
			"### 2. Required Adjustments to Our Current System Architecture",
			"| # | Area | Verified Current State in Repo | Why App Intents Needs a Change | Concrete Architectural Adjustment |",
			"|---|---|---|---|---|",
			"| 1 | **Authentication** | [settings.py](file:///home/newpcfuli/backend/settings.py) enables `JWTAuthentication`, `{user, project, task}` | Silent refresh from Keychain | Mount `/api/auth/` endpoints |",
		].join("\n");

		assert.equal(classifySourceKind(architectureSample, true), "text");
		assert.equal(shouldSkipAutoTranslation(classifySourceKind(architectureSample, true), DEFAULT_SETTINGS), false);

		// Even a standalone Markdown bullet section with `[ADR](file:///...)` and `{uuid}` without headings must be 'text'
		const bulletOnlySection = [
			"- Honor [ADR-010](file:///home/newpcfuli/adr/010.md) and [ADR-016](file:///home/newpcfuli/adr/016.md).",
			"- Provision Universal Links (`/projects/{uuid}`, `/assets/{uuid}`, `/tasks/{uuid}`) for `OpenIntent`.",
		].join("\n");
		assert.equal(classifySourceKind(bulletOnlySection, true), "text");

		// Unfenced Python/shell code starting with a `# comment` must STILL classify as 'code'
		const pythonWithComment = ["# Initialize module", "import os", "def run_worker():", "    return os.getcwd()"].join("\n");
		assert.equal(classifySourceKind(pythonWithComment, true), "code");

		// Two separate fenced code blocks separated by prose must classify as 'text', not a single outer code fence
		const mixedFencesAndProse = [
			"```ts",
			"const a = 1;",
			"```",
			"",
			"Please translate this explanatory paragraph between the two code blocks.",
			"",
			"```ts",
			"const b = 2;",
			"```",
		].join("\n");
		assert.equal(classifySourceKind(mixedFencesAndProse, true), "text");
	});
});

describe("available model list discovery & provider grouping", () => {
	it("resolves endpoint connection even when model is empty while resolveConnection still requires a model", () => {
		const emptyModelSettings = makeSettings({
			apiFormat: "openai",
			endpoint: "http://127.0.0.1:8318/v1",
			model: "   ",
		});
		const epConn = resolveEndpointConnection(emptyModelSettings, {
			anthropic: null,
			custom: "secret-token",
		});
		assert.equal(epConn.endpoint, "http://127.0.0.1:8318/v1");
		assert.equal(epConn.apiKey, "secret-token");
		assert.throws(() => resolveConnection(emptyModelSettings, { anthropic: null, custom: "secret-token" }), ConfigError);
	});

	it("fetches OpenAI-compatible /models, extracts owned_by & slash providers, and groups deterministically", async () => {
		const epConn = resolveEndpointConnection(
			makeSettings({ apiFormat: "openai", endpoint: "http://127.0.0.1:8318/v1", model: "" }),
			{ anthropic: null, custom: "proxy-key" },
		);
		let capturedUrl = "";
		let capturedAuth = "";
		let capturedContentType: string | undefined;

		const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			capturedUrl = String(input);
			const hdrs = (init?.headers ?? {}) as Record<string, string>;
			capturedAuth = hdrs.Authorization ?? "";
			capturedContentType = hdrs["Content-Type"];
			return new Response(
				JSON.stringify({
					object: "list",
					data: [
						{ id: "glm-5.3-flashx", object: "model", owned_by: "zai-coding" },
						{ id: "gemini-4-carbon", object: "model", owned_by: "google" },
						{ id: "deepseek-flash", object: "model", owned_by: "openai" },
						{ id: "zai-coding/glm-5.4", object: "model", owned_by: "system" },
					],
				}),
				{ status: 200 },
			);
		};

		const models = await listAvailableModels(epConn, mockFetch);
		assert.equal(capturedUrl, "http://127.0.0.1:8318/v1/models");
		assert.equal(capturedAuth, "Bearer proxy-key");
		assert.equal(capturedContentType, undefined);
		assert.equal(models.length, 4);

		const groups = groupModelsByProvider(models);
		assert.deepEqual(
			groups.map((g) => [g.provider, g.models.map((m) => m.id)]),
			[
				["google", ["gemini-4-carbon"]],
				["openai", ["deepseek-flash"]],
				["zai-coding", ["glm-5.3-flashx", "zai-coding/glm-5.4"]],
			],
		);
	});

	it("paginates Anthropic /v1/models with after_id, rejects HTTP redirects, and surfaces 401 auth errors", async () => {
		const anthropicConn = resolveEndpointConnection(
			makeSettings({ apiFormat: "anthropic", endpoint: "https://api.anthropic.com", model: "" }),
			{ anthropic: "sk-ant-key", custom: null },
		);

		const requestedUrls: string[] = [];
		const paginatedFetch = async (input: RequestInfo | URL): Promise<Response> => {
			const url = String(input);
			requestedUrls.push(url);
			if (!url.includes("after_id=")) {
				return new Response(
					JSON.stringify({
						data: [{ id: "claude-sonnet-4-6", display_name: "Claude Sonnet 4.6" }],
						has_more: true,
						last_id: "claude-sonnet-4-6",
					}),
					{ status: 200 },
				);
			}
			return new Response(
				JSON.stringify({
					data: [{ id: "claude-haiku-4-5", display_name: "Claude Haiku 4.5" }],
					has_more: false,
					last_id: "claude-haiku-4-5",
				}),
				{ status: 200 },
			);
		};

		const anthropicModels = await listAvailableModels(anthropicConn, paginatedFetch);
		assert.equal(requestedUrls.length, 2);
		assert.ok(requestedUrls[1].includes("after_id=claude-sonnet-4-6"));
		assert.deepEqual(
			anthropicModels.map((m) => [m.id, m.provider, m.displayName]),
			[
				["claude-haiku-4-5", "anthropic", "Claude Haiku 4.5"],
				["claude-sonnet-4-6", "anthropic", "Claude Sonnet 4.6"],
			],
		);

		await assert.rejects(
			() =>
				listAvailableModels(anthropicConn, async () => new Response("", { status: 302 })),
			(err: unknown) => err instanceof ApiError && err.kind === "bad_request" && /redirect/i.test(err.message),
		);

		await assert.rejects(
			() =>
				listAvailableModels(anthropicConn, async () => {
					throw new TypeError("HTTP redirect (302) disallowed for credentialed API request");
				}),
			(err: unknown) => err instanceof ApiError && err.kind === "bad_request" && /redirect/i.test(err.message),
		);

		await assert.rejects(
			() =>
				listAvailableModels(
					anthropicConn,
					async () =>
						new Response(JSON.stringify({ error: { message: "Invalid API key" } }), {
							status: 401,
						}),
				),
			(err: unknown) => err instanceof ApiError && err.kind === "auth" && /Invalid API key/.test(err.message),
		);

		// Custom Anthropic gateway returning 404 on /v1/models falls back to /models across paginated requests
		const customAnthropicConn = resolveEndpointConnection(
			makeSettings({ apiFormat: "anthropic", endpoint: "https://proxy.example.com", model: "" }),
			{ anthropic: null, custom: "proxy-secret" },
		);
		const fallbackUrls: string[] = [];
		const fallbackModels = await listAvailableModels(customAnthropicConn, async (input) => {
			const url = String(input);
			fallbackUrls.push(url);
			if (url.includes("/v1/models")) {
				return new Response("Not Found", { status: 404 });
			}
			if (!url.includes("after_id=")) {
				return new Response(
					JSON.stringify({
						data: [{ id: "m1", owned_by: "OpenAI" }],
						has_more: true,
						last_id: "m1",
					}),
					{ status: 200 },
				);
			}
			return new Response(
				JSON.stringify({
					data: [{ id: "m2", owned_by: "openai" }],
					has_more: false,
					last_id: "m2",
				}),
				{ status: 200 },
			);
		});
		assert.deepEqual(fallbackUrls, [
			"https://proxy.example.com/v1/models?limit=1000",
			"https://proxy.example.com/models",
			"https://proxy.example.com/models?limit=1000&after_id=m1",
		]);
		const mergedGroups = groupModelsByProvider(fallbackModels);
		assert.equal(mergedGroups.length, 1);
		assert.deepEqual(mergedGroups[0].models.map((m) => m.id), ["m1", "m2"]);

		assert.deepEqual(
			parseAvailableModelsPayload({ models: ["qwen3:8b", { name: "llama3.3:70b" }] }).map((m) => m.id),
			["llama3.3:70b", "qwen3:8b"],
		);
	});
});

describe("resizable floating card dimensions & custom-base proportional zoom", () => {
	it("clamps base dimensions safely and scales proportionally from user-resized base dimensions", () => {
		assert.deepEqual(clampCardBaseDimensions(undefined, undefined), {
			width: CARD_BASE_WIDTH,
			height: CARD_BASE_HEIGHT,
		});
		assert.deepEqual(clampCardBaseDimensions(120, 80), {
			width: CARD_MIN_WIDTH,
			height: CARD_MIN_HEIGHT,
		});
		assert.deepEqual(clampCardBaseDimensions(9999, 9999), {
			width: CARD_MAX_BASE_WIDTH,
			height: CARD_MAX_BASE_HEIGHT,
		});

		// Default auto-proportional mode (lockOuterSize = false): outer window scales with zoom factor
		const zoomedAuto = computeScaledCardDimensions(120, CARD_BASE_WIDTH, CARD_BASE_HEIGHT, false);
		assert.equal(zoomedAuto.scalePct, 120);
		assert.equal(zoomedAuto.factor, 1.2);
		assert.equal(zoomedAuto.width, Math.round(CARD_BASE_WIDTH * 1.2));
		assert.equal(zoomedAuto.height, Math.round(CARD_BASE_HEIGHT * 1.2));

		// Custom user-resized mode (lockOuterSize = true): outer window stays fixed at exact dragged W x H across all zoom levels!
		for (const pct of [70, 90, 100, 130, 160, 200]) {
			const locked = computeScaledCardDimensions(pct, 860, 620, true);
			assert.equal(locked.scalePct, pct);
			assert.equal(locked.factor, pct / 100);
			assert.equal(locked.width, 860);
			assert.equal(locked.height, 620);
		}

		// Minimum width/height floor holds even when zooming down to 70%
		const zoomedMin = computeScaledCardDimensions(70, CARD_MIN_WIDTH, CARD_MIN_HEIGHT);
		assert.equal(zoomedMin.width, CARD_MIN_WIDTH);
		assert.equal(zoomedMin.height, CARD_MIN_HEIGHT);

		// WorkArea clamping constrains oversized 200%-zoomed windows inside display workArea
		const clampedToDisplay = clampCardDimensionsToWorkArea(
			{ width: 3200, height: 2400 },
			{ width: 1920, height: 1080 },
		);
		assert.deepEqual(clampedToDisplay, {
			width: 1920 - SCREEN_EDGE_MARGIN * 2,
			height: 1080 - SCREEN_EDGE_MARGIN * 2,
		});

		// Programmatic resize echo detection ignores <= 3 DIP OS DPI-rounding echoes but detects real user drags
		assert.equal(isProgrammaticResizeEcho({ width: 550, height: 501 }, { width: 548, height: 500 }), true);
		assert.equal(isProgrammaticResizeEcho({ width: 720, height: 580 }, { width: 548, height: 500 }), false);
		assert.equal(isProgrammaticResizeEcho({ width: 548, height: 500 }, null), false);
	});
});

describe("translated text font-size zoom bounds & dimmer stepping", () => {
	it("clamps translated text scale between sensible min/max limits and steps accurately", () => {
		assert.equal(DEFAULT_SETTINGS.translationTextScalePct, TEXT_ZOOM_DEFAULT_PCT);
		assert.equal(clampTranslatedTextScalePct(undefined), 100);
		assert.equal(clampTranslatedTextScalePct(Number.NaN), 100);
		assert.equal(clampTranslatedTextScalePct(0), 100);
		assert.equal(clampTranslatedTextScalePct(40), TEXT_ZOOM_MIN_PCT);
		assert.equal(clampTranslatedTextScalePct(350), TEXT_ZOOM_MAX_PCT);
		assert.equal(clampTranslatedTextScalePct(130), 130);

		assert.equal(stepTranslatedTextScalePct(100, TEXT_ZOOM_STEP_PCT), 110);
		assert.equal(stepTranslatedTextScalePct(100, -TEXT_ZOOM_STEP_PCT), 90);
		assert.equal(stepTranslatedTextScalePct(TEXT_ZOOM_MIN_PCT, -TEXT_ZOOM_STEP_PCT), TEXT_ZOOM_MIN_PCT);
		assert.equal(stepTranslatedTextScalePct(TEXT_ZOOM_MAX_PCT, TEXT_ZOOM_STEP_PCT), TEXT_ZOOM_MAX_PCT);

		assert.equal(computeTranslatedTextFontPx(100), TRANSLATED_TEXT_BASE_FONT_PX);
		assert.equal(computeTranslatedTextFontPx(TEXT_ZOOM_MIN_PCT), 11.04);
		assert.equal(computeTranslatedTextFontPx(TEXT_ZOOM_MAX_PCT), 27.6);
	});
});

describe("remembered floating card position validation, echo guard & restoration", () => {
	const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
	const cardSize = { width: 548, height: 500 };

	it("validates saved card coordinates including negative multi-monitor coordinates", () => {
		assert.equal(isValidSavedCardCoordinate(0), true);
		assert.equal(isValidSavedCardCoordinate(-1920), true);
		assert.equal(isValidSavedCardCoordinate(CARD_POS_MIN_COORD), true);
		assert.equal(isValidSavedCardCoordinate(CARD_POS_MAX_COORD), true);

		assert.equal(isValidSavedCardCoordinate(CARD_POS_MIN_COORD - 1), false);
		assert.equal(isValidSavedCardCoordinate(CARD_POS_MAX_COORD + 1), false);
		assert.equal(isValidSavedCardCoordinate(Number.NaN), false);
		assert.equal(isValidSavedCardCoordinate(Number.POSITIVE_INFINITY), false);
		assert.equal(isValidSavedCardCoordinate("100"), false);
		assert.equal(isValidSavedCardCoordinate(null), false);
		assert.equal(isValidSavedCardCoordinate(undefined), false);
	});

	it("detects programmatic move echoes within toleranceDip while distinguishing real user drags", () => {
		assert.equal(isProgrammaticMoveEcho({ x: 400, y: 300 }, null), false);
		assert.equal(isProgrammaticMoveEcho({ x: 400, y: 300 }, { x: 400, y: 300 }), true);
		assert.equal(isProgrammaticMoveEcho({ x: 403, y: 297 }, { x: 400, y: 300 }), true);
		assert.equal(isProgrammaticMoveEcho({ x: 404, y: 300 }, { x: 400, y: 300 }), false);
		assert.equal(isProgrammaticMoveEcho({ x: 400, y: 305 }, { x: 400, y: 300 }), false);
	});

	it("restores exact saved position inside monitor workArea, supports negative coordinates, clamps unplugged off-screen positions, and cascades on sibling overlap", () => {
		// 1. 1:1 exact restoration inside monitor workArea
		const exact = computeRememberedCardPosition({
			savedPosition: { x: 320, y: 180 },
			workArea,
			cardSize,
		});
		assert.deepEqual(exact, { position: { x: 320, y: 180 }, cascaded: false });

		// 2. Negative secondary-monitor coordinates
		const leftMonitor = { x: -1920, y: 0, width: 1920, height: 1040 };
		const negExact = computeRememberedCardPosition({
			savedPosition: { x: -1450, y: 120 },
			workArea: leftMonitor,
			cardSize,
		});
		assert.deepEqual(negExact, { position: { x: -1450, y: 120 }, cascaded: false });

		// 3. Off-screen unplugged-monitor clamping (0px margin inside workArea)
		const clamped = computeRememberedCardPosition({
			savedPosition: { x: 3400, y: -400 },
			workArea,
			cardSize,
		});
		assert.deepEqual(clamped, {
			position: { x: 1920 - 548, y: 0 },
			cascaded: false,
		});

		// 4. +24px cascade when a sibling card occupies the saved position, and +48px when two siblings occupy step 0 & step 1
		const cascaded = computeRememberedCardPosition({
			savedPosition: { x: 320, y: 180 },
			workArea,
			cardSize,
			existingCardBounds: [{ x: 325, y: 182, width: 548, height: 500 }],
		});
		assert.deepEqual(cascaded, {
			position: { x: 320 + CASCADE_STEP_PX, y: 180 + CASCADE_STEP_PX },
			cascaded: true,
		});

		const multiCascaded = computeRememberedCardPosition({
			savedPosition: { x: 320, y: 180 },
			workArea,
			cardSize,
			existingCardBounds: [
				{ x: 320, y: 180, width: 548, height: 500 },
				{ x: 320 + CASCADE_STEP_PX, y: 180 + CASCADE_STEP_PX, width: 548, height: 500 },
			],
		});
		assert.deepEqual(multiCascaded, {
			position: { x: 320 + CASCADE_STEP_PX * 2, y: 180 + CASCADE_STEP_PX * 2 },
			cascaded: true,
		});

		// 5. Edge-flush (0, 0) 1:1 restoration & bottom-right corner saturation (cascaded stays false when clamped spot cannot shift)
		const edgeFlush = computeRememberedCardPosition({
			savedPosition: { x: 0, y: 0 },
			workArea,
			cardSize,
		});
		assert.deepEqual(edgeFlush, { position: { x: 0, y: 0 }, cascaded: false });

		const maxCornerX = workArea.width - cardSize.width;
		const maxCornerY = workArea.height - cardSize.height;
		const cornerSaturated = computeRememberedCardPosition({
			savedPosition: { x: maxCornerX, y: maxCornerY },
			workArea,
			cardSize,
			existingCardBounds: [{ x: maxCornerX, y: maxCornerY, width: 548, height: 500 }],
		});
		assert.deepEqual(cornerSaturated, {
			position: { x: maxCornerX, y: maxCornerY },
			cascaded: false,
		});
	});
});


describe("unified Selection Assistant + Floating Companion integration", () => {
	it("hydrates floating settings and enforces bounds on custom size, text zoom, coordinates, and concurrency", () => {
		const hydrated = hydrateSettings(
			{
				floatingCardCustomSize: true,
				floatingCardWidth: 922,
				floatingCardHeight: 607,
				translationTextScalePct: 130,
				floatingCardHasSavedPosition: true,
				floatingCardX: 120.4,
				floatingCardY: -45.6,
				maxConcurrentWindows: 99,
				defaultFontScalePct: 250,
				reasoningEffort: "high",
				floatingThemeMode: "light",
				bypassProcesses: ["Blender.exe", "blender", "  GIMP.APP  "],
			},
			undefined,
		).settings;

		assert.equal(hydrated.floatingCardCustomSize, true);
		assert.equal(hydrated.floatingCardWidth, 922);
		assert.equal(hydrated.floatingCardHeight, 607);
		assert.equal(hydrated.translationTextScalePct, 130);
		assert.equal(hydrated.floatingCardHasSavedPosition, true);
		assert.equal(hydrated.floatingCardX, 120);
		assert.equal(hydrated.floatingCardY, -46);
		assert.equal(hydrated.maxConcurrentWindows, 20);
		assert.equal(hydrated.defaultFontScalePct, 200);
		assert.equal(hydrated.reasoningEffort, "high");
		assert.equal(hydrated.floatingThemeMode, "light");
		assert.deepEqual(hydrated.bypassProcesses, ["blender", "gimp"]);
	});

	it("migrates legacy floating-companion preferences once without overwriting explicit saved keys", () => {
		const saved = {
			globalHotkey: "Alt+Shift+Q",
			apiKeySecret: "official-ant-secret",
			customApiKeySecret: "proxy-custom-secret",
		};
		const base = hydrateSettings(saved, undefined).settings;
		const legacy = {
			globalHotkey: "Alt+A",
			floatingCardCustomSize: true,
			floatingCardWidth: 922,
			floatingCardHeight: 607,
			translationTextScalePct: 130,
			floatingCardHasSavedPosition: true,
			floatingCardX: 300,
			floatingCardY: 200,
			bypassProcesses: ["blender", "houdini"],
			anthropicApiKeySecret: "should-not-overwrite-apiKeySecret",
			customApiKeySecret: "should-not-overwrite-custom",
		};

		const migrated = migrateLegacyFloatingSettings(saved, base, legacy, undefined);
		assert.equal(migrated.migrated, true);
		assert.equal(migrated.settings.migratedFromFloatingCompanion, true);
		assert.equal(migrated.settings.globalHotkey, "Alt+Shift+Q");
		assert.equal(migrated.settings.apiKeySecret, "official-ant-secret");
		assert.equal(migrated.settings.customApiKeySecret, "proxy-custom-secret");
		assert.equal(migrated.settings.floatingCardCustomSize, true);
		assert.equal(migrated.settings.floatingCardWidth, 922);
		assert.equal(migrated.settings.floatingCardHeight, 607);
		assert.equal(migrated.settings.translationTextScalePct, 130);
		assert.equal(migrated.settings.floatingCardHasSavedPosition, true);
		assert.equal(migrated.settings.floatingCardX, 300);
		assert.equal(migrated.settings.floatingCardY, 200);
		assert.deepEqual(migrated.settings.bypassProcesses, ["blender", "houdini"]);

		const noCross = resolveEndpointConnection(
			{ apiFormat: "anthropic", endpoint: "https://api.anthropic.com" },
			{ anthropic: "sk-ant-only", custom: "sk-custom-only" },
		);
		assert.equal(noCross.official, true);
		assert.equal(noCross.apiKey, "sk-ant-only");
	});

	it("includes floatingHotkey* and floatingBypassProcesses in buildConfigurePayload", () => {
		const payload = buildConfigurePayload(
			{
				...UNIFIED_DEFAULT_SETTINGS,
				globalHotkey: "alt + a",
				globalHotkeyEnabled: true,
				enableGlobalHotkeyInThisVault: true,
				bypassProcesses: ["Blender.exe", "maya"],
			},
			"dark",
			"/tmp/pics",
		);
		assert.equal(payload.floatingHotkeyEnabled, true);
		assert.equal(payload.floatingHotkey, "Alt+A");
		assert.equal(payload.floatingHotkeyCtrl, false);
		assert.equal(payload.floatingHotkeyAlt, true);
		assert.equal(payload.floatingHotkeyShift, false);
		assert.equal(payload.floatingHotkeyWin, false);
		assert.equal(payload.floatingHotkeyVk, 0x41);
		assert.deepEqual(payload.floatingBypassProcesses, ["blender", "maya"]);

		const disabled = buildConfigurePayload(
			{
				...UNIFIED_DEFAULT_SETTINGS,
				globalHotkeyEnabled: true,
				enableGlobalHotkeyInThisVault: false,
			},
			"light",
			"/tmp/pics",
		);
		assert.equal(disabled.floatingHotkeyEnabled, false);
	});

	it("appends active translation skills into floating buildTranslationMessages", () => {
		const msgs = buildTranslationMessages("Hello world", "text", "en", "zh-Hans", "Keep acronyms.", [
			{ name: "Concise", content: "Use crisp engineering Chinese." },
		]);
		assert.ok(msgs[0].content.includes("Keep acronyms."));
		assert.ok(msgs[0].content.includes("Active translation skills:"));
		assert.ok(msgs[0].content.includes("### Skill: Concise"));
		assert.ok(msgs[0].content.includes("Use crisp engineering Chinese."));
	});

	it("Finding #1 & Version Sync: ships floating-preload.cjs in release.yml, self-heals missing preload file, and aligns 1.1.0 metadata", () => {
		const repoRoot = path.resolve(import.meta.dirname, "..");
		const releaseYml = readFileSync(path.join(repoRoot, ".github/workflows/release.yml"), "utf8");
		assert.ok(releaseYml.includes("dist/floating-preload.cjs"));
		const diskPreload = readFileSync(path.join(repoRoot, "floating-preload.cjs"), "utf8");
		assert.equal(FLOATING_PRELOAD_CJS_SOURCE.replace(/\r\n/g, "\n"), diskPreload.replace(/\r\n/g, "\n"));

		const manifest = JSON.parse(readFileSync(path.join(repoRoot, "manifest.json"), "utf8")) as {
			version: string;
			minAppVersion: string;
		};
		const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
			version: string;
		};
		const pkgLock = JSON.parse(readFileSync(path.join(repoRoot, "package-lock.json"), "utf8")) as {
			version: string;
			packages?: Record<string, { version?: string }>;
		};
		const versions = JSON.parse(readFileSync(path.join(repoRoot, "versions.json"), "utf8")) as Record<
			string,
			string
		>;
		assert.equal(manifest.version, "1.1.0");
		assert.equal(pkg.version, "1.1.0");
		assert.equal(pkgLock.version, "1.1.0");
		assert.equal(pkgLock.packages?.[""]?.version, "1.1.0");
		assert.equal(versions["1.1.0"], manifest.minAppVersion);

		const tmpDir = mkdtempSync(path.join(os.tmpdir(), "sa-preload-test-"));
		try {
			const targetPreload = path.join(tmpDir, "nested", "floating-preload.cjs");
			assert.equal(existsSync(targetPreload), false);
			assert.equal(ensureFloatingPreloadFile(targetPreload), true);
			assert.equal(existsSync(targetPreload), true);
			assert.equal(readFileSync(targetPreload, "utf8"), FLOATING_PRELOAD_CJS_SOURCE);
		} finally {
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it("Finding #2: binds replaceObsidianSelection to immutable target snapshot and rejects changed selections, tabs, or windows", () => {
		const g = globalThis as unknown as {
			window?: unknown;
			activeWindow?: unknown;
			Event?: typeof Event;
		};
		const prevWin = g.window;
		const prevActiveWin = g.activeWindow;
		try {
			// 1. Input element snapshot verification
			const inputEl = {
				tagName: "TEXTAREA",
				type: "textarea",
				value: "Alpha Beta Gamma",
				selectionStart: 6,
				selectionEnd: 10,
				readOnly: false,
				disabled: false,
				focus() {},
				setRangeText(rep: string, s: number, e: number) {
					this.value = this.value.slice(0, s) + rep + this.value.slice(e);
				},
				dispatchEvent() {
					return true;
				},
			};
			const doc1 = {
				activeElement: inputEl as unknown,
				execCommand: () => false,
			};
			const win1 = {
				document: doc1,
				devicePixelRatio: 1,
				getSelection: () => null,
			};
			const win2 = {
				document: { activeElement: null, execCommand: () => false },
				devicePixelRatio: 1,
				getSelection: () => null,
			};
			g.window = win1;
			g.activeWindow = win1;
			const mockApp = {
				workspace: {
					getActiveViewOfType: () => null,
				},
			} as never;

			const snapInput = readObsidianSelection(mockApp);
			assert.equal(snapInput.ok, true);
			assert.equal(snapInput.text, "Beta");
			assert.equal(snapInput.target?.kind, "input");

			// Window switch -> rejected ("window-changed")
			g.activeWindow = win2;
			assert.deepEqual(replaceObsidianSelection(mockApp, "贝塔", snapInput.target), {
				ok: false,
				reason: "window-changed",
			});
			g.activeWindow = win1;

			// User changed selection range from "Beta" to "Gamma" -> rejected ("selection-changed")
			inputEl.selectionStart = 11;
			inputEl.selectionEnd = 16;
			assert.deepEqual(replaceObsidianSelection(mockApp, "贝塔", snapInput.target), {
				ok: false,
				reason: "selection-changed",
			});
			assert.equal(inputEl.value, "Alpha Beta Gamma");

			// Restore exact original selection -> succeeds!
			inputEl.selectionStart = 6;
			inputEl.selectionEnd = 10;
			assert.deepEqual(replaceObsidianSelection(mockApp, "贝塔", snapInput.target), {
				ok: true,
				reason: "replaced",
			});
			assert.equal(inputEl.value, "Alpha 贝塔 Gamma");

			// 2. MarkdownView CodeMirror snapshot verification (file switch & cursor shift)
			let currentSelection = "Original phrase";
			let currentFrom = { line: 3, ch: 2 };
			let currentTo = { line: 3, ch: 17 };
			let replacedWith = "";
			const mdViewA = {
				file: { path: "notes/a.md" },
				getMode: () => "source",
				editor: {
					somethingSelected: () => currentSelection.length > 0,
					getSelection: () => currentSelection,
					getCursor: (which: "from" | "to") => (which === "from" ? currentFrom : currentTo),
					replaceSelection: (rep: string) => {
						replacedWith = rep;
					},
				},
			};
			let activeMdView: unknown = mdViewA;
			doc1.activeElement = {
				tagName: "DIV",
				closest: (sel: string) => (sel === ".cm-editor" ? {} : null),
			};
			const mdApp = {
				workspace: {
					getActiveViewOfType: () => activeMdView,
				},
			} as never;

			const snapMd = readObsidianSelection(mdApp);
			assert.equal(snapMd.ok, true);
			assert.equal(snapMd.target?.kind, "markdown");

			// Cursor range shifted to another line with identical text -> rejected!
			currentFrom = { line: 9, ch: 2 };
			currentTo = { line: 9, ch: 17 };
			assert.deepEqual(replaceObsidianSelection(mdApp, "新短语", snapMd.target), {
				ok: false,
				reason: "selection-changed",
			});

			// Switched active note file -> rejected!
			currentFrom = { line: 3, ch: 2 };
			currentTo = { line: 3, ch: 17 };
			activeMdView = { ...mdViewA, file: { path: "notes/b.md" } };
			assert.deepEqual(replaceObsidianSelection(mdApp, "新短语", snapMd.target), {
				ok: false,
				reason: "selection-changed",
			});

			// Exact original view, file, cursor range, and text -> succeeds!
			activeMdView = mdViewA;
			assert.deepEqual(replaceObsidianSelection(mdApp, "新短语", snapMd.target), {
				ok: true,
				reason: "replaced",
			});
			assert.equal(replacedWith, "新短语");
		} finally {
			g.window = prevWin;
			g.activeWindow = prevActiveWin;
		}
	});

	it("Finding #3: protects existing screenshot hotkeys against default or migrated Alt+A collisions", () => {
		// Existing user configured screenshotHotkey = "Alt+A" before upgrading
		const collided = hydrateSettings(
			{
				screenshotHotkey: "Alt+A",
			},
			undefined,
		);
		assert.equal(collided.settings.screenshotHotkey, "Alt+A");
		assert.equal(collided.settings.globalHotkeyEnabled, false);
		assert.equal(collided.migrated, true);
		assert.match(collided.hotkeyCollisionReason, /floating-collides-with-screenshot/);

		// Cross-syntax chord collision ("Alt+`" vs "Alt+Backquote")
		const crossSyntax = resolveThreeWayHotkeyCollisions({
			screenshotHotkey: "Alt+`",
			screenshotTranslateHotkey: "",
			globalHotkey: "Alt+Backquote",
			globalHotkeyEnabled: true,
		});
		assert.equal(crossSyntax.floatingCollides, true);
		assert.equal(crossSyntax.globalHotkeyEnabled, false);

		// buildConfigurePayload defense-in-depth even if unhydrated settings object has a collision
		const rawCollidingPayload = buildConfigurePayload(
			{
				...UNIFIED_DEFAULT_SETTINGS,
				screenshotHotkey: "Ctrl+Shift+A",
				screenshotTranslateHotkey: "Alt+A",
				globalHotkey: "Alt+A",
				globalHotkeyEnabled: true,
				enableGlobalHotkeyInThisVault: true,
			},
			"dark",
			"/tmp/pics",
		);
		assert.equal(rawCollidingPayload.screenshotTranslateHotkey, "Alt+A");
		assert.equal(rawCollidingPayload.floatingHotkeyEnabled, false);
		assert.equal(rawCollidingPayload.floatingHotkeyVk, 0);
	});

	it("Finding #4: treats settings.enabled as true master pause switch for helper & global floating hotkey", () => {
		const pausedSettings = {
			...UNIFIED_DEFAULT_SETTINGS,
			enabled: false,
			globalHotkeyEnabled: true,
			enableGlobalHotkeyInThisVault: true,
		};
		assert.equal(computeShouldHelperRun(pausedSettings), false);
		assert.equal(computeShouldHelperRun({ enabled: true }), true);

		const pausedPayload = buildConfigurePayload(pausedSettings, "dark", "/tmp/pics");
		assert.equal(pausedPayload.enabled, false);
		assert.equal(pausedPayload.floatingHotkeyEnabled, false);
	});

	it("Finding #5: preserves retry on failed legacy read and merges blacklistProcesses & connection fields when unset", () => {
		const base = hydrateSettings(null, undefined).settings;

		// 1. Failed read/parse MUST NOT lock out future retries
		const failedMig = migrateLegacyFloatingSettings(
			null,
			base,
			{ status: "failed", error: "EBUSY" },
			undefined,
		);
		assert.equal(failedMig.migrated, false);
		assert.equal(failedMig.retryLater, true);
		assert.equal(failedMig.settings.migratedFromFloatingCompanion, false);

		// 2. Missing legacy file marks migratedFromFloatingCompanion = true cleanly
		const missingMig = migrateLegacyFloatingSettings(null, base, { status: "missing" }, undefined);
		assert.equal(missingMig.migrated, true);
		assert.equal(missingMig.retryLater, false);
		assert.equal(missingMig.settings.migratedFromFloatingCompanion, true);

		// 3. Loaded legacy file imports connection/language/prompt keys when unset in saved and unions blacklistProcesses
		const importedMig = migrateLegacyFloatingSettings(
			null,
			base,
			{
				status: "loaded",
				data: {
					apiFormat: "openai",
					endpoint: "http://127.0.0.1:8318/v1",
					anthropicApiKeySecret: "my-ant-secret",
					customApiKeySecret: "cliproxyapi",
					model: "deepseek-flash",
					primaryTargetLanguage: "ja",
					secondaryTargetLanguage: "en",
					blacklistProcesses: ["customvaultapp.exe", "1password"],
				},
			},
			undefined,
		);
		assert.equal(importedMig.migrated, true);
		assert.equal(importedMig.settings.migratedFromFloatingCompanion, true);
		assert.equal(importedMig.settings.apiKeySecret, "my-ant-secret");
		assert.equal(importedMig.settings.customApiKeySecret, "cliproxyapi");
		assert.equal(importedMig.settings.model, "deepseek-flash");
		assert.equal(importedMig.settings.primaryTargetLanguage, "ja");
		assert.ok(importedMig.settings.blacklist.includes("customvaultapp"));
		assert.ok(importedMig.settings.blacklist.includes("1password"));
	});

	it("Finding #6: rejects blank OpenAI endpoint with ConfigError instead of defaulting to api.openai.com", () => {
		assert.throws(() => normalizeEndpoint("openai", ""), ConfigError);
		assert.throws(() => normalizeEndpoint("openai", "   "), ConfigError);
		assert.throws(
			() =>
				resolveEndpointConnection(
					{ apiFormat: "openai", endpoint: "" },
					{ anthropic: null, custom: "local-proxy-secret" },
				),
			ConfigError,
		);
		assert.throws(
			() =>
				resolveConnection(
					makeSettings({ apiFormat: "openai", endpoint: "  " }),
					{ anthropic: null, custom: "local-proxy-secret" },
				),
			ConfigError,
		);
		// Official Anthropic blank endpoint still resolves to https://api.anthropic.com requiring anthropic key
		assert.equal(normalizeEndpoint("anthropic", ""), "https://api.anthropic.com");
	});

	it("Finding #7: preserves explain/summary/optimize_prompt modes and vision_llm image streams when pinned to floating card", async () => {
		// 1. Mode-aware prompts (and never skipping code blocks when mode !== 'translate')
		const explainMsgs = buildFloatingActionMessages({
			mode: "explain",
			sourceText: "function add(a: number, b: number) { return a + b; }",
			sourceKind: "code",
			detectedLang: "en",
			targetLang: "zh-Hans",
			customRules: "DO_NOT_INJECT_TRANSLATION_RULES_INTO_EXPLAIN",
			skills: [{ name: "TransSkill", content: "DO_NOT_INJECT_SKILL" }],
		});
		assert.match(explainMsgs[0].content, /technical explainer/i);
		assert.ok(!explainMsgs[0].content.includes("DO_NOT_INJECT_TRANSLATION_RULES_INTO_EXPLAIN"));
		assert.ok(!explainMsgs[0].content.includes("DO_NOT_INJECT_SKILL"));

		let llmCalls = 0;
		const store = new FloatingSessionStore({
			getActiveSkills: () => [{ name: "S", content: "ONLY_FOR_TRANSLATE" }],
			runVisionStream: (req) => {
				return {
					model: "vision-pro",
					job: {
						result: Promise.resolve().then(() => {
							req.onReasoning("inspecting image");
							req.onDelta(`Vision(${req.explicitTargetCode ?? "auto"}): 图表译文`);
							return {
								text: `Vision(${req.explicitTargetCode ?? "auto"}): 图表译文`,
								truncated: false,
							};
						}),
						cancel: () => {},
					},
				};
			},
		});

		const settings = makeSettings({ skipUrlAndCodeTranslation: true });
		const codeSnap = store.buildSnapshot("const x: number = 42;\nexport default x;", settings);
		assert.equal(codeSnap.snapshot.kind, "code");

		// Pinning an in-progress 'explain' on a code snippet MUST run the LLM instead of skipping as raw code!
		const explainSession = store.createSession({
			snapshot: codeSnap.snapshot,
			guard: codeSnap.guard,
			settings,
			incognito: false,
			actionMode: "explain",
		});
		store.startTranslation(
			explainSession.sessionId,
			settings,
			{ anthropic: null, custom: "k" },
			async (_url, init) => {
				llmCalls += 1;
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					messages: Array<{ content: string }>;
				};
				assert.match(body.messages[0].content, /technical explainer/i);
				assert.ok(!body.messages[0].content.includes("ONLY_FOR_TRANSLATE"));
				return new Response(
					[
						'data: {"choices":[{"delta":{"content":"代码解释结果"},"finish_reason":"stop"}]}\n\n',
						"data: [DONE]\n\n",
					].join(""),
					{ status: 200, headers: { "content-type": "text/event-stream" } },
				);
			},
		);
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(llmCalls, 1);
		assert.equal(explainSession.status, "done");
		assert.equal(explainSession.translatedText, "代码解释结果");

		// 2. Pinning an unfinished vision_llm screenshot session (empty sourceText + visionImage) streams to completion!
		const visionSession = store.createSession({
			snapshot: null,
			guard: null,
			settings,
			incognito: false,
			actionMode: "translate",
			visionImage: { mimeType: "image/png", base64: "iVBORw0KGgo=" },
			visionExplicitTarget: false,
		});
		store.startTranslation(visionSession.sessionId, settings, { anthropic: null, custom: "k" });
		await new Promise((r) => setTimeout(r, 25));
		assert.equal(visionSession.status, "done");
		assert.equal(visionSession.modelUsed, "vision-pro");
		assert.equal(visionSession.translatedText, "Vision(auto): 图表译文");

		// Removing the session wipes volatile visionImage bytes immediately
		store.removeSession(visionSession.sessionId);
		assert.equal(visionSession.visionImage, undefined);
	});

	it("Finding #8: uses collision-free view ID and detects legacy floating-companion co-enablement", () => {
		assert.equal(VIEW_TYPE_FLOATING_COMPANION, "selection-assistant-floating-view");
		assert.notEqual(VIEW_TYPE_FLOATING_COMPANION, "floating-companion-view");

		assert.equal(isLegacyFloatingCompanionEnabled({}), false);
		assert.equal(
			isLegacyFloatingCompanionEnabled({
				plugins: { enabledPlugins: new Set(["selection-assistant"]) },
			}),
			false,
		);
		assert.equal(
			isLegacyFloatingCompanionEnabled({
				plugins: { enabledPlugins: new Set(["selection-assistant", "floating-companion"]) },
			}),
			true,
		);
		assert.equal(
			isLegacyFloatingCompanionEnabled({
				plugins: { plugins: { "floating-companion": {} } },
			}),
			true,
		);
	});

	it("Follow-up #1 (macOS focused card isolation): routes PID-only obsidian_probe/action_clicked to focused floating card and blocks replace_obsidian against background note", async () => {
		// When macOS sends PID as hwnd (not matching any Windows HWND), a focused floating card MUST still intercept!
		const macResolved = resolveObsidianEventFloatingCardTarget({
			isFloatingCard: undefined,
			cardHwnd: 54321, // macOS PID, not a BrowserWindow HWND
			hasCardWithHwnd: () => false,
			getFocusedCardSessionId: () => "fc-mac-card-1",
		});
		assert.deepEqual(macResolved, {
			isCard: true,
			cardHwnd: 0,
			sessionId: "fc-mac-card-1",
		});

		// Exercise full plugin event pipeline while a background Markdown note still holds an editable selection!
		const plugin = new SelectionAssistantPlugin({} as never, { id: "selection-assistant" } as never);
		plugin.settings = hydrateSettings(null, undefined).settings;
		plugin.store = new FloatingSessionStore();
		const sentToHelper: Array<Record<string, unknown>> = [];
		(plugin as unknown as { helper: { send: (msg: Record<string, unknown>) => boolean } }).helper = {
			send: (msg) => {
				sentToHelper.push(msg);
				return true;
			},
		};
		let focusedSession: string | null = "fc-mac-card-1";
		(
			plugin as unknown as {
				desktopFloating: {
					hasCardWithHwnd: (h: number) => boolean;
					getFocusedSessionId: (h?: number) => string | null;
					readCardSelectionBySessionId: (sid: string) => Promise<{ ok: boolean; text: string }>;
				};
			}
		).desktopFloating = {
			hasCardWithHwnd: () => false,
			getFocusedSessionId: (h?: number) => (h ? null : focusedSession),
			readCardSelectionBySessionId: async (sid: string) => ({
				ok: sid === "fc-mac-card-1",
				text: "Selected inside floating card",
			}),
		};

		// Background note would crash if probed — verify probeObsidianSelection is NEVER called when card is focused!
		(plugin as unknown as { app: unknown }).app = {
			workspace: {
				getActiveViewOfType: () => {
					throw new Error("Background note editor MUST NOT be probed while floating card is focused");
				},
			},
		};

		(plugin as unknown as { handleHelperEvent: (ev: unknown) => void }).handleHelperEvent({
			type: "obsidian_probe",
			probeId: "mac-p1",
			trigger: "drag",
			x: 100,
			y: 100,
			hwnd: "9999",
		});
		await new Promise((r) => setTimeout(r, 15));
		assert.equal(sentToHelper.length, 1);
		assert.equal(sentToHelper[0].type, "obsidian_probe_result");
		assert.equal(sentToHelper[0].hasSelection, true);
		assert.equal(sentToHelper[0].isEditable, false);

		// Even if an activeSession existed for the note earlier, replace_obsidian fails closed while floating card is focused!
		(plugin as unknown as { activeSession: unknown }).activeSession = {
			token: "tok-note-1",
			host: "companion",
			sessionKind: "selection",
			mode: "translate",
			sourceText: "Old note selection",
			detection: { confidence: 1 },
			processName: "obsidian",
			editability: "editable",
			isObsidian: true,
			obsidianTarget: { kind: "input" },
			lastTarget: { code: "zh-Hans", name: "Simplified Chinese", label: "简体中文" },
		};
		(plugin as unknown as { handleHelperEvent: (ev: unknown) => void }).handleHelperEvent({
			type: "replace_obsidian",
			token: "tok-note-1",
			text: "Overwritten!",
		});
		const replaceReply = sentToHelper[sentToHelper.length - 1];
		assert.equal(replaceReply.type, "obsidian_replace_done");
		assert.equal(replaceReply.ok, false);
		assert.equal(replaceReply.reason, "window-changed");

		focusedSession = null;
	});

	it("Follow-up #2 (save-resilient migration retry): imports unset legacy keys even after failed read -> full save -> reload -> retry, while respecting explicit user edits", () => {
		// Launch 1: initial saved data has only toolbarScale=115; legacy read fails (EBUSY)
		const initialSaved = { toolbarScale: 115 };
		const hydrated1 = hydrateSettings(initialSaved, undefined).settings;
		const failed1 = migrateLegacyFloatingSettings(
			initialSaved,
			hydrated1,
			{ status: "failed", error: "EBUSY" },
			undefined,
		);
		assert.equal(failed1.retryLater, true);
		assert.equal(failed1.persistPendingKeys, true);
		assert.equal(failed1.settings.migratedFromFloatingCompanion, false);
		assert.ok(Array.isArray(failed1.settings.pendingLegacyMigrationUnsetKeys));
		assert.ok(
			failed1.settings.pendingLegacyMigrationUnsetKeys!.includes("autoTranslateClipboardOnOpen"),
		);

		// Simulate user explicitly resizing floating card during Launch 1, followed by a FULL JSON save of all settings!
		const baseline = snapshotPendingMigrationBaseline(failed1.settings);
		failed1.settings.floatingCardCustomSize = true;
		failed1.settings.floatingCardWidth = 910;
		pruneUserModifiedPendingMigrationKeys(failed1.settings, baseline);
		const fullDiskSaveAfterFail = JSON.parse(
			JSON.stringify(failed1.settings),
		) as Partial<typeof UNIFIED_DEFAULT_SETTINGS>;

		// Every default key is now explicitly present in fullDiskSaveAfterFail!
		assert.equal(fullDiskSaveAfterFail.autoTranslateClipboardOnOpen, true);
		assert.deepEqual(fullDiskSaveAfterFail.bypassProcesses, ["blender"]);

		// Launch 2: reload from fullDiskSaveAfterFail, and now legacy floating-companion/data.json succeeds!
		const hydrated2 = hydrateSettings(fullDiskSaveAfterFail, undefined).settings;
		const retried2 = migrateLegacyFloatingSettings(
			fullDiskSaveAfterFail,
			hydrated2,
			{
				status: "loaded",
				data: {
					autoTranslateClipboardOnOpen: false,
					bypassProcesses: ["blender", "cinema4d"],
					model: "deepseek-flash",
					floatingCardCustomSize: false,
					floatingCardWidth: 548,
				},
			},
			undefined,
		);
		assert.equal(retried2.migrated, true);
		assert.equal(retried2.settings.migratedFromFloatingCompanion, true);
		assert.equal(retried2.settings.pendingLegacyMigrationUnsetKeys, null);
		// Privacy & model settings from legacy file were imported despite fullDiskSaveAfterFail having defaults!
		assert.equal(retried2.settings.autoTranslateClipboardOnOpen, false);
		assert.deepEqual(retried2.settings.bypassProcesses, ["blender", "cinema4d"]);
		assert.equal(retried2.settings.model, "deepseek-flash");
		// User's explicit resize during Launch 1 was preserved and NOT overwritten by legacy file!
		assert.equal(retried2.settings.floatingCardCustomSize, true);
		assert.equal(retried2.settings.floatingCardWidth, 910);
	});

	it("Follow-up #3 & #5 (promoteSelectionToFloatingCard secret guard & interrupted-error completion state): keeps secret-blocked pins gated and restarts interrupted error pins instead of marking partial text Done", async () => {
		const plugin = new SelectionAssistantPlugin({} as never, { id: "selection-assistant" } as never);
		let llmRequests = 0;
		plugin.settings = hydrateSettings(
			{
				apiFormat: "openai",
				endpoint: "http://127.0.0.1:8318/v1",
				model: "deepseek-flash",
				secretGuardEnabled: true,
			},
			undefined,
		).settings;
		plugin.store = new FloatingSessionStore({
			defaultFetchFn: async () => {
				llmRequests += 1;
				return new Response(
					[
						'data: {"choices":[{"delta":{"content":"完整重译结果"},"finish_reason":"stop"}]}\n\n',
						"data: [DONE]\n\n",
					].join(""),
					{ status: 200, headers: { "content-type": "text/event-stream" } },
				);
			},
		});
		(
			plugin as unknown as {
				desktopFloating: {
					isSupported: () => boolean;
					openOrFocusCard: () => Promise<boolean>;
				};
				getApiKeys: () => { anthropic: string | null; custom: string | null };
				updateStatusBar: () => void;
			}
		).desktopFloating = {
			isSupported: () => true,
			openOrFocusCard: async () => true,
		};
		(plugin as unknown as { getApiKeys: () => { anthropic: null; custom: string } }).getApiKeys =
			() => ({ anthropic: null, custom: "k" });
		(plugin as unknown as { updateStatusBar: () => void }).updateStatusBar = () => {};

		// 1. Pinning a selection containing an API secret MUST preserve status === "gated" and make zero LLM requests!
		await plugin.promoteSelectionToFloatingCard({
			sourceText: "sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz1234567890",
			translatedText: "",
			targetLang: "zh-Hans",
			isComplete: false,
		});
		const sessionsAfterSecret = plugin.store.getSessionsBySurface("floating");
		const gatedSession = sessionsAfterSecret[sessionsAfterSecret.length - 1];
		assert.equal(gatedSession.status, "gated");
		assert.equal(gatedSession.secretGuard?.blocked, true);
		assert.equal(llmRequests, 0);

		// 2. Pinning an interrupted in-app card (partial translatedText, isComplete: false because cardState === "error")
		// MUST NOT mark partial text as "done" — it restarts the stream cleanly to completion!
		await plugin.promoteSelectionToFloatingCard({
			sourceText: "Translate this interrupted paragraph.",
			translatedText: "Half-cut broken partial...",
			targetLang: "zh-Hans",
			mode: "translate",
			isComplete: false,
			isTruncated: false,
		});
		await new Promise((r) => setTimeout(r, 25));
		const allAfterInterrupted = plugin.store.getSessionsBySurface("floating");
		const restartedSession = allAfterInterrupted[allAfterInterrupted.length - 1];
		assert.equal(llmRequests, 1);
		assert.equal(restartedSession.status, "done");
		assert.equal(restartedSession.translatedText, "完整重译结果");

		// 3. Pinning a genuinely finished truncated card (isComplete: true, isTruncated: true) preserves isTruncated without re-requesting!
		await plugin.promoteSelectionToFloatingCard({
			sourceText: "Long finished text.",
			translatedText: "已完成但达到长度上限的译文",
			targetLang: "zh-Hans",
			isComplete: true,
			isTruncated: true,
		});
		const allAfterTruncated = plugin.store.getSessionsBySurface("floating");
		const truncatedSession = allAfterTruncated[allAfterTruncated.length - 1];
		assert.equal(llmRequests, 1);
		assert.equal(truncatedSession.status, "done");
		assert.equal(truncatedSession.isTruncated, true);
		assert.equal(truncatedSession.translatedText, "已完成但达到长度上限的译文");
	});

	it("Follow-up #4 (paused state blocks all floating triggers & stops active floating streams): blocks Alt+Shift+N / Alt+Shift+I / handleFloatingTrigger clipboard reads while paused", async () => {
		const plugin = new SelectionAssistantPlugin({} as never, { id: "selection-assistant" } as never);
		plugin.settings = hydrateSettings({ enabled: false }, undefined).settings;
		plugin.store = new FloatingSessionStore();
		let clipboardReads = 0;
		plugin.readClipboardText = async () => {
			clipboardReads += 1;
			return { text: "Sensitive clipboard while paused", hasRichFormat: false, clipboardExcludedByOs: false };
		};

		// Calling handleFloatingTrigger (Alt+A / window menu) and spawnParallelFloatingCard (Alt+Shift+N / Alt+Shift+I) while paused
		await plugin.handleFloatingTrigger({ forceNewWindow: false });
		await plugin.spawnParallelFloatingCard({ isIncognito: false });
		await plugin.spawnParallelFloatingCard({ isIncognito: true });
		assert.equal(clipboardReads, 0);
		assert.equal(plugin.store.getAllSessions().length, 0);

		// stopAllStreams() halts active floating streams when user pauses the assistant
		let aborted = false;
		const activeSettings = makeSettings();
		const built = plugin.store.buildSnapshot("Streaming paragraph before pause.", activeSettings);
		const streamingSess = plugin.store.createSession({
			snapshot: built.snapshot,
			guard: built.guard,
			settings: activeSettings,
			incognito: false,
		});
		plugin.store.startTranslation(
			streamingSess.sessionId,
			activeSettings,
			{ anthropic: null, custom: "k" },
			(_url, init) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						aborted = true;
						reject(init.signal?.reason ?? new Error("aborted"));
					});
				}),
		);
		assert.equal(streamingSess.status, "streaming");
		plugin.store.stopAllStreams();
		assert.equal(aborted, true);
		assert.equal(streamingSess.status, "stopped");

		// Pausing mid-await while openOrFocusCard is loading BrowserWindow MUST NOT start translation!
		let releaseOpenWindow!: (opened: boolean) => void;
		const openWindowBarrier = new Promise<boolean>((resolve) => {
			releaseOpenWindow = resolve;
		});
		let llmStartedAfterPauseRace = 0;
		const racePlugin = new SelectionAssistantPlugin({} as never, { id: "selection-assistant" } as never);
		racePlugin.settings = hydrateSettings({ enabled: true }, undefined).settings;
		racePlugin.store = new FloatingSessionStore({
			defaultFetchFn: async () => {
				llmStartedAfterPauseRace += 1;
				return new Response("data: [DONE]\n\n", { status: 200 });
			},
		});
		racePlugin.readClipboardText = async () => ({
			text: "Race clipboard text while opening window",
			hasRichFormat: false,
			clipboardExcludedByOs: false,
		});
		(
			racePlugin as unknown as {
				desktopFloating: {
					getFocusedSessionId: () => string | null;
					isSupported: () => boolean;
					openOrFocusCard: () => Promise<boolean>;
				};
				getApiKeys: () => { anthropic: null; custom: string };
				updateStatusBar: () => void;
			}
		).desktopFloating = {
			getFocusedSessionId: () => null,
			isSupported: () => true,
			openOrFocusCard: () => openWindowBarrier,
		};
		(racePlugin as unknown as { getApiKeys: () => { anthropic: null; custom: string } }).getApiKeys =
			() => ({ anthropic: null, custom: "k" });
		(racePlugin as unknown as { updateStatusBar: () => void }).updateStatusBar = () => {};

		const triggerPromise = racePlugin.handleFloatingTrigger({ forceNewWindow: true });
		await new Promise((r) => setTimeout(r, 10));
		// User toggles pause while BrowserWindow is still opening
		racePlugin.settings.enabled = false;
		racePlugin.store.stopAllStreams();
		releaseOpenWindow(true);
		await triggerPromise;
		assert.equal(llmStartedAfterPauseRace, 0);

		// Central FloatingSessionStore.startTranslation gate also blocks direct retry/prefill while enabled === false
		const prefillBuilt = racePlugin.store.buildSnapshot("Direct retry while paused", racePlugin.settings);
		const pausedSess = racePlugin.store.createSession({
			snapshot: prefillBuilt.snapshot,
			guard: prefillBuilt.guard,
			settings: racePlugin.settings,
			incognito: false,
		});
		racePlugin.store.startTranslation(pausedSess.sessionId, racePlugin.settings, {
			anthropic: null,
			custom: "k",
		});
		assert.equal(llmStartedAfterPauseRace, 0);
		assert.equal(pausedSess.status, "idle");
	});

	it("Round-3 #1 & #3: enforces atomic all-or-nothing connection-group migration on endpoint-only edit and tracks _isTruncated separately in OverlayUI.cs", () => {
		// 1. Failed first read -> user edits ONLY endpoint -> full save -> reload -> successful retry
		// MUST NOT import legacy customApiKeySecret, apiKeySecret, apiFormat, or model!
		const hydrated1 = hydrateSettings(null, undefined).settings;
		const failed1 = migrateLegacyFloatingSettings(
			null,
			hydrated1,
			{ status: "failed", error: "EBUSY" },
			undefined,
		);
		const baseline = snapshotPendingMigrationBaseline(failed1.settings);

		// User edits ONLY endpoint (leaving customApiKeySecret at default "localcliproxyapi" and apiFormat at "openai")
		failed1.settings.endpoint = "https://my-new-gateway.example.com/v1";
		pruneUserModifiedPendingMigrationKeys(failed1.settings, baseline);

		const pendingAfterEndpointEdit = failed1.settings.pendingLegacyMigrationUnsetKeys ?? [];
		for (const connKey of [
			"apiFormat",
			"endpoint",
			"customApiKeySecret",
			"apiKeySecret",
			"model",
			"maxTokens",
			"reasoningEffort",
		]) {
			assert.equal(
				pendingAfterEndpointEdit.includes(connKey),
				false,
				`Expected ${connKey} to be pruned atomically with endpoint`,
			);
		}

		const savedDisk = JSON.parse(JSON.stringify(failed1.settings)) as Partial<
			typeof UNIFIED_DEFAULT_SETTINGS
		>;
		const hydrated2 = hydrateSettings(savedDisk, undefined).settings;
		const retried2 = migrateLegacyFloatingSettings(
			savedDisk,
			hydrated2,
			{
				status: "loaded",
				data: {
					apiFormat: "anthropic",
					endpoint: "https://old-legacy.example.com",
					anthropicApiKeySecret: "legacy-ant-secret",
					customApiKeySecret: "legacy-custom-secret",
					model: "legacy-model-id",
					autoTranslateClipboardOnOpen: false,
				},
			},
			undefined,
		);
		assert.equal(retried2.settings.endpoint, "https://my-new-gateway.example.com/v1");
		assert.equal(retried2.settings.apiFormat, "openai");
		assert.equal(retried2.settings.customApiKeySecret, "localcliproxyapi");
		assert.equal(retried2.settings.apiKeySecret, "");
		assert.notEqual(retried2.settings.model, "legacy-model-id");
		// Non-connection UI/privacy preference still imported cleanly!
		assert.equal(retried2.settings.autoTranslateClipboardOnOpen, false);

		// 2. Verify Windows OverlayUI.cs uses dedicated _isTruncated field instead of _statusIsError for PinToFloatingRequested
		const repoRoot = path.resolve(import.meta.dirname, "..");
		const overlayCs = readFileSync(path.join(repoRoot, "helper/OverlayUI.cs"), "utf8");
		assert.ok(overlayCs.includes("private bool _isTruncated;"));
		assert.ok(overlayCs.includes("bool truncated = complete && _isTruncated;"));
		assert.ok(!overlayCs.includes("bool truncated = complete && _statusIsError;"));
	});

	it("Round-4 #1 & #2: refuses paused draft/paste/target-lang/swap mutations without erasing or relabelling finished results, blocks runSelectionCommand/runTranslation while paused, and keeps in-app card open on refused pin", () => {
		let networkCalls = 0;
		const store = new FloatingSessionStore({
			defaultFetchFn: async () => {
				networkCalls += 1;
				return new Response("data: [DONE]\n\n", { status: 200 });
			},
		});
		const enabledSettings = hydrateSettings({ enabled: true }, undefined).settings;
		const pausedSettings = hydrateSettings({ enabled: false }, undefined).settings;

		// 1. Finished session must keep exact sourceText, translatedText, detectedLang, targetLang, dedupKey, and status="done" when paused
		const initialBuilt = store.buildSnapshot("Finished original English sentence.", enabledSettings);
		const finished = store.createSession({
			snapshot: initialBuilt.snapshot,
			guard: initialBuilt.guard,
			settings: enabledSettings,
			incognito: false,
		});
		store.patchSession(finished.sessionId, {
			translatedText: "已完成的中文译文。",
			reasoningText: "Original reasoning",
			status: "done",
		});
		const origDedupKey = finished.dedupKey;
		const origDetectedLang = finished.detectedLang;
		const origTargetLang = finished.targetLang;

		const newDraftBuilt = store.buildSnapshot("New draft text that should NOT erase result while paused.", pausedSettings);
		assert.equal(
			store.replaceSourceAndTranslate(
				finished.sessionId,
				newDraftBuilt.snapshot,
				newDraftBuilt.guard,
				pausedSettings,
				{ anthropic: null, custom: "k" },
			),
			false,
		);
		assert.equal(
			store.changeTargetLanguageAndRetranslate(
				finished.sessionId,
				"ja",
				pausedSettings,
				{ anthropic: null, custom: "k" },
			),
			false,
		);
		assert.equal(
			store.swapLanguagesAndRetranslate(finished.sessionId, pausedSettings, {
				anthropic: null,
				custom: "k",
			}),
			false,
		);

		assert.equal(networkCalls, 0);
		assert.equal(finished.sourceText, "Finished original English sentence.");
		assert.equal(finished.translatedText, "已完成的中文译文。");
		assert.equal(finished.reasoningText, "Original reasoning");
		assert.equal(finished.detectedLang, origDetectedLang);
		assert.equal(finished.targetLang, origTargetLang);
		assert.equal(finished.dedupKey, origDedupKey);
		assert.equal(finished.status, "done");

		// 2. runSelectionCommand and runTranslation block while paused without touching readObsidianSelection or sending LLM calls
		const plugin = new SelectionAssistantPlugin({} as never, { id: "selection-assistant" } as never);
		plugin.settings = pausedSettings;
		(plugin as unknown as { app: unknown }).app = {
			workspace: {
				getActiveViewOfType: () => {
					throw new Error("readObsidianSelection MUST NOT run when runSelectionCommand is paused");
				},
			},
		};
		(plugin as unknown as { runSelectionCommand: (m: string) => void }).runSelectionCommand("translate");
		(plugin as unknown as { runSelectionCommand: (m: string) => void }).runSelectionCommand("explain");

		let failCardCalledWith = "";
		(plugin as unknown as { inAppOverlay: { failCardStream: (m: string) => void } }).inAppOverlay = {
			failCardStream: (m: string) => {
				failCardCalledWith = m;
			},
		};
		(
			plugin as unknown as {
				runTranslation: (s: unknown, t: unknown) => void;
			}
		).runTranslation(
			{
				token: "t1",
				host: "inapp",
				sessionKind: "selection",
				mode: "translate",
				sourceText: "Should not send",
				detection: { confidence: 1 },
				processName: "obsidian",
				editability: "readonly",
				isObsidian: true,
				lastTarget: { code: "zh-Hans", name: "Simplified Chinese", label: "简体中文" },
			},
			{ code: "zh-Hans", name: "Simplified Chinese", label: "简体中文" },
		);
		assert.match(failCardCalledWith, /已暂停/);

		// 3. Verify InAppOverlayManager pin handler checks accepted === false BEFORE calling dismissAll()
		const repoRoot = path.resolve(import.meta.dirname, "..");
		const inAppSrc = readFileSync(path.join(repoRoot, "src/in-app-overlay.ts"), "utf8");
		assert.ok(inAppSrc.includes("if (accepted === false) return;"));
	});

	it("Unpinned floating window stays non-topmost (alwaysOnTop=false) until pinned with 📌, and unpins cleanly back to alwaysOnTop=false", async () => {
		assert.equal(resolveFloatingWindowAlwaysOnTop(undefined), false);
		assert.equal(resolveFloatingWindowAlwaysOnTop(false), false);
		assert.equal(resolveFloatingWindowAlwaysOnTop(true), true);

		const g = globalThis as unknown as {
			window?: Record<string, unknown>;
			document?: Record<string, unknown>;
			getComputedStyle?: (el: unknown) => { getPropertyValue: (p: string) => string };
		};
		const prevWin = g.window;
		const prevDoc = g.document;
		const prevCs = g.getComputedStyle;
		const tmpDir = mkdtempSync(path.join(os.tmpdir(), "sa-pin-topmost-test-"));
		try {
			const preloadPath = path.join(tmpDir, "floating-preload.cjs");
			let constructedAlwaysOnTop: boolean | undefined;
			let liveAlwaysOnTop = false;
			const ipcBox: { handler: ((_ev: unknown, payload: unknown) => void) | null } = {
				handler: null,
			};
			const alwaysOnTopCalls: Array<{ flag: boolean; level?: string }> = [];
			const helperFocusCalls: Array<{ hwnd: number; topmost: boolean }> = [];
			const helperSetTopmostCalls: Array<{ hwnd: number; topmost: boolean }> = [];

			class MockBrowserWindow {
				destroyed = false;
				bounds = { x: 200, y: 150, width: 548, height: 500 };
				webContents = {
					ipc: {
						on: (ch: string, fn: (_ev: unknown, payload: unknown) => void) => {
							if (ch === "fc-action") ipcBox.handler = fn;
						},
						removeAllListeners: () => {},
					},
					send: () => {},
					isDestroyed: () => this.destroyed,
					setZoomFactor: () => {},
					getZoomFactor: () => 1,
					setBackgroundThrottling: () => {},
					setWindowOpenHandler: () => {},
					on: () => {},
				};

				constructor(opts: Record<string, unknown>) {
					constructedAlwaysOnTop = Boolean(opts.alwaysOnTop);
					liveAlwaysOnTop = constructedAlwaysOnTop;
				}
				async loadURL() {}
				show() {}
				focus() {}
				close() {
					this.destroyed = true;
				}
				destroy() {
					this.destroyed = true;
				}
				isDestroyed() {
					return this.destroyed;
				}
				isFocused() {
					return false;
				}
				isVisible() {
					return true;
				}
				setAlwaysOnTop(flag: boolean, level?: string) {
					liveAlwaysOnTop = flag;
					alwaysOnTopCalls.push({ flag, ...(level ? { level } : {}) });
				}
				isAlwaysOnTop() {
					return liveAlwaysOnTop;
				}
				getBounds() {
					return { ...this.bounds };
				}
				setBounds(b: { x: number; y: number; width: number; height: number }) {
					this.bounds = { ...b };
				}
				setPosition(x: number, y: number) {
					this.bounds.x = x;
					this.bounds.y = y;
				}
				getNativeWindowHandle() {
					const buf = Buffer.alloc(8);
					buf.writeBigUInt64LE(0x123456n, 0);
					return buf;
				}
				on() {}
			}

			g.document = {
				body: {
					classList: {
						contains: (cls: string) => cls === "theme-dark",
					},
				},
				createElement: () => ({ innerHTML: "" }),
			};
			g.getComputedStyle = () => ({ getPropertyValue: () => "" });
			g.window = {
				screen: {
					availLeft: 0,
					availTop: 0,
					availWidth: 1920,
					availHeight: 1080,
				},
				require: (id: string) => {
					if (id === "electron") {
						return {
							remote: {
								BrowserWindow: MockBrowserWindow,
								screen: {
									getCursorScreenPoint: () => ({ x: 400, y: 300 }),
									getDisplayNearestPoint: () => ({
										workArea: { x: 0, y: 0, width: 1920, height: 1080 },
									}),
								},
								nativeTheme: { shouldUseDarkColors: true },
							},
						};
					}
					return null;
				},
				setTimeout: globalThis.setTimeout.bind(globalThis),
				clearTimeout: globalThis.clearTimeout.bind(globalThis),
			};

			const store = new FloatingSessionStore();
			const settings = makeSettings({ defaultPinned: false });
			const host = {
				app: {} as never,
				settings,
				store,
				preloadPath,
				getApiKeys: () => ({ anthropic: null, custom: "k" }),
				getModelCatalog: () => ({
					connectionKey: "",
					models: [],
					pending: false,
					error: "",
					notice: "",
					updatedAt: 0,
				}),
				refreshAvailableModels: async () => ({
					connectionKey: "",
					models: [],
					pending: false,
					error: "",
					notice: "",
					updatedAt: 0,
				}),
				setSelectedModel: async () => {},
				setTranslationTextScalePct: async (v: number) => v,
				focusViaHelper: (hwnd: number, topmost: boolean) => {
					helperFocusCalls.push({ hwnd, topmost });
				},
				setTopmostViaHelper: (hwnd: number, topmost: boolean) => {
					helperSetTopmostCalls.push({ hwnd, topmost });
				},
				syncFloatingCardHwnds: () => {},
				setFloatingThemeMode: async () => {},
				savePreferredFloatingCardSize: async () => {},
				savePreferredFloatingCardPosition: async () => {},
				readClipboardText: async () => ({
					text: "",
					hasRichFormat: false,
					clipboardExcludedByOs: false,
				}),
				writeClipboardText: async () => {},
				openExternalUrl: async () => true,
				spawnParallelFloatingCard: async () => {},
				dockFloatingSessionToSidebar: async () => {},
				saveSessionToVault: async () => {},
				speakText: () => {},
				openPluginSettings: () => {},
				onCardHotkeyToggle: async () => {},
				onFloatingCardClosed: () => {},
			};

			const mgr = new DesktopFloatingManager(host);
			const session = store.createSession({
				snapshot: null,
				guard: null,
				settings,
				incognito: false,
				surface: "floating",
			});
			assert.equal(session.isPinned, false);

			// 1. Opening an unpinned card MUST keep alwaysOnTop === false and pass topmost: false to helper!
			const opened = await mgr.openOrFocusCard(session);
			assert.equal(opened, true);
			assert.equal(constructedAlwaysOnTop, false);
			assert.equal(liveAlwaysOnTop, false);
			assert.deepEqual(helperFocusCalls, [{ hwnd: 0x123456, topmost: false }]);

			// 2. Focusing an unpinned card MUST still keep alwaysOnTop === false!
			mgr.focusCard(session.sessionId);
			assert.equal(liveAlwaysOnTop, false);
			assert.deepEqual(helperFocusCalls[helperFocusCalls.length - 1], {
				hwnd: 0x123456,
				topmost: false,
			});

			// 3. Clicking 📌 Pin button (toggle-pin) enables alwaysOnTop === true & Win32 HWND_TOPMOST!
			assert.ok(ipcBox.handler !== null);
			ipcBox.handler(null, { type: "toggle-pin" });
			assert.equal(session.isPinned, true);
			assert.equal(liveAlwaysOnTop, true);
			assert.deepEqual(helperSetTopmostCalls[helperSetTopmostCalls.length - 1], {
				hwnd: 0x123456,
				topmost: true,
			});

			// 4. Clicking 📌 Pin button again unpins cleanly back to alwaysOnTop === false & Win32 HWND_NOTOPMOST!
			ipcBox.handler(null, { type: "toggle-pin" });
			assert.equal(session.isPinned, false);
			assert.equal(liveAlwaysOnTop, false);
			assert.deepEqual(helperSetTopmostCalls[helperSetTopmostCalls.length - 1], {
				hwnd: 0x123456,
				topmost: false,
			});

			mgr.disposeAll();
		} finally {
			g.window = prevWin;
			g.document = prevDoc;
			g.getComputedStyle = prevCs;
			rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
