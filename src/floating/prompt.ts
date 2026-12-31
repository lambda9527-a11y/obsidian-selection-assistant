import { detectLanguage as detectMainLanguage } from "../detect.ts";
import { getLanguage, LANGUAGES } from "../languages.ts";
import {
	buildSelectionExplainPrompt,
	buildSelectionPromptOptimizationPrompt,
	buildSelectionSummaryPrompt,
} from "../prompt.ts";
import type { ActiveSkillInstruction, CardActionMode } from "../types.ts";
import { getLanguageEnglishName, getLanguageLabel } from "./languages.ts";
import type { ChatMessage, FloatingSourceKind } from "./types.ts";

function formatLanguageDisplay(code: string): string {
	const english = getLanguageEnglishName(code);
	const label = getLanguageLabel(code);
	if (english === label) {
		return `${english} (${code})`;
	}
	return `${english} / ${label} (${code})`;
}

function buildNonTermInstruction(sourceKind: FloatingSourceKind, sourceDisplay: string, targetDisplay: string): string {
	switch (sourceKind) {
		case "code":
			return `The input is source code or a technical snippet. Translate comments, docstrings, and natural-language strings/explanations into ${targetDisplay} while preserving all code syntax, identifiers, symbols, indentation, and fenced code formatting verbatim.`;
		case "url":
			return `The input is a URL. Preserve the exact URL verbatim inside Markdown and provide a brief explanation or label in ${targetDisplay} without altering or truncating the link.`;
		case "text":
		default:
			return `Translate the input text from ${sourceDisplay} into natural, idiomatic ${targetDisplay}.`;
	}
}

function formatSkillsBlock(skills?: readonly ActiveSkillInstruction[]): string {
	if (!skills || skills.length === 0) return "";
	const blocks = skills
		.map((s) => {
			const name = s.name.trim();
			const content = s.content.trim();
			if (!content) return "";
			return name ? `### Skill: ${name}\n${content}` : content;
		})
		.filter(Boolean);
	return blocks.length > 0 ? `Active translation skills:\n${blocks.join("\n\n")}` : "";
}

export function buildTranslationMessages(
	sourceText: string,
	sourceKind: FloatingSourceKind,
	detectedLang: string,
	targetLang: string,
	customRules: string,
	skills?: readonly ActiveSkillInstruction[],
): ChatMessage[] {
	const targetDisplay = formatLanguageDisplay(targetLang);
	const sourceDisplay =
		detectedLang && detectedLang !== "unknown"
			? formatLanguageDisplay(detectedLang)
			: "the source language";
	const rulesBlock = customRules.trim();
	const skillsBlock = formatSkillsBlock(skills);

	let systemContent: string;

	if (sourceKind === "term") {
		const sections = [
			`You are a concise, authoritative bilingual technical dictionary assistant.`,
			`Create a clean Markdown **Dictionary Card** explaining the given term from ${sourceDisplay} into ${targetDisplay}.`,
			`Structure the card cleanly in Markdown using:`,
			`- **Headword & Reading**: Show the term with pronunciation (IPA, Pinyin, or Kana/Romaji when helpful) and part of speech.`,
			`- **Core Meanings**: Concise, accurate definitions in ${targetDisplay} (prioritizing technical/academic senses if relevant).`,
			`- **Usage & Nuance**: Brief collocations or domain context notes if helpful.`,
			`- **Examples**: 1–2 short, natural bilingual example sentences.`,
			`Keep the layout compact and scannable. Output only the Markdown card with no conversational preamble.`,
		];
		if (rulesBlock) {
			sections.push(`Additional rules:\n${rulesBlock}`);
		}
		if (skillsBlock) {
			sections.push(skillsBlock);
		}
		systemContent = sections.join("\n\n");
	} else {
		const kindInstruction = buildNonTermInstruction(sourceKind, sourceDisplay, targetDisplay);
		const defaultPreservation =
			"Preserve all Markdown headings, horizontal rules (`---`), nested list indentation, GFM pipe tables (each row on one line with exact column count), links (`[text](URL)`, `[file](file:///...)`, `[[wikilinks]]` with exact targets), inline code, fenced code blocks, and LaTeX math (`$...$`, `$$...$$`, `\\(...\\)`, `\\[...\\]`) verbatim.";

		const sections = [
			`You are an expert technical translator for Obsidian notes.`,
			kindInstruction,
			`Maintain exact Markdown structural hierarchy: headings (\`#\`–\`######\`), horizontal rules (\`---\`), nested list indentation, GFM pipe tables (keep every table row on a single line with exact pipe column count, using \`<br>\` if an in-cell line break is needed), inline code spans, and link targets (\`https://...\`, \`file:///...\`, \`[[wikilinks]]\` verbatim). Output ONLY the translated Markdown without meta-commentary, preamble, or wrapping outer code fences.`,
			rulesBlock ? `Translation rules:\n${rulesBlock}` : defaultPreservation,
		];
		if (skillsBlock) {
			sections.push(skillsBlock);
		}
		systemContent = sections.join("\n\n");
	}

	return [
		{ role: "system", content: systemContent },
		{ role: "user", content: sourceText },
	];
}

export function buildFloatingActionMessages(opts: {
	mode?: CardActionMode;
	sourceText: string;
	sourceKind: FloatingSourceKind;
	detectedLang: string;
	targetLang: string;
	customRules: string;
	skills?: readonly ActiveSkillInstruction[];
}): ChatMessage[] {
	const mode: CardActionMode = opts.mode ?? "translate";
	if (mode === "translate") {
		return buildTranslationMessages(
			opts.sourceText,
			opts.sourceKind,
			opts.detectedLang,
			opts.targetLang,
			opts.customRules,
			opts.skills,
		);
	}
	const detection = detectMainLanguage(opts.sourceText);
	const targetObj = getLanguage(opts.targetLang) ?? LANGUAGES[0];
	const prompt =
		mode === "explain"
			? buildSelectionExplainPrompt(opts.sourceText, detection, targetObj)
			: mode === "summary"
				? buildSelectionSummaryPrompt(opts.sourceText, detection, targetObj)
				: buildSelectionPromptOptimizationPrompt(opts.sourceText, detection);
	return [
		{ role: "system", content: prompt.system },
		{ role: "user", content: prompt.user },
	];
}
