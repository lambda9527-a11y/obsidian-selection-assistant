const ALLOWED_TAGS = new Set([
	"p",
	"br",
	"hr",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"ul",
	"ol",
	"li",
	"blockquote",
	"pre",
	"code",
	"strong",
	"b",
	"em",
	"i",
	"del",
	"s",
	"u",
	"mark",
	"sub",
	"sup",
	"table",
	"thead",
	"tbody",
	"tr",
	"th",
	"td",
	"a",
	"span",
	"div",
	"details",
	"summary",
	"kbd",
	"dl",
	"dt",
	"dd",
]);

const DROP_SUBTREE_TAGS = new Set([
	"script",
	"style",
	"template",
	"iframe",
	"frame",
	"frameset",
	"object",
	"embed",
	"applet",
	"svg",
	"math",
	"form",
	"input",
	"button",
	"select",
	"textarea",
	"video",
	"audio",
	"source",
	"track",
	"canvas",
	"noscript",
	"head",
	"title",
	"meta",
	"link",
	"base",
]);

const GLOBAL_ALLOWED_ATTRS = new Set(["class", "dir"]);

const TAG_ALLOWED_ATTRS: Record<string, ReadonlySet<string>> = {
	a: new Set(["href", "title", "rel"]),
	ol: new Set(["start"]),
	li: new Set(["value"]),
	th: new Set(["colspan", "rowspan"]),
	td: new Set(["colspan", "rowspan"]),
	details: new Set(["open"]),
};

export function isSafeRenderedUrl(rawUrl: string, attrName: string): boolean {
	const trimmed = rawUrl.trim();
	if (!trimmed) return false;
	if (attrName === "href" && trimmed.startsWith("#")) {
		return true;
	}
	const normalized = trimmed.replace(/[\u0000-\u001F\u007F\s]+/g, "").toLowerCase();
	if (attrName === "src") {
		return (
			normalized.startsWith("data:image/png;base64,") ||
			normalized.startsWith("data:image/jpeg;base64,") ||
			normalized.startsWith("data:image/gif;base64,") ||
			normalized.startsWith("data:image/webp;base64,")
		);
	}
	return (
		normalized.startsWith("https://") ||
		normalized.startsWith("http://") ||
		normalized.startsWith("mailto:") ||
		normalized.startsWith("obsidian://") ||
		normalized.startsWith("file://")
	);
}

/**
 * Validates and normalizes an external web URL strictly to `http:` or `https:` with a non-empty hostname
 * before passing to `electron.shell.openExternal`.
 */
export function normalizeExternalBrowserUrl(rawHref: string): string | null {
	const trimmed = rawHref.trim();
	if (!trimmed) return null;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		return null;
	}
	if (!parsed.hostname) {
		return null;
	}
	return parsed.toString();
}

const YAML_KEY_LINE_RE = /^[A-Za-z0-9_.-]+[ \t]*:/;
const THEMATIC_BREAK_LINE_RE = /^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;
const FENCE_OPEN_LINE_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;

function hasLeadingValidYamlFrontmatter(lines: readonly string[], firstNonEmptyIdx: number): boolean {
	if (firstNonEmptyIdx !== 0 || !/^---[ \t]*$/.test(lines[0])) {
		return false;
	}
	if (lines.length < 3 || !YAML_KEY_LINE_RE.test(lines[1])) {
		return false;
	}
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i];
		if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) {
			return i >= 2;
		}
		if (
			line.trim() === "" ||
			/^[ \t]*#/.test(line) ||
			/^[ \t]+\S/.test(line) ||
			YAML_KEY_LINE_RE.test(line)
		) {
			continue;
		}
		return false;
	}
	return false;
}

/**
 * Strips leading/trailing decorative `---` / `***` / `___` dividers in O(N) linear time
 * so Obsidian's `MarkdownRenderer.render` never misinterprets `---\n\n### 1. Section...\n\n---`
 * as a YAML frontmatter block (which would otherwise swallow the entire first section),
 * while preserving genuine YAML frontmatter (including multi-line YAML lists) and Setext H2 underlines.
 */
