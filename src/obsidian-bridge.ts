import { App, MarkdownView } from "obsidian";

export interface ObsidianSelectionAnchor {
	clientX: number;
	clientY: number;
	clientW: number;
	clientH: number;
	screenX: number;
	screenY: number;
	screenW: number;
	screenH: number;
}

export interface ObsidianSelectionProbe {
	hasSelection: boolean;
	isPassword: boolean;
	isEditable: boolean;
	anchor?: ObsidianSelectionAnchor;
}

export interface ObsidianEditorPosition {
	line: number;
	ch: number;
}

export type ObsidianSelectionTargetSnapshot =
	| {
			kind: "input";
			win: Window;
			element: HTMLInputElement | HTMLTextAreaElement;
			start: number;
			end: number;
			rawSelectedText: string;
			selectedText: string;
	  }
	| {
			kind: "markdown";
			win: Window;
			view: MarkdownView;
			filePath: string | null;
			from: ObsidianEditorPosition | null;
			to: ObsidianEditorPosition | null;
			rawSelectedText: string;
			selectedText: string;
	  }
	| {
			kind: "contenteditable";
			win: Window;
			activeElement: Element | null;
			startContainer: Node;
			startOffset: number;
			endContainer: Node;
			endOffset: number;
			rawSelectedText: string;
			selectedText: string;
	  };

export interface ObsidianSelectionSnapshot {
	ok: boolean;
	text: string;
	isPassword: boolean;
	isEditable: boolean;
	reason: string;
	target?: ObsidianSelectionTargetSnapshot;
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

function selectionIsContentEditable(sel: Selection | null, activeEl?: Element | null): boolean {
	if (!sel || sel.rangeCount === 0) return false;
	const anchorNode = sel.anchorNode;
	const focusNode = sel.focusNode;
	const anchorEl = anchorNode && anchorNode.nodeType === Node.ELEMENT_NODE ? (anchorNode as HTMLElement) : anchorNode?.parentElement ?? null;
	const focusEl = focusNode && focusNode.nodeType === Node.ELEMENT_NODE ? (focusNode as HTMLElement) : focusNode?.parentElement ?? null;
	const inExplicitNonEditable = (el: HTMLElement | null): boolean =>
		Boolean(el && typeof el.closest === "function" && el.closest('[contenteditable="false"]'));
	if (inExplicitNonEditable(anchorEl) || inExplicitNonEditable(focusEl)) return false;

	if (
		activeEl &&
		(activeEl as HTMLElement).isContentEditable &&
		anchorNode &&
		typeof activeEl.contains === "function" &&
		activeEl.contains(anchorNode) &&
		(!focusNode || activeEl.contains(focusNode))
	) {
		return true;
	}
	if (!anchorEl) return false;
	return Boolean(anchorEl.isContentEditable && (!focusEl || focusEl.isContentEditable));
}

const MAX_SELECT_ALL_ANCHOR_HEIGHT = 44;

/**
 * Computes a viewport-clamped anchor rectangle for the active Obsidian selection (or focused input),
 * capped to a compact top band so multi-paragraph Ctrl+A / Cmd+A selections anchor near the top edge.
 */
export function computeObsidianSelectionAnchor(app: App): ObsidianSelectionAnchor | undefined {
	const win = getTargetWindow();
	const doc = win.document;
	const vw = win.innerWidth || 0;
	const vh = win.innerHeight || 0;
	if (vw <= 0 || vh <= 0) return undefined;

	let rawRect: { left: number; top: number; width: number; height: number } | null = null;
	const activeEl = doc.activeElement;
	if (isTextInputControl(activeEl)) {
		const r = activeEl.getBoundingClientRect();
		if (r.width > 0 && r.height > 0) {
			rawRect = r;
		}
	} else {
		const sel = win.getSelection();
		if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
			try {
				const range = sel.getRangeAt(0);
				const rect = range.getBoundingClientRect();
				if (rect.width > 0 && rect.height > 0) {
					rawRect = rect;
				} else {
					const rects = range.getClientRects();
					for (let i = 0; i < rects.length; i += 1) {
						const r = rects.item(i);
						if (r && r.width > 0 && r.height > 0) {
							rawRect = r;
							break;
						}
					}
				}
			} catch {
				// Fall through to editor / activeElement rect.
			}
		}
		if (!rawRect) {
			const cmEditor =
				activeEl?.closest(".cm-editor") ??
				findActiveEditableMarkdownView(app, doc)?.contentEl?.querySelector(".cm-editor") ??
				null;
			const fallbackEl = cmEditor ?? (activeEl && activeEl !== doc.body ? activeEl : null);
			if (fallbackEl) {
				const r = fallbackEl.getBoundingClientRect();
				if (r.width > 0 && r.height > 0) {
					rawRect = r;
				}
			}
		}
	}

