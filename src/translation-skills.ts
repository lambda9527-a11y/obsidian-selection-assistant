import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ActiveSkillInstruction, CustomTranslationSkill, SelectionAssistantSettings } from "./types.ts";

export const MAX_CUSTOM_PROMPT_CHARS = 4000;
export const MAX_SKILL_FILE_READ_BYTES = 64 * 1024;
export const MAX_SKILL_BODY_CHARS = 8000;
export const MAX_TOTAL_SKILL_CHARS = 16000;
export const MAX_ENABLED_FILE_SKILLS = 5;

export const DEFAULT_TRANSLATION_CUSTOM_PROMPT = [
	"1. 保留原文不翻译：在句子与段落中，保持英文专业术语/技术名词、企业与机构名称、人名、产品/模型/库/工具名称及代码标识符的英文原文，不强行翻译或音译；若仅选中单个专业术语，直接给出简洁准确的技术中文释义（企业/人名/产品名仍保持原名）。",
	"2. 译文风格：目标语言为中文时，输出专业、准确、自然流畅的技术中文，消除直译“翻译腔”与冗长定语；目标语言为其他语言时，遵循该语言简洁地道的技术写作习惯。",
	"3. 格式与公式保留：严格保留所有 Markdown 语法与链接（如 `[文本](URL)`、`[[双链]]`、行内代码与代码块，绝不改动 URL 或路径），以及所有 LaTeX 数学公式（`$...$`、`$$...$$`、`\\(...\\)`、`\\[...\\]` 与公式环境）的原始代码与符号。",
].join("\n");

export interface CustomPromptPreset {
	id: string;
	label: string;
	prompt: string;
}

export const CUSTOM_PROMPT_PRESETS: readonly CustomPromptPreset[] = [
	{
		id: "tech-doc",
		label: "技术文档 / 论文",
		prompt:
			"面向软件工程与 AI 研究读者翻译：常见技术术语、库名、API/代码标识符与模型名保留英文原文（必要时首次出现括号注中文）；译文精准克制、逻辑清晰，保留 Markdown 与公式格式。",
	},
	{
		id: "natural-zh",
		label: "地道中文去翻译腔",
		prompt:
			"以母语级自然流畅的表达重述原意，消除英语直译的“翻译腔”与冗长定语，保持原意准确与语气一致。",
	},
	{
		id: "academic-en",
		label: "学术 / 专业英文",
		prompt:
			"将中文问题或段落译为地道、简洁、符合专业技术与学术写作习惯的英文，优先使用精准动词与自然搭配。",
	},
	{
		id: "word-concise",
		label: "词组 / 术语速查",
		prompt:
			"若选中内容为单个词或短语，优先给出最常用核心译义（多个义项用分号分隔）；若是完整句子则直接输出自然译文。",
	},
];

export type SkillSourceKind = "vault" | "custom-file" | "claude" | "agents" | "gemini" | "codex";

export interface DiscoveredSkill {
	/** Normalized absolute file path used as stable identifier in enabledSkillPaths. */
	path: string;
	/** User-friendly display path (vault-relative when inside vault, else absolute). */
	displayPath: string;
	name: string;
	description: string;
	source: SkillSourceKind;
	sourceLabel: string;
}

export interface ParsedSkillMarkdown {
	name: string;
	description: string;
	body: string;
}

export interface SkillDiscoveryOptions {
	vaultBasePath?: string;
	homeDir?: string;
	extraPaths?: readonly string[];
}

export interface ResolvedSkillsOutcome {
	skills: ActiveSkillInstruction[];
	totalChars: number;
	truncated: boolean;
	missingPaths: string[];
}