function trimDecorativeEdgeHorizontalRules(markdown: string): string {
	const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
	const lines = markdown.split(/\r?\n/);

	let start = 0;
	while (start < lines.length && lines[start].trim() === "") {
		start++;
	}
	if (start >= lines.length) {
		return markdown;
	}

	const hasFrontmatter = hasLeadingValidYamlFrontmatter(lines, start);
	if (!hasFrontmatter && THEMATIC_BREAK_LINE_RE.test(lines[start])) {
		start++;
		while (start < lines.length && lines[start].trim() === "") {
			start++;
		}
	}

	let end = lines.length - 1;
	while (end >= start && lines[end].trim() === "") {
		end--;
	}
	if (
		end >= start &&
		THEMATIC_BREAK_LINE_RE.test(lines[end]) &&
		(end === start || lines[end - 1].trim() === "")
	) {
		end--;
		while (end >= start && lines[end].trim() === "") {
			end--;
		}
	}

	if (start === 0 && end === lines.length - 1) {
		return markdown;
	}
	if (start > end) {
		return "";
	}
	return lines.slice(start, end + 1).join(eol);
}

function neutralizeInlineSegment(segment: string): string {
	if (!segment.includes("<")) {
		return segment;
	}
	let out = "";
	let i = 0;
	const n = segment.length;
	while (i < n) {
		const ch = segment[i];
		if (ch === "`") {
			let runEnd = i + 1;
			while (runEnd < n && segment[runEnd] === "`") {
				runEnd++;
			}
			const runLen = runEnd - i;
			let searchPos = runEnd;
			let matchedClose = -1;
			while (searchPos < n) {
				const nextTick = segment.indexOf("`", searchPos);
				if (nextTick === -1) break;
				let closeEnd = nextTick + 1;
				while (closeEnd < n && segment[closeEnd] === "`") {
					closeEnd++;
				}
				if (closeEnd - nextTick === runLen) {
					matchedClose = nextTick;
					break;
				}
				searchPos = closeEnd;
			}
			if (matchedClose !== -1) {
				out += segment.slice(i, matchedClose + runLen);
				i = matchedClose + runLen;
				continue;
			}
			out += segment.slice(i, runEnd);
			i = runEnd;
			continue;
		}
		if (ch === "<") {
			const brMatch = /^<br[ \t]*\/?>/i.exec(segment.slice(i, i + 12));
			if (brMatch) {
				out += "<br>";
				i += brMatch[0].length;
				continue;
			}
			const nextCh = i + 1 < n ? segment[i + 1] : "";
			if (nextCh && /[A-Za-z!/?]/.test(nextCh)) {
				out += "&lt;";
				i++;
				continue;
			}
		}
		out += ch;
		i++;
	}
	return out;
}

/**
 * Escapes raw HTML tags (including multi-line `<img\nsrc=...>` and unclosed tags) outside
 * CommonMark line-start fenced code blocks and inline backtick code spans before passing
 * untrusted LLM text to Obsidian's `MarkdownRenderer.render`, and strips decorative edge `---` rules.
 */
