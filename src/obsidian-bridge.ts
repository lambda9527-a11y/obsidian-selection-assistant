import { App, MarkdownView } from "obsidian";

export interface ObsidianSelectionProbe {
	hasSelection: boolean;
	isPassword: boolean;
	isEditable: boolean;
}

export interface ObsidianSelectionSnapshot {
	ok: boolean;
	text: string;
	isPassword: boolean;
	isEditable: boolean;
	reason: string;
}

export interface ObsidianReplaceResult {
	ok: boolean;
	reason: string;
}

export interface ObsidianContentRectResult {
	ok: boolean;
	clientX: number;
	clientY: number;
	width: number;
	height: number;
	reason: string;
}

export interface ObsidianSubRegion {
	x: number;
	y: number;
	w: number;
	h: number;
}

const NON_TEXT_INPUT_TYPES = new Set([
	"button",
	"checkbox",
	"color",
	"file",
	"hidden",
	"image",
	"radio",
	"range",
	"reset",
	"submit",
]);

const SUB_REGION_SELECTORS: readonly string[] = [
	".workspace-ribbon",
	".workspace-sidedock.mod-left",
	".workspace-sidedock.mod-right",
	".workspace-tab-header-container",
	".workspace-leaf",
	".workspace-leaf .view-content",
	".workspace-leaf .cm-scroller",
	".workspace-leaf .markdown-preview-view",
	".workspace-leaf .pdf-viewer-container",
	".workspace-leaf .canvas-wrapper",
	".status-bar",
	".modal-container .modal",
	".view-content img",
	".view-content video",
	".view-content canvas",
	".view-content .callout",
	".view-content pre",
	".view-content table",
	".view-content .internal-embed",
	".view-content .mermaid",
];

function getTargetWindow(): Window {
	const maybeActive = (globalThis as { activeWindow?: Window }).activeWindow;
	return maybeActive && maybeActive.document ? maybeActive : window;
}

function getDevicePixelRatio(win: Window): number {
	return typeof win.devicePixelRatio === "number" && win.devicePixelRatio > 0 ? win.devicePixelRatio : 1;
}

function tryExecInsertText(doc: Document, text: string): boolean {
	try {
		return doc.execCommand("insertText", false, text);
	} catch {
		return false;
	}
}

function isTextInputControl(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
	if (!el) return false;
	const tag = el.tagName?.toUpperCase();
	if (tag === "TEXTAREA") return true;
	if (tag === "INPUT") {
		const type = ((el as HTMLInputElement).type || "text").toLowerCase();
		return !NON_TEXT_INPUT_TYPES.has(type);
	}
	return false;
}

function isPasswordInput(el: Element | null): boolean {
	return Boolean(el && el.tagName?.toUpperCase() === "INPUT" && ((el as HTMLInputElement).type || "").toLowerCase() === "password");
}

function isInsideCodeMirror(el: Element | null): boolean {
	return Boolean(el && el.closest(".cm-editor"));
}

function findActiveEditableMarkdownView(app: App, doc: Document): MarkdownView | null {
	const view = app.workspace.getActiveViewOfType(MarkdownView);
	if (!view || view.getMode() !== "source") return null;
	const activeEl = doc.activeElement;
	if (activeEl && !isInsideCodeMirror(activeEl)) return null;
	return view;
}

function selectionIsContentEditable(sel: Selection | null): boolean {
	if (!sel || sel.rangeCount === 0) return false;
	const node = sel.anchorNode;
	const el = node && node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node?.parentElement ?? null;
	if (!el) return false;
	return Boolean(el.isContentEditable);
}

/**
 * Probes whether Obsidian (main or popout window) currently has a non-empty, non-password selection WITHOUT returning text.
 */
export function probeObsidianSelection(app: App): ObsidianSelectionProbe {
	const snap = readObsidianSelection(app);
	return { hasSelection: snap.ok, isPassword: snap.isPassword, isEditable: snap.isEditable };
}

/**
 * Reads the live Obsidian selection once after the user explicitly clicks Translate or Read Aloud.
 */
