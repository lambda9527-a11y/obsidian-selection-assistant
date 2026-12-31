import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import { DEFAULT_SETTINGS } from "../src/policy.ts";
import type { SelectionAssistantSettings } from "../src/types.ts";

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "obsidian") {
			return { shortCircuit: true, url: "obsidian:bridge-test-stub" };
		}
		return nextResolve(specifier, context);
	},
	load(url, context, nextLoad) {
		if (url === "obsidian:bridge-test-stub") {
			return {
				shortCircuit: true,
				format: "module",
				source: `
					export class App {}
					export class Component { load() {} unload() {} }
					export class ItemView {}
					export class MarkdownRenderer { static async render() {} }
					export class MarkdownView {}
					export class FileSystemAdapter {}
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

const { HelperBridge, buildConfigurePayload } = await import("../src/helper-bridge.ts");
const { computeObsidianSelectionAnchor, probeObsidianSelection } = await import("../src/obsidian-bridge.ts");
const { hydrateSettings } = await import("../src/main.ts");

function createMockApp() {
	return {
		vault: { adapter: {}, configDir: ".obsidian" },
		workspace: { getActiveViewOfType: () => null },
	} as never;
}

describe("selectAllToolbarEnabled hydration and helper-bridge payload", () => {
	it("hydrates selectAllToolbarEnabled with default true and respects explicit booleans", () => {
		assert.equal(hydrateSettings(null, undefined).settings.selectAllToolbarEnabled, true);
		assert.equal(hydrateSettings({}, undefined).settings.selectAllToolbarEnabled, true);
		assert.equal(
			hydrateSettings({ selectAllToolbarEnabled: false }, undefined).settings.selectAllToolbarEnabled,
			false,
		);
		assert.equal(
			hydrateSettings({ selectAllToolbarEnabled: true }, undefined).settings.selectAllToolbarEnabled,
			true,
		);
		assert.equal(
			hydrateSettings({ selectAllToolbarEnabled: "invalid" as unknown as boolean }, undefined).settings
				.selectAllToolbarEnabled,
			true,
		);
	});

	it("includes selectAllToolbarEnabled in buildConfigurePayload", () => {
		const enabledPayload = buildConfigurePayload(DEFAULT_SETTINGS, "dark", "/tmp/pics");
		assert.equal(enabledPayload.selectAllToolbarEnabled, true);

		const disabledSettings: SelectionAssistantSettings = {
			...DEFAULT_SETTINGS,
			selectAllToolbarEnabled: false,
		};
		const disabledPayload = buildConfigurePayload(disabledSettings, "light", "/tmp/pics");
		assert.equal(disabledPayload.selectAllToolbarEnabled, false);
	});

	it("sends obsidian_gesture NDJSON payload for select_all trigger", () => {
		const written: string[] = [];
		const bridge = new HelperBridge(createMockApp(), "obsidian-selection-assistant", {
			onEvent: () => {},
			onStatusChange: () => {},
			onDiagnostic: () => {},
		});
		(bridge as unknown as { proc: unknown }).proc = {
			killed: false,
			stdin: {
				writable: true,
				write: (chunk: string) => {
					written.push(chunk);
					return true;
				},
			},
		};

		assert.equal(bridge.notifyObsidianGesture("select_all", 120.4, 240.6), true);
		assert.equal(written.length, 1);
		assert.deepEqual(JSON.parse(written[0].trim()), {
			type: "obsidian_gesture",
			trigger: "select_all",
			x: 120,
			y: 241,
		});
	});
});

describe("probeObsidianSelection and computeObsidianSelectionAnchor", () => {
	function withMockActiveWindow(mockWin: unknown, fn: () => void): void {
		const g = globalThis as { activeWindow?: unknown; Node?: unknown };
		const prevWin = g.activeWindow;
		const prevNode = g.Node;
		g.activeWindow = mockWin;
		if (!g.Node) g.Node = { ELEMENT_NODE: 1 };
		try {
			fn();
		} finally {
			if (prevWin === undefined) delete g.activeWindow;
			else g.activeWindow = prevWin;
			if (prevNode === undefined) delete g.Node;
			else g.Node = prevNode;
		}
	}

	it("computes clamped DPR-scaled and screen-offset anchor capped to 44px height for a tall textarea", () => {
		const textarea = {
			tagName: "TEXTAREA",
			value: "hello world",
			selectionStart: 0,
			selectionEnd: 11,
			readOnly: false,
			disabled: false,
			getBoundingClientRect: () => ({ left: 50, top: -20, width: 300, height: 260 }),
		};
		const mockWin = {
			devicePixelRatio: 2,
			innerWidth: 1000,
			innerHeight: 700,
			outerWidth: 1016,
			outerHeight: 740,
			screenX: 100,
			screenY: 50,
			document: { activeElement: textarea },
			getSelection: () => null,
		};
		withMockActiveWindow(mockWin, () => {
			const probe = probeObsidianSelection(createMockApp());
			assert.equal(probe.hasSelection, true);
			assert.equal(probe.isEditable, true);
			assert.equal(probe.isPassword, false);
			assert.deepEqual(probe.anchor, {
				clientX: 100,
				clientY: 0,
				clientW: 600,
				clientH: 88,
				screenX: 158,
				screenY: 90,
				screenW: 300,
				screenH: 44,
			});

			const direct = computeObsidianSelectionAnchor(createMockApp());
			assert.deepEqual(direct, probe.anchor);
		});
	});

	it("returns undefined anchor for empty textarea, password input, and flags non-editable div selection", () => {
		const emptyTextarea = {
			tagName: "TEXTAREA",
			value: "",
			selectionStart: 0,
			selectionEnd: 0,
			readOnly: false,
			disabled: false,
			getBoundingClientRect: () => ({ left: 20, top: 20, width: 200, height: 60 }),
		};
		withMockActiveWindow(
			{
				devicePixelRatio: 1,
				innerWidth: 800,
				innerHeight: 600,
				outerWidth: 800,
				outerHeight: 600,
				screenX: 0,
				screenY: 0,
				document: { activeElement: emptyTextarea },
				getSelection: () => null,
			},
			() => {
				const probe = probeObsidianSelection(createMockApp());
				assert.equal(probe.hasSelection, false);
				assert.equal(probe.anchor, undefined);
			},
		);

		const pwdInput = {
			tagName: "INPUT",
			type: "password",
			value: "secret",
			selectionStart: 0,
			selectionEnd: 6,
			readOnly: false,
			disabled: false,
			getBoundingClientRect: () => ({ left: 20, top: 20, width: 200, height: 30 }),
		};
		withMockActiveWindow(
			{
				devicePixelRatio: 1,
				innerWidth: 800,
				innerHeight: 600,
				outerWidth: 800,
				outerHeight: 600,
				screenX: 0,
				screenY: 0,
				document: { activeElement: pwdInput },
				getSelection: () => null,
			},
			() => {
				const probe = probeObsidianSelection(createMockApp());
				assert.equal(probe.hasSelection, false);
				assert.equal(probe.isPassword, true);
				assert.equal(probe.anchor, undefined);
			},
		);

		const nonEditableDiv = {
			nodeType: 1,
			tagName: "DIV",
			isContentEditable: false,
			closest: () => null,
			getBoundingClientRect: () => ({ left: 10, top: 40, width: 200, height: 100 }),
		};
		withMockActiveWindow(
			{
				devicePixelRatio: 1,
				innerWidth: 800,
				innerHeight: 600,
				outerWidth: 800,
				outerHeight: 600,
				screenX: 0,
				screenY: 0,
				document: { activeElement: nonEditableDiv, body: nonEditableDiv },
				getSelection: () => ({
					rangeCount: 1,
					isCollapsed: false,
					anchorNode: nonEditableDiv,
					toString: () => "readonly prose",
					getRangeAt: () => ({
						getBoundingClientRect: () => ({ left: 30, top: 50, width: 120, height: 24 }),
						getClientRects: () => ({ length: 0, item: () => null }),
					}),
				}),
			},
			() => {
				const probe = probeObsidianSelection(createMockApp());
				assert.equal(probe.hasSelection, true);
				assert.equal(probe.isEditable, false);
				assert.deepEqual(probe.anchor, {
					clientX: 30,
					clientY: 50,
					clientW: 120,
					clientH: 24,
					screenX: 30,
					screenY: 50,
					screenW: 120,
					screenH: 24,
				});
			},
		);
	});

	it("marks boundary selection inside an active contenteditable container as editable", () => {
		const childNode = { nodeType: 3, parentElement: { isContentEditable: false } };
		const editableRoot = {
			nodeType: 1,
			tagName: "DIV",
			isContentEditable: true,
			contains: (n: unknown) => n === childNode,
			closest: () => null,
			getBoundingClientRect: () => ({ left: 10, top: 40, width: 240, height: 60 }),
		};
		withMockActiveWindow(
			{
				devicePixelRatio: 1,
				innerWidth: 800,
				innerHeight: 600,
				outerWidth: 800,
				outerHeight: 600,
				screenX: 0,
				screenY: 0,
				document: { activeElement: editableRoot, body: editableRoot },
				getSelection: () => ({
					rangeCount: 1,
					isCollapsed: false,
					anchorNode: childNode,
					toString: () => "typed message",
					getRangeAt: () => ({
						getBoundingClientRect: () => ({ left: 20, top: 45, width: 120, height: 22 }),
						getClientRects: () => ({ length: 0, item: () => null }),
					}),
				}),
			},
			() => {
				const probe = probeObsidianSelection(createMockApp());
				assert.equal(probe.hasSelection, true);
				assert.equal(probe.isEditable, true);
				assert.equal(probe.isPassword, false);
			},
		);
	});
});