export function neutralizeUnsafeRawHtmlInMarkdown(markdown: string): string {
	if (!markdown) {
		return markdown;
	}
	const cleaned = trimDecorativeEdgeHorizontalRules(markdown);
	if (!cleaned.includes("<")) {
		return cleaned;
	}

	const eol = cleaned.includes("\r\n") ? "\r\n" : "\n";
	const lines = cleaned.split(/\r?\n/);
	const resultParts: string[] = [];
	let proseBuffer: string[] = [];
	let activeFenceChar = "";
	let activeFenceLen = 0;

	const flushProse = (): void => {
		if (proseBuffer.length === 0) return;
		resultParts.push(neutralizeInlineSegment(proseBuffer.join(eol)));
		proseBuffer = [];
	};

	for (const line of lines) {
		if (!activeFenceChar) {
			const openMatch = FENCE_OPEN_LINE_RE.exec(line);
			if (openMatch && (openMatch[1][0] !== "`" || !openMatch[2].includes("`"))) {
				flushProse();
				activeFenceChar = openMatch[1][0];
				activeFenceLen = openMatch[1].length;
				resultParts.push(line);
				continue;
			}
			proseBuffer.push(line);
		} else {
			resultParts.push(line);
			const trimmedStart = line.replace(/^[ \t]{0,3}/, "");
			if (
				trimmedStart.startsWith(activeFenceChar.repeat(activeFenceLen)) &&
				/^[`~]+[ \t]*$/.test(trimmedStart)
			) {
				activeFenceChar = "";
				activeFenceLen = 0;
			}
		}
	}
	flushProse();
	return resultParts.join(eol);
}

export interface DomAttributeLike {
	readonly name: string;
	readonly value: string;
}

export interface SanitizableElementLike {
	readonly tagName: string;
	readonly attributes: ArrayLike<DomAttributeLike>;
	readonly children: ArrayLike<SanitizableElementLike>;
	innerHTML: string;
	remove(): void;
	removeAttribute(name: string): void;
	setAttribute(name: string, value: string): void;
	replaceWith?(...nodes: unknown[]): void;
	readonly childNodes?: ArrayLike<unknown>;
}

/**
 * Strict DOM allowlist sanitizer:
 * - Drops dangerous/active subtrees (`script`, `template`, `iframe`, `svg`, `img`, `video`, `form`, etc.).
 * - Unwraps unknown non-allowlisted wrapper tags (or removes them if `replaceWith` is unavailable).
 * - Strips all attributes not in `GLOBAL_ALLOWED_ATTRS` / `TAG_ALLOWED_ATTRS` (blocking `id`/`name` DOM clobbering,
 *   `on*` handlers, `style`, `srcset`, `ping`, `srcdoc`, etc.).
 */
export function sanitizeRenderedDomInPlace(root: SanitizableElementLike): string {
	const walk = (parent: SanitizableElementLike): void => {
		const children = Array.from(parent.children);
		for (const child of children) {
			const tag = child.tagName.toLowerCase();
			if (DROP_SUBTREE_TAGS.has(tag) || tag === "img") {
				child.remove();
				continue;
			}

			if (!ALLOWED_TAGS.has(tag)) {
				walk(child);
				if (typeof child.replaceWith === "function" && child.childNodes) {
					child.replaceWith(...Array.from(child.childNodes));
				} else {
					child.remove();
				}
				continue;
			}

			const tagAllowed = TAG_ALLOWED_ATTRS[tag];
			for (const attr of Array.from(child.attributes)) {
				const rawName = attr.name;
				const lowerName = rawName.toLowerCase();
				const allowed =
					GLOBAL_ALLOWED_ATTRS.has(lowerName) || Boolean(tagAllowed?.has(lowerName));
				if (!allowed) {
					child.removeAttribute(rawName);
					continue;
				}
				if (lowerName === "href") {
					if (!isSafeRenderedUrl(attr.value, "href")) {
						child.removeAttribute(rawName);
					} else {
						const cleanHref = attr.value.replace(
							/^[\u0000-\u0020\u007F]+|[\u0000-\u0020\u007F]+$/g,
							"",
						);
						child.setAttribute("href", cleanHref);
						child.setAttribute("rel", "noopener noreferrer");
					}
				} else if ((lowerName === "colspan" || lowerName === "rowspan" || lowerName === "start" || lowerName === "value") && !/^\d{1,3}$/.test(attr.value.trim())) {
					child.removeAttribute(rawName);
				}
			}

			walk(child);
		}
	};

	walk(root);
	return root.innerHTML;
}

export function escapePlainHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}