	if (!rawRect) return undefined;

	const left = Math.max(0, Math.min(vw, rawRect.left));
	const right = Math.max(0, Math.min(vw, rawRect.left + rawRect.width));
	const top = Math.max(0, Math.min(vh, rawRect.top));
	const bottom = Math.max(0, Math.min(vh, rawRect.top + rawRect.height));
	const width = right - left;
	const height = Math.min(bottom - top, MAX_SELECT_ALL_ANCHOR_HEIGHT);
	if (width <= 0 || height <= 0) return undefined;

	const dpr = getDevicePixelRatio(win);
	const chromeTop = Math.max(0, (win.outerHeight || 0) - (win.innerHeight || 0));
	const chromeLeft = Math.max(0, Math.round(((win.outerWidth || 0) - (win.innerWidth || 0)) / 2));

	return {
		clientX: Math.round(left * dpr),
		clientY: Math.round(top * dpr),
		clientW: Math.max(4, Math.round(width * dpr)),
		clientH: Math.max(16, Math.round(height * dpr)),
		screenX: Math.round((win.screenX || 0) + chromeLeft + left),
		screenY: Math.round((win.screenY || 0) + chromeTop + top),
		screenW: Math.max(4, Math.round(width)),
		screenH: Math.max(16, Math.round(height)),
	};
}

/**
 * Probes whether Obsidian (main or popout window) currently has a non-empty, non-password selection WITHOUT returning text.
 */
export function probeObsidianSelection(app: App): ObsidianSelectionProbe {
	const snap = readObsidianSelection(app);
	return {
		hasSelection: snap.ok,
		isPassword: snap.isPassword,
		isEditable: snap.isEditable,
		anchor: snap.ok ? computeObsidianSelectionAnchor(app) : undefined,
	};
}

function readMarkdownCursorPos(
	view: MarkdownView,
	which: "from" | "to",
): ObsidianEditorPosition | null {
	const getCursor = (
		view.editor as unknown as {
			getCursor?: (pos: "from" | "to") => ObsidianEditorPosition | undefined;
		}
	).getCursor;
	if (typeof getCursor !== "function") return null;
	const pos = getCursor.call(view.editor, which);
	if (pos && typeof pos.line === "number" && typeof pos.ch === "number") {
		return { line: pos.line, ch: pos.ch };
	}
	return null;
}

function editorPositionsMatch(
	a: ObsidianEditorPosition | null,
	b: ObsidianEditorPosition | null,
): boolean {
	if (!a || !b) return true;
	return a.line === b.line && a.ch === b.ch;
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
		const rawSelected = end > start ? activeEl.value.slice(start, end) : "";
		const selected = rawSelected.trim();
		const isEditable = !activeEl.readOnly && !activeEl.disabled;
		if (!selected) {
			return { ok: false, text: "", isPassword: false, isEditable, reason: "no-selection" };
		}
		return {
			ok: true,
			text: selected,
			isPassword: false,
			isEditable,
			reason: "ok",
			...(isEditable
				? {
						target: {
							kind: "input",
							win,
							element: activeEl,
							start,
							end,
							rawSelectedText: rawSelected,
							selectedText: selected,
						},
					}
				: {}),
		};
	}

	const mdView = findActiveEditableMarkdownView(app, doc);
	if (mdView && mdView.editor.somethingSelected()) {
		const rawSelected = mdView.editor.getSelection();
		const selected = rawSelected.trim();
		if (selected) {
			return {
				ok: true,
				text: selected,
				isPassword: false,
				isEditable: true,
				reason: "ok",
				target: {
					kind: "markdown",
					win,
					view: mdView,
					filePath: mdView.file?.path ?? null,
					from: readMarkdownCursorPos(mdView, "from"),
					to: readMarkdownCursorPos(mdView, "to"),
					rawSelectedText: rawSelected,
					selectedText: selected,
				},
			};
		}
	}

	const sel = win.getSelection();
	const rawSelected = sel && !sel.isCollapsed ? sel.toString() : "";
	const selected = rawSelected.trim();
	if (!selected) {
		return { ok: false, text: "", isPassword: false, isEditable: false, reason: "no-selection" };
	}
	const isEditable = selectionIsContentEditable(sel, activeEl);
	let target: ObsidianSelectionTargetSnapshot | undefined;
	if (isEditable && sel && sel.rangeCount > 0) {
		const range = sel.getRangeAt(0);
		target = {
			kind: "contenteditable",
			win,
			activeElement: activeEl ?? null,
			startContainer: range.startContainer,
			startOffset: range.startOffset,
			endContainer: range.endContainer,
			endOffset: range.endOffset,
			rawSelectedText: rawSelected,
			selectedText: selected,
		};
	}
	return {
		ok: true,
		text: selected,
		isPassword: false,
		isEditable,
		reason: "ok",
		...(target ? { target } : {}),
	};
}