function unquoteYamlScalar(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.length >= 2) {
		const first = trimmed[0];
		const last = trimmed[trimmed.length - 1];
		if (first === '"' && last === '"') {
			return trimmed
				.slice(1, -1)
				.replace(/\\([nrt"\\])/g, (_m, ch: string) => {
					if (ch === "n" || ch === "t") return " ";
					if (ch === "r") return "";
					return ch;
				})
				.trim();
		}
		if (first === "'" && last === "'") {
			return trimmed.slice(1, -1).replace(/''/g, "'").trim();
		}
	}
	return trimmed;
}

function parseFrontmatterMetadata(fmText: string): { name?: string; description?: string } {
	const meta: { name?: string; description?: string } = {};
	let activeBlockKey: "name" | "description" | null = null;
	const blockLines: string[] = [];

	const flushBlock = (): void => {
		if (!activeBlockKey) return;
		const joined = blockLines
			.map((l) => l.trim())
			.filter(Boolean)
			.join(" ")
			.trim();
		if (joined) {
			meta[activeBlockKey] = joined;
		}
		activeBlockKey = null;
		blockLines.length = 0;
	};

	for (const line of fmText.split("\n")) {
		if (activeBlockKey) {
			if (/^[ \t]+/.test(line) || line.trim() === "") {
				blockLines.push(line);
				continue;
			}
			flushBlock();
		}
		const kv = /^([a-zA-Z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line);
		if (!kv) continue;
		const key = kv[1].toLowerCase();
		const val = kv[2].trim();
		if (key !== "name" && key !== "description") continue;
		if (/^[>|](?:[+-]\d*|\d+[+-]?)?$/.test(val)) {
			activeBlockKey = key;
			continue;
		}
		const cleaned = unquoteYamlScalar(val);
		if (cleaned) {
			meta[key] = cleaned;
		}
	}
	flushBlock();
	return meta;
}

/**
 * Parses a SKILL.md (or plain Markdown note) into metadata + instruction body.
 * Handles simple YAML frontmatter including single-line and folded/literal multiline scalars.
 */
export function parseSkillMarkdown(raw: string, fallbackName: string): ParsedSkillMarkdown {
	const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
	let name = fallbackName.trim() || "Untitled Skill";
	let description = "";
	let body = normalized.trim();

	const openFence = /^---[ \t]*\n/.exec(normalized);
	if (openFence) {
		const rest = normalized.slice(openFence[0].length);
		const endMatch = /(?:^|\n)---[ \t]*(?:\n|$)/.exec(rest);
		if (endMatch) {
			const meta = parseFrontmatterMetadata(rest.slice(0, endMatch.index));
			body = rest.slice(endMatch.index + endMatch[0].length).trim();
			if (meta.name) name = meta.name;
			if (meta.description) description = meta.description;
		}
	}

	if (!description && body) {
		for (const rawLine of body.split("\n")) {
			const clean = rawLine.trim().replace(/^#+\s*/, "").trim();
			if (clean) {
				description = clean.slice(0, 140);
				break;
			}
		}
	}

	return { name, description, body };
}

function resolveHomeDir(homeDir?: string): string {
	if (homeDir !== undefined) {
		return homeDir ? path.normalize(homeDir) : "";
	}
	return os.homedir();
}

export function normalizeSkillPath(rawPath: string, vaultBasePath?: string, homeDir?: string): string {
	const trimmed = rawPath.trim();
	if (!trimmed) return "";
	let expanded = trimmed;
	const home = resolveHomeDir(homeDir);
	if (expanded === "~") {
		if (home) expanded = home;
	} else if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
		const tail = process.platform === "win32" ? expanded.slice(2) : expanded.slice(2).replace(/\\/g, "/");
		expanded = home ? path.join(home, tail) : tail;
	} else if (process.platform !== "win32" && /^[A-Za-z]:\\/.test(expanded)) {
		// Preserve Windows drive-letter paths normalized with forward slashes on POSIX test hosts.
		return expanded.replace(/\\/g, "/");
	}
	if (path.isAbsolute(expanded)) {
		return path.normalize(expanded);
	}
	if (vaultBasePath) {
		return path.normalize(path.resolve(vaultBasePath, expanded));
	}
	return path.normalize(expanded);
}

export interface SkillPathListOptions {
	vaultBasePath?: string;
	homeDir?: string;
	caseInsensitive?: boolean;
}

export function normalizeSkillPathList(raw: unknown, options: SkillPathListOptions = {}): string[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string") continue;
		const clean = item.trim();
		if (!clean) continue;
		const key = skillPathKey(clean, options.vaultBasePath, options.homeDir, options.caseInsensitive);
		if (key && !seen.has(key)) {
			seen.add(key);
			out.push(clean);
		}
	}
	return out;
}