export function readObsidianSelection(app: App): ObsidianSelectionSnapshot {
	const win = getTargetWindow();
	const doc = win.document;
	const activeEl = doc.activeElement;
	if (isPasswordInput(activeEl)) {
		return { ok: false, text: "", isPassword: true, isEditable: false, reason: "rejected:password" };
	}

	if (isTextInputControl(activeEl)) {
		const start = activeEl.selectionStart ?? 0;
		const end = activeEl.selectionEnd ?? 0;
		const selected = end > start ? activeEl.value.slice(start, end).trim() : "";
		if (!selected) {
			return { ok: false, text: "", isPassword: false, isEditable: !activeEl.readOnly && !activeEl.disabled, reason: "no-selection" };
		}
		return {
			ok: true,
			text: selected,
			isPassword: false,
			isEditable: !activeEl.readOnly && !activeEl.disabled,
			reason: "ok",
		};
	}

	const mdView = findActiveEditableMarkdownView(app, doc);
	if (mdView && mdView.editor.somethingSelected()) {
		const selected = mdView.editor.getSelection().trim();
		if (selected) {
			return { ok: true, text: selected, isPassword: false, isEditable: true, reason: "ok" };
		}
	}

	const sel = win.getSelection();
	const selected = sel && !sel.isCollapsed ? sel.toString().trim() : "";
	if (!selected) {
		return { ok: false, text: "", isPassword: false, isEditable: false, reason: "no-selection" };
	}
	return {
		ok: true,
		text: selected,
		isPassword: false,
		isEditable: selectionIsContentEditable(sel),
		reason: "ok",
	};
}

/**
 * Replaces the active editable selection inside Obsidian (main or popout window) while preserving native undo history.
 */
export function replaceObsidianSelection(app: App, replacement: string): ObsidianReplaceResult {
	if (!replacement) return { ok: false, reason: "empty-replacement" };

	const win = getTargetWindow();
	const doc = win.document;
	const activeEl = doc.activeElement;
	if (isPasswordInput(activeEl)) {
		return { ok: false, reason: "rejected:password" };
	}

	if (isTextInputControl(activeEl)) {
		if (activeEl.readOnly || activeEl.disabled) return { ok: false, reason: "readonly-input" };
		const start = activeEl.selectionStart ?? 0;
		const end = activeEl.selectionEnd ?? 0;
		if (end <= start) return { ok: false, reason: "selection-lost" };
		activeEl.focus();
		if (!tryExecInsertText(doc, replacement)) {
			activeEl.setRangeText(replacement, start, end, "end");
			activeEl.dispatchEvent(new Event("input", { bubbles: true }));
		}
		return { ok: true, reason: "replaced" };
	}

	const mdView = findActiveEditableMarkdownView(app, doc);
	if (mdView && mdView.editor.somethingSelected()) {
		mdView.editor.replaceSelection(replacement);
		return { ok: true, reason: "replaced" };
	}

	const sel = win.getSelection();
	if (sel && !sel.isCollapsed && selectionIsContentEditable(sel)) {
		if (!tryExecInsertText(doc, replacement) && sel.rangeCount > 0) {
			const range = sel.getRangeAt(0);
			range.deleteContents();
			const node = doc.createTextNode(replacement);
			range.insertNode(node);
			range.setStartAfter(node);
			range.collapse(true);
			sel.removeAllRanges();
			sel.addRange(range);
		}
		return { ok: true, reason: "replaced" };
	}

	return { ok: false, reason: "not-editable" };
}

export interface TargetWindowBounds {
	x: number;
	y: number;
	w: number;
	h: number;
}

function findMatchingObsidianWindow(app: App, target?: TargetWindowBounds): Window | null {
	if (!target || target.w <= 0 || target.h <= 0) {
		return getTargetWindow();
	}

	const windows = new Set<Window>([window, getTargetWindow()]);
	try {
		app.workspace.iterateAllLeaves((leaf) => {
			const v = leaf.view?.containerEl?.ownerDocument?.defaultView;
			if (v && v.document) windows.add(v);
		});
	} catch {
		// ignore workspace iteration errors
	}

	let bestWin: Window | null = null;
	let bestDiff = Number.POSITIVE_INFINITY;
	for (const w of windows) {
		const dpr = getDevicePixelRatio(w);
		// Compare both CSS-unscaled and DPR-scaled screen bounds (Electron screenX/outerWidth can be CSS DIPs).
		const diffDpr =
			Math.abs(w.screenX * dpr - target.x) +
			Math.abs(w.screenY * dpr - target.y) +
			Math.abs(w.outerWidth * dpr - target.w) +
			Math.abs(w.outerHeight * dpr - target.h);
		const diffRaw =
			Math.abs(w.screenX - target.x) +
			Math.abs(w.screenY - target.y) +
			Math.abs(w.outerWidth - target.w) +
			Math.abs(w.outerHeight - target.h);
		const score = Math.min(diffDpr, diffRaw);
		if (score < bestDiff) {
			bestDiff = score;
			bestWin = w;
		}
	}

	// Only accept if window bounds plausibly match the target HWND (tolerance 120px for frame/DPI rounding).
	if (bestWin && bestDiff <= 120) {
		return bestWin;
	}
	return null;
}

