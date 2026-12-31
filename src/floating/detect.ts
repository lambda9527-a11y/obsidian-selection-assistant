import type { FloatingCompanionSettings, FloatingSourceKind } from "./types.ts";

const TRADITIONAL_ONLY_CHARS = new Set(
	"體國學語說這為會發經實時間開關點問題書寫對應與關於門無現業萬億邊區處數電機車頭風飛馬鳥魚龍廣東華長見聽讀讓給從還進過選種際",
);

const SIMPLIFIED_ONLY_CHARS = new Set(
	"体国学语说这为会发经实时间开关点问题书写对应与关于门无现业万亿边区处数电机车头风飞马鸟鱼龙广东华长见听读让给从还进过选种际",
);

const URL_RE = /^(?:https?|ftp|obsidian):\/\/\S+$/i;

const STRONG_MARKDOWN_PROSE_RE =
	/(?:^\|.+\|[ \t]*\r?\n\|[\s:|-]+\||^\s*(?:[-*+]|\d+\.)\s+(?:\*\*[^*\r\n]+\*\*|\[[^\]\[\r\n]+\]\([^()\r\n]+\)))/m;
const CODE_LINE_START_RE =
	/^(?:import\s+|from\s+[A-Za-z_][\w.]*\s+import\s+|export\s+(?:default|const|let|var|function|class|interface|type)\b|(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=|(?:async\s+)?function\s+[A-Za-z_$]|(?:pub\s+)?(?:fn|struct|enum|impl|trait|mod)\s+[A-Za-z_]|def\s+[A-Za-z_]\w*\s*\(|class\s+[A-Za-z_]\w*[\s(:{]|interface\s+[A-Za-z_]\w*|type\s+[A-Za-z_]\w*\s*=|SELECT\s+.+\s+FROM\b|INSERT\s+INTO\b|UPDATE\s+\S+\s+SET\b|DELETE\s+FROM\b|CREATE\s+(?:TABLE|INDEX|VIEW)\b)/m;
const CODE_SYNTAX_RE =
	/(?:=>|===|!==|\|\||&&|\bconsole\.log\(|\bSystem\.out\.|->\s*[A-Za-z_]|<\/[a-zA-Z][\w:-]*>|<\s*[a-zA-Z][\w:-]*\s+[a-zA-Z_:][\w:.-]*\s*=)/;
const CODE_BLOCK_BODY_RE = /\{\s*\r?\n[\s\S]*?(?:;\s*$|return\s+|const\s+|let\s+|var\s+|if\s*\(|for\s*\()[\s\S]*?\}/m;

function isSingleOuterCodeFence(trimmed: string): boolean {
	const match = /^(`{3,}|~{3,})[^\r\n]*\r?\n([\s\S]*?)\r?\n\1$/.exec(trimmed);
	if (!match) {
		return false;
	}
	const openFence = match[1];
	if (openFence[0] === "`") {
		const firstLineEnd = trimmed.indexOf("\n");
		const info = trimmed.slice(openFence.length, firstLineEnd).replace(/\r$/, "");
		if (info.includes("`")) return false;
	}
	const innerBody = match[2];
	const fenceChar = openFence[0];
	const closingInsideRe = new RegExp(`^\\s*${fenceChar}{${openFence.length},}\\s*$`, "m");
	return !closingInsideRe.test(innerBody);
}

const SENTENCE_PUNCT_RE = /[.!?。！？；;：:,，]/;

export function detectLanguage(text: string): string {
	const cleaned = text.replace(/https?:\/\/\S+/gi, " ").trim();
	if (!cleaned) {
		return "unknown";
	}

	let hanCount = 0;
	let kanaCount = 0;
	let hangulCount = 0;
	let cyrillicCount = 0;
	let latinCount = 0;
	let tradScore = 0;
	let simpScore = 0;

	for (const ch of cleaned) {
		const cp = ch.codePointAt(0) ?? 0;
		if (
			(cp >= 0x3040 && cp <= 0x309f) ||
			(cp >= 0x30a0 && cp <= 0x30ff) ||
			(cp >= 0x31f0 && cp <= 0x31ff)
		) {
			kanaCount++;
		} else if (
			(cp >= 0xac00 && cp <= 0xd7af) ||
			(cp >= 0x1100 && cp <= 0x11ff) ||
			(cp >= 0x3130 && cp <= 0x318f)
		) {
			hangulCount++;
		} else if (cp >= 0x0400 && cp <= 0x04ff) {
			cyrillicCount++;
		} else if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf)) {
			hanCount++;
			if (TRADITIONAL_ONLY_CHARS.has(ch)) {
				tradScore++;
			} else if (SIMPLIFIED_ONLY_CHARS.has(ch)) {
				simpScore++;
			}
		} else if (
			(cp >= 0x0041 && cp <= 0x005a) ||
			(cp >= 0x0061 && cp <= 0x007a) ||
			(cp >= 0x00c0 && cp <= 0x024f)
		) {
			latinCount++;
		}
	}

	const cjkTotal = hanCount + kanaCount + hangulCount;
	if (kanaCount > 0 && (kanaCount >= 2 || kanaCount >= cjkTotal * 0.08)) {
		return "ja";
	}
	if (hangulCount > 0 && hangulCount >= hanCount) {
		return "ko";
	}
	if (hanCount > 0 && hanCount >= cyrillicCount && hanCount >= latinCount * 0.25) {
		return tradScore > simpScore ? "zh-Hant" : "zh-Hans";
	}
	if (cyrillicCount > 0 && cyrillicCount >= latinCount) {
		return "ru";
	}
	if (latinCount > 0) {
		if (/[ñ¿¡]/i.test(cleaned)) {
			return "es";
		}
		if (/[ßäöÄÖ]/.test(cleaned)) {
			return "de";
		}
		if (/[çàèêîôœùÇÀÈÊÎÔŒÙ]/.test(cleaned)) {
			return "fr";
		}
		return "en";
	}

	return "unknown";
}

function stripFencedCodeBlocks(text: string): string {
	if (!text.includes("```") && !text.includes("~~~")) {
		return text;
	}
	const lines = text.split(/\r?\n/);
	const kept: string[] = [];
	let fenceChar = "";
	let fenceLen = 0;
	for (const line of lines) {
		if (!fenceChar) {
			const m = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
			if (m && (m[1][0] !== "`" || !m[2].includes("`"))) {
				fenceChar = m[1][0];
				fenceLen = m[1].length;
				continue;
			}
			kept.push(line);
		} else {
			const trimmedStart = line.replace(/^[ \t]{0,3}/, "");
			if (
				trimmedStart.startsWith(fenceChar.repeat(fenceLen)) &&
				/^[`~]+[ \t]*$/.test(trimmedStart)
			) {
				fenceChar = "";
				fenceLen = 0;
			}
		}
	}
	return kept.join("\n");
}

function isLikelyCode(trimmed: string): boolean {
	if (isSingleOuterCodeFence(trimmed)) {
		return true;
	}
	const withoutFences = stripFencedCodeBlocks(trimmed);
	if (!withoutFences.trim()) {
		return true;
	}
	if (STRONG_MARKDOWN_PROSE_RE.test(withoutFences)) {
		return false;
	}
	// Linear O(N) strip of inline code spans and Markdown links so backticked symbols or `[label](url)` don't trigger code regexes.
	const strippedProse = withoutFences
		.replace(/`[^`\r\n]+`/g, " ")
		.replace(/\[[^\]\[\r\n]*\]\([^()\r\n]*\)/g, " ");

	// Multi-item prose bullet/numbered lists without code statement starters are Markdown text, not code.
	const listLineCount = (strippedProse.match(/^\s*(?:[-*+]|\d+\.)\s+\S/gm) ?? []).length;
	if (listLineCount >= 2 && !CODE_LINE_START_RE.test(strippedProse)) {
		return false;
	}

	if (CODE_LINE_START_RE.test(strippedProse)) {
		return true;
	}
	if (CODE_SYNTAX_RE.test(strippedProse)) {
		return true;
	}
	if (/^#{1,6}\s+\S/m.test(strippedProse)) {
		return false;
	}
	if (strippedProse.includes("\n") && CODE_BLOCK_BODY_RE.test(strippedProse)) {
		return true;
	}
	if (
		trimmed.startsWith("{") &&
		trimmed.endsWith("}") &&
		trimmed.includes("\n") &&
		/"[^"\n]+"\s*:/.test(trimmed)
	) {
		return true;
	}
	if (/^[a-zA-Z_$][\w$.]*\([^()\n]*\)\s*;?$/.test(strippedProse)) {
		return true;
	}
	return false;
}

function isDictionaryTerm(trimmed: string): boolean {
	if (!trimmed || trimmed.includes("\n") || trimmed.length > 64) {
		return false;
	}
	if (SENTENCE_PUNCT_RE.test(trimmed)) {
		return false;
	}
	if (/^(?:\.?\.?\/|[A-Za-z]:\\)/.test(trimmed)) {
		return false;
	}

	const hasCjk = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(trimmed);
	if (hasCjk) {
		return [...trimmed].length <= 8 && !/\s/.test(trimmed);
	}

	const words = trimmed.split(/\s+/);
	if (words.length > 3) {
		return false;
	}
	return words.every((word) => /^[A-Za-z\u00c0-\u024f][A-Za-z\u00c0-\u024f0-9'-]*$/.test(word));
}

export function classifySourceKind(text: string, dictionaryEnabled: boolean): FloatingSourceKind {
	const trimmed = text.trim();
	if (!trimmed) {
		return "text";
	}
	if (URL_RE.test(trimmed)) {
		return "url";
	}
	if (isLikelyCode(trimmed)) {
		return "code";
	}
	if (dictionaryEnabled && isDictionaryTerm(trimmed)) {
		return "term";
	}
	return "text";
}

export function shouldSkipAutoTranslation(
	kind: FloatingSourceKind,
	settings: Pick<FloatingCompanionSettings, "skipUrlAndCodeTranslation">,
): boolean {
	return Boolean(settings.skipUrlAndCodeTranslation && (kind === "url" || kind === "code"));
}

export function formatSkippedSourceMarkdown(rawText: string, kind: FloatingSourceKind): string {
	const trimmed = rawText.trim();
	if (!trimmed) {
		return "";
	}
	if (kind === "url") {
		return trimmed;
	}
	if (kind === "code") {
		if (isSingleOuterCodeFence(trimmed)) {
			return trimmed;
		}
		const backtickRuns = trimmed.match(/`+/g);
		const maxBackticks = backtickRuns
			? backtickRuns.reduce((max, r) => Math.max(max, r.length), 0)
			: 0;
		const fence = "`".repeat(Math.max(3, maxBackticks + 1));
		return `${fence}\n${trimmed}\n${fence}`;
	}
	return trimmed;
}

export function computeContentHash(text: string): string {
	// Dual 32-bit FNV-1a (64-bit hex digest) for fast, zero-dependency synchronous hashing.
	let h1 = 0x811c9dc5;
	let h2 = 0x811c9dc5 ^ 0x9e3779b9;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		h1 ^= code & 0xff;
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= (code >>> 8) ^ (code & 0xff);
		h2 = Math.imul(h2, 0x01000193);
	}
	return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

export function computeDedupKey(
	kind: FloatingSourceKind,
	targetLang: string,
	contentHash: string,
): string {
	return `${kind}:${targetLang}:${contentHash}`;
}