export function normalizeCustomTranslationSkills(raw: unknown): CustomTranslationSkill[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: CustomTranslationSkill[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const id = typeof rec.id === "string" ? rec.id.trim().slice(0, 64) : "";
		const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 80) : "";
		const description = typeof rec.description === "string" ? rec.description.trim().slice(0, 200) : "";
		const content = typeof rec.content === "string" ? rec.content.trim().slice(0, MAX_SKILL_BODY_CHARS) : "";
		const enabled = typeof rec.enabled === "boolean" ? rec.enabled : true;
		if (!id || !name || seen.has(id)) continue;
		seen.add(id);
		out.push({ id, name, description, content, enabled });
	}
	return out;
}

export function normalizeCustomPrompt(raw: unknown): string {
	if (typeof raw !== "string") return "";
	return raw.replace(/\r\n/g, "\n").trim().slice(0, MAX_CUSTOM_PROMPT_CHARS);
}

function toCanonicalKey(normalizedPath: string, caseInsensitive: boolean): string {
	const slashed = normalizedPath.replace(/\\/g, "/");
	return caseInsensitive ? slashed.toLowerCase() : slashed;
}

export function skillPathKey(
	filePath: string,
	vaultBasePath?: string,
	homeDir?: string,
	caseInsensitive: boolean = process.platform === "win32",
): string {
	return toCanonicalKey(normalizeSkillPath(filePath, vaultBasePath, homeDir), caseInsensitive);
}

function canonicalKey(filePath: string): string {
	return toCanonicalKey(path.normalize(filePath), process.platform === "win32");
}

function readUtf8Bounded(filePath: string, maxBytes = MAX_SKILL_FILE_READ_BYTES): string | null {
	let fd: number | null = null;
	try {
		fd = openSync(filePath, "r");
		const st = fstatSync(fd);
		if (!st.isFile()) return null;
		const toRead = Math.min(st.size, maxBytes);
		if (toRead <= 0) return "";
		const buf = Buffer.allocUnsafe(toRead);
		let offset = 0;
		while (offset < toRead) {
			const n = readSync(fd, buf, offset, toRead - offset, offset);
			if (n <= 0) break;
			offset += n;
		}
		let text = buf.subarray(0, offset).toString("utf8");
		if (st.size > maxBytes) {
			text = text.replace(/\uFFFD+$/, "");
		}
		return text;
	} catch {
		return null;
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd);
			} catch {
				// ignore
			}
		}
	}
}

function formatDisplayPath(absPath: string, vaultBasePath?: string): string {
	if (vaultBasePath) {
		const rel = path.relative(vaultBasePath, absPath);
		if (rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
			return rel.replace(/\\/g, "/");
		}
	}
	return absPath;
}

function fallbackSkillName(filePath: string): string {
	const base = path.basename(filePath);
	if (base.toLowerCase() === "skill.md") {
		return path.basename(path.dirname(filePath)) || "Skill";
	}
	return base.replace(/\.md$/i, "") || "Skill";
}

const VAULT_SKILL_DIRS: ReadonlyArray<{ segments: readonly string[]; source: SkillSourceKind; label: string }> = [
	{ segments: [".claude", "skills"], source: "vault", label: "Vault (.claude)" },
	{ segments: [".agents", "skills"], source: "vault", label: "Vault (.agents)" },
	{ segments: ["skills"], source: "vault", label: "Vault (skills)" },
];