/**
 * Tier-0 Main-Content-Only host DOM probe for Obsidian itself:
 * locates the active workspace leaf's primary document/editor/PDF viewport in physical pixels
 * relative to the native client area (0, 0) so the native helper can offset via ClientToScreen().
 */
export function probeObsidianContentRect(app: App, target?: TargetWindowBounds): ObsidianContentRectResult {
	const win = findMatchingObsidianWindow(app, target);
	if (!win) {
		return { ok: false, clientX: 0, clientY: 0, width: 0, height: 0, reason: "window-mismatch" };
	}
	const doc = win.document;
	const dpr = getDevicePixelRatio(win);

	const activeLeaf = doc.querySelector<HTMLElement>(".workspace-leaf.mod-active");
	const candidates: (HTMLElement | null)[] = activeLeaf
		? [
				activeLeaf.querySelector<HTMLElement>(".markdown-source-view.mod-cm6 .cm-scroller"),
				activeLeaf.querySelector<HTMLElement>(".markdown-reading-view .markdown-preview-view"),
				activeLeaf.querySelector<HTMLElement>(".pdf-viewer-container"),
				activeLeaf.querySelector<HTMLElement>(".canvas-wrapper"),
				activeLeaf.querySelector<HTMLElement>(".view-content"),
		  ]
		: [
				doc.querySelector<HTMLElement>(".workspace-tabs .workspace-leaf.mod-active .view-content"),
				doc.querySelector<HTMLElement>(".workspace-split.mod-root"),
		  ];

	for (const el of candidates) {
		if (!el) continue;
		const style = win.getComputedStyle(el);
		if (style.display === "none" || style.visibility === "hidden") continue;
		const rect = el.getBoundingClientRect();
		if (rect.width >= 160 && rect.height >= 120) {
			return {
				ok: true,
				clientX: Math.round(rect.left * dpr),
				clientY: Math.round(rect.top * dpr),
				width: Math.round(rect.width * dpr),
				height: Math.round(rect.height * dpr),
				reason: "obsidian-active-leaf",
			};
		}
	}

	return { ok: false, clientX: 0, clientY: 0, width: 0, height: 0, reason: "no-active-content-pane" };
}

/**
 * Collects visible structural sub-regions (sidebars, ribbon, workspace panes, editors, previews,
 * images, videos, callouts, code blocks, tables) inside the matching Obsidian window in physical
 * client-relative pixels for Snipaste-style in-app screenshot auto-focus.
 */
export function probeObsidianSubRegions(app: App, target?: TargetWindowBounds): ObsidianSubRegion[] {
	const win = findMatchingObsidianWindow(app, target);
	if (!win) return [];
	const doc = win.document;
	const dpr = getDevicePixelRatio(win);
	const vw = win.innerWidth;
	const vh = win.innerHeight;
	if (vw <= 0 || vh <= 0) return [];

	const results: ObsidianSubRegion[] = [];
	const seen = new Set<string>();
	const MAX_REGIONS = 120;

	for (const selector of SUB_REGION_SELECTORS) {
		const nodes = doc.querySelectorAll<HTMLElement>(selector);
		for (let i = 0; i < nodes.length && results.length < MAX_REGIONS; i++) {
			const el = nodes[i];
			const style = win.getComputedStyle(el);
			if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
			const r = el.getBoundingClientRect();
			const left = Math.max(0, r.left);
			const top = Math.max(0, r.top);
			const right = Math.min(vw, r.right);
			const bottom = Math.min(vh, r.bottom);
			const w = right - left;
			const h = bottom - top;
			if (w < 52 || h < 40 || w * h < 3600) continue;
			const px = Math.round(left * dpr);
			const py = Math.round(top * dpr);
			const pw = Math.round(w * dpr);
			const ph = Math.round(h * dpr);
			const key = `${Math.round(px / 4)},${Math.round(py / 4)},${Math.round(pw / 4)},${Math.round(ph / 4)}`;
			if (seen.has(key)) continue;
			seen.add(key);
			results.push({ x: px, y: py, w: pw, h: ph });
		}
	}

	return results;
}