/**
 * Replaces the active editable selection inside Obsidian (main or popout window) while preserving native undo history.
 * When `expectedTarget` is supplied, fails closed (`window-changed` / `selection-changed`) if the active window,
 * editor view/note, input element, range offsets, or selected source text changed after the action started.
 */
export function replaceObsidianSelection(
	app: App,
	replacement: string,
	expectedTarget?: ObsidianSelectionTargetSnapshot,
): ObsidianReplaceResult {
	if (!replacement) return { ok: false, reason: "empty-replacement" };

	const win = getTargetWindow();
	const doc = win.document;
	const activeEl = doc.activeElement;
	if (isPasswordInput(activeEl)) {
		return { ok: false, reason: "rejected:password" };
	}

	if (expectedTarget) {
		if (win !== expectedTarget.win) {
			return { ok: false, reason: "window-changed" };
		}

		if (expectedTarget.kind === "input") {
			const el = expectedTarget.element;
			if (activeEl !== el) return { ok: false, reason: "selection-changed" };
			if (el.readOnly || el.disabled) return { ok: false, reason: "readonly-input" };
			const start = el.selectionStart ?? 0;
			const end = el.selectionEnd ?? 0;
			if (end <= start) return { ok: false, reason: "selection-lost" };
			if (
				start !== expectedTarget.start ||
				end !== expectedTarget.end ||
				el.value.slice(start, end) !== expectedTarget.rawSelectedText
			) {
				return { ok: false, reason: "selection-changed" };
			}
			el.focus();
			if (!tryExecInsertText(doc, replacement)) {
				el.setRangeText(replacement, start, end, "end");
				el.dispatchEvent(new Event("input", { bubbles: true }));
			}
			return { ok: true, reason: "replaced" };
		}

		if (expectedTarget.kind === "markdown") {
			const mdView = findActiveEditableMarkdownView(app, doc);
			if (
				!mdView ||
				mdView !== expectedTarget.view ||
				(mdView.file?.path ?? null) !== expectedTarget.filePath
			) {
				return { ok: false, reason: "selection-changed" };
			}
			if (!mdView.editor.somethingSelected()) {
				return { ok: false, reason: "selection-lost" };
			}
			const curRaw = mdView.editor.getSelection();
			const curFrom = readMarkdownCursorPos(mdView, "from");
			const curTo = readMarkdownCursorPos(mdView, "to");
			if (
				curRaw !== expectedTarget.rawSelectedText ||
				curRaw.trim() !== expectedTarget.selectedText ||
				!editorPositionsMatch(expectedTarget.from, curFrom) ||
				!editorPositionsMatch(expectedTarget.to, curTo)
			) {
				return { ok: false, reason: "selection-changed" };
			}
			mdView.editor.replaceSelection(replacement);
			return { ok: true, reason: "replaced" };
		}

		const sel = win.getSelection();
		if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
			return { ok: false, reason: "selection-lost" };
		}
		if (!selectionIsContentEditable(sel, activeEl)) {
			return { ok: false, reason: "not-editable" };
		}
		const range = sel.getRangeAt(0);
		if (
			range.startContainer !== expectedTarget.startContainer ||
			range.startOffset !== expectedTarget.startOffset ||
			range.endContainer !== expectedTarget.endContainer ||
			range.endOffset !== expectedTarget.endOffset ||
			sel.toString() !== expectedTarget.rawSelectedText
		) {
			return { ok: false, reason: "selection-changed" };
		}
		if (!tryExecInsertText(doc, replacement)) {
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
	if (sel && !sel.isCollapsed && selectionIsContentEditable(sel, activeEl)) {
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