const HOME_SKILL_DIRS: ReadonlyArray<{ segments: readonly string[]; source: SkillSourceKind; label: string }> = [
	{ segments: [".claude", "skills"], source: "claude", label: "全局 (.claude)" },
	{ segments: [".gemini", "config", "skills"], source: "gemini", label: "全局 (.gemini)" },
	{ segments: [".codex", "skills"], source: "codex", label: "全局 (.codex)" },
	{ segments: [".agents", "skills"], source: "agents", label: "全局 (.agents)" },
];

const SKILL_SOURCE_RANK: Readonly<Record<SkillSourceKind, number>> = {
	"custom-file": 0,
	vault: 1,
	claude: 2,
	gemini: 3,
	codex: 4,
	agents: 5,
};

function tryCollectDiscoveredSkill(
	filePath: string,
	fallbackName: string,
	source: SkillSourceKind,
	sourceLabel: string,
	vaultBasePath: string | undefined,
	seen: Set<string>,
	out: DiscoveredSkill[],
): void {
	const normalized = path.normalize(filePath);
	const key = canonicalKey(normalized);
	if (seen.has(key)) return;
	const content = readUtf8Bounded(normalized, 16 * 1024);
	if (content === null) return;
	const parsed = parseSkillMarkdown(content, fallbackName);
	if (!parsed.body) return;
	seen.add(key);
	out.push({
		path: normalized,
		displayPath: formatDisplayPath(normalized, vaultBasePath),
		name: parsed.name,
		description: parsed.description,
		source,
		sourceLabel,
	});
}

function scanSkillDirectory(
	dirPath: string,
	source: SkillSourceKind,
	sourceLabel: string,
	vaultBasePath: string | undefined,
	seen: Set<string>,
	out: DiscoveredSkill[],
): void {
	if (!dirPath || !existsSync(dirPath)) return;
	let entries;
	try {
		entries = readdirSync(dirPath, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
		if (entry.name.startsWith(".")) continue;
		const candidate = path.join(dirPath, entry.name, "SKILL.md");
		tryCollectDiscoveredSkill(candidate, entry.name, source, sourceLabel, vaultBasePath, seen, out);
	}
}

export function validateSkillFile(
	rawPath: string,
	vaultBasePath?: string,
	homeDir?: string,
): { ok: true; resolvedPath: string; parsed: ParsedSkillMarkdown } | { ok: false; error: string } {
	const resolved = normalizeSkillPath(rawPath, vaultBasePath, homeDir);
	if (!resolved) {
		return { ok: false, error: "请输入有效的 Skill 文件路径（Vault 相对路径或绝对路径）。" };
	}
	const content = readUtf8Bounded(resolved, MAX_SKILL_FILE_READ_BYTES);
	if (content === null) {
		return { ok: false, error: `找不到或无法读取文件：${resolved}` };
	}
	const parsed = parseSkillMarkdown(content, fallbackSkillName(resolved));
	if (!parsed.body) {
		return { ok: false, error: "该文件内容为空，未包含有效提示词指令。" };
	}
	return { ok: true, resolvedPath: resolved, parsed };
}

/**
 * Discovers available Markdown Skills from:
 * 1. User-linked extra skill paths (Vault notes or external SKILL.md files)
 * 2. Vault skill directories (.claude/skills, .agents/skills, skills)
 * 3. User-global agent skill directories (~/.claude/skills, ~/.agents/skills, ~/.gemini/config/skills, ~/.codex/skills)
 */
export function discoverLocalSkills(options: SkillDiscoveryOptions = {}): DiscoveredSkill[] {
	const vaultBase = options.vaultBasePath ? path.normalize(options.vaultBasePath) : undefined;
	const home = resolveHomeDir(options.homeDir);
	const seen = new Set<string>();
	const out: DiscoveredSkill[] = [];

	if (options.extraPaths) {
		for (const raw of options.extraPaths) {
			const resolved = normalizeSkillPath(raw, vaultBase, options.homeDir);
			if (!resolved) continue;
			tryCollectDiscoveredSkill(resolved, fallbackSkillName(resolved), "custom-file", "自定义文件", vaultBase, seen, out);
		}
	}

	if (vaultBase) {
		for (const dir of VAULT_SKILL_DIRS) {
			scanSkillDirectory(path.join(vaultBase, ...dir.segments), dir.source, dir.label, vaultBase, seen, out);
		}
	}

	if (home) {
		for (const dir of HOME_SKILL_DIRS) {
			scanSkillDirectory(path.join(home, ...dir.segments), dir.source, dir.label, vaultBase, seen, out);
		}
	}

	out.sort((a, b) => {
		const dr = SKILL_SOURCE_RANK[a.source] - SKILL_SOURCE_RANK[b.source];
		if (dr !== 0) return dr;
		return a.name.localeCompare(b.name, "zh-Hans-CN", { sensitivity: "base" });
	});
	return out;
}

/**
 * Resolves all currently enabled inline custom skills and file-based skills into
 * bounded instruction blocks ready for system-prompt injection.
 */
export function resolveActiveTranslationSkills(
	settings: Pick<SelectionAssistantSettings, "enabledSkillPaths" | "extraSkillPaths" | "customTranslationSkills">,
	options: { vaultBasePath?: string; homeDir?: string } = {},
): ResolvedSkillsOutcome {
	const vaultBase = options.vaultBasePath ? path.normalize(options.vaultBasePath) : undefined;
	const skills: ActiveSkillInstruction[] = [];
	const missingPaths: string[] = [];
	let totalChars = 0;
	let truncated = false;

	const pushSkill = (name: string, rawBody: string) => {
		const cleanBody = rawBody.trim();
		if (!cleanBody) return;
		const remaining = MAX_TOTAL_SKILL_CHARS - totalChars;
		if (remaining <= 0) {
			truncated = true;
			return;
		}
		const cap = Math.min(MAX_SKILL_BODY_CHARS, remaining);
		let finalBody = cleanBody;
		if (finalBody.length > cap) {
			finalBody = `${finalBody.slice(0, Math.max(0, cap - 1)).trimEnd()}…`;
			truncated = true;
		}
		skills.push({ name: name.trim() || "Skill", content: finalBody });
		totalChars += finalBody.length;
	};

	// 1. Enabled inline custom skills first (highest user intent)
	const customSkills = normalizeCustomTranslationSkills(settings.customTranslationSkills);
	for (const cs of customSkills) {
		if (!cs.enabled || !cs.content) continue;
		pushSkill(cs.name, cs.content);
	}

	// 2. Enabled file-based skills (up to MAX_ENABLED_FILE_SKILLS)
	const seen = new Set<string>();
	let loadedFileCount = 0;
	for (const rawPath of normalizeSkillPathList(settings.enabledSkillPaths, {
		vaultBasePath: vaultBase,
		homeDir: options.homeDir,
	})) {
		if (loadedFileCount >= MAX_ENABLED_FILE_SKILLS) {
			truncated = true;
			break;
		}
		const resolved = normalizeSkillPath(rawPath, vaultBase, options.homeDir);
		if (!resolved) continue;
		const key = canonicalKey(resolved);
		if (seen.has(key)) continue;
		seen.add(key);

		const rawText = readUtf8Bounded(resolved, MAX_SKILL_FILE_READ_BYTES);
		if (rawText === null) {
			missingPaths.push(rawPath);
			continue;
		}
		const parsed = parseSkillMarkdown(rawText, fallbackSkillName(resolved));
		if (!parsed.body) continue;
		loadedFileCount++;
		pushSkill(parsed.name, parsed.body);
	}

	return { skills, totalChars, truncated, missingPaths };
}
